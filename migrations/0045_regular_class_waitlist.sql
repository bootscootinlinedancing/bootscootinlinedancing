-- A verified cancelled booking is the source of private invitation inventory.
CREATE TABLE regular_class_waitlist_offers (
  id TEXT PRIMARY KEY,
  waiting_id TEXT NOT NULL REFERENCES waiting_list(id),
  cancellation_booking_id TEXT NOT NULL REFERENCES bookings(id),
  hold_id TEXT NOT NULL UNIQUE REFERENCES booking_holds(id),
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 4),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'APPROVED' CHECK(status IN ('APPROVED','SENT','CHECKOUT','BOOKED','EXPIRED','DECLINED','FAILED')),
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  booking_id TEXT UNIQUE REFERENCES bookings(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX regular_class_waitlist_active
ON regular_class_waitlist_offers(waiting_id) WHERE status IN ('APPROVED','SENT','CHECKOUT','BOOKED');

CREATE TRIGGER regular_class_waitlist_authorise BEFORE INSERT ON regular_class_waitlist_offers
BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM waiting_list w JOIN classes c ON c.id=w.class_id
    JOIN bookings source ON source.id=NEW.cancellation_booking_id AND source.class_id=w.class_id
    JOIN booking_holds h ON h.id=NEW.hold_id AND h.class_id=w.class_id
    WHERE w.id=NEW.waiting_id AND w.status='WAITING' AND c.status='open'
      AND COALESCE(c.special_booking_format,'')<>'SUNDAY_SESSIONS'
      AND julianday(NEW.expires_at)>julianday('now') AND julianday(NEW.expires_at)<=julianday(c.starts_at)
      AND source.status='CANCELLED' AND source.paid_at IS NOT NULL
      AND NEW.quantity<=w.quantity AND (w.accepts_fewer=1 OR NEW.quantity=w.quantity)
      AND h.quantity=NEW.quantity AND h.expires_at=NEW.expires_at
      AND NEW.quantity+COALESCE((SELECT SUM(o.quantity) FROM regular_class_waitlist_offers o
        WHERE o.cancellation_booking_id=source.id AND o.status IN ('APPROVED','SENT','CHECKOUT','BOOKED')),0)<=source.quantity
      AND COALESCE(source.ticket_product_code,'CLASS_SOCIAL')=COALESCE(w.ticket_product_code,'CLASS_SOCIAL')
      AND NOT EXISTS(SELECT 1 FROM waiting_list earlier WHERE earlier.class_id=w.class_id AND earlier.status='WAITING'
        AND COALESCE(earlier.ticket_product_code,'CLASS_SOCIAL')=COALESCE(w.ticket_product_code,'CLASS_SOCIAL')
        AND (earlier.created_at<w.created_at OR (earlier.created_at=w.created_at AND earlier.id<w.id)))
      AND c.capacity>=
        COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
        +COALESCE((SELECT SUM(bh.quantity) FROM booking_holds bh WHERE bh.class_id=c.id AND julianday(bh.expires_at)>julianday('now')),0)
        +COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)
  ) THEN RAISE(ABORT,'REGULAR_WAITLIST_RESERVATION_NOT_AVAILABLE') END;
END;
CREATE TRIGGER regular_class_waitlist_mark_offered AFTER INSERT ON regular_class_waitlist_offers
BEGIN
  UPDATE waiting_list SET status='OFFERED' WHERE id=NEW.waiting_id;
END;
CREATE TRIGGER regular_class_waitlist_release AFTER UPDATE OF status ON regular_class_waitlist_offers
WHEN OLD.status IN ('APPROVED','SENT') AND NEW.status IN ('DECLINED','EXPIRED')
BEGIN
  UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.hold_id;
  UPDATE waiting_list SET status='CANCELLED' WHERE id=NEW.waiting_id AND status='OFFERED';
END;

CREATE TRIGGER regular_class_waitlist_settlement AFTER UPDATE OF status ON bookings
WHEN OLD.status='PENDING' AND NEW.status IN ('PAID','FAILED')
BEGIN
  UPDATE waiting_list SET status=CASE WHEN NEW.status='PAID' THEN 'CONVERTED' ELSE 'CANCELLED' END
    WHERE id IN(SELECT waiting_id FROM regular_class_waitlist_offers WHERE booking_id=NEW.id AND status='CHECKOUT');
  UPDATE regular_class_waitlist_offers SET status=CASE WHEN NEW.status='PAID' THEN 'BOOKED' ELSE 'FAILED' END
    WHERE booking_id=NEW.id AND status='CHECKOUT';
END;
CREATE TRIGGER regular_class_waitlist_checkout AFTER INSERT ON bookings
WHEN NEW.hold_id LIKE 'regular-wait-%'
BEGIN
  UPDATE regular_class_waitlist_offers SET status='CHECKOUT',booking_id=NEW.id
    WHERE hold_id=NEW.hold_id AND status='SENT' AND quantity=NEW.quantity
      AND julianday(expires_at)>julianday('now')
      AND EXISTS(SELECT 1 FROM waiting_list w WHERE w.id=waiting_id
         AND w.class_id=NEW.class_id AND lower(w.customer_email)=lower(NEW.customer_email));
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'REGULAR_WAITLIST_RESERVATION_NOT_AVAILABLE') END;
  UPDATE booking_holds SET expires_at='9999-12-31T23:59:59.000Z' WHERE id=NEW.hold_id;
END;
CREATE TRIGGER regular_class_waitlist_pending_cancel BEFORE UPDATE OF status ON bookings
WHEN OLD.status='PENDING' AND NEW.status='CANCELLED' AND OLD.hold_id LIKE 'regular-wait-%'
BEGIN
  SELECT RAISE(ABORT,'REGULAR_WAITLIST_PAYMENT_PENDING');
END;

-- Guard every public hold creator, including member credits, not just the card UI.
CREATE VIEW regular_class_waitlist_protected AS
SELECT c.id class_id, MIN(
  COALESCE((SELECT SUM(w.quantity) FROM waiting_list w WHERE w.class_id=c.id AND w.status='WAITING'),0),
  COALESCE((SELECT SUM(MAX(0,b.quantity-COALESCE((SELECT SUM(o.quantity)
    FROM regular_class_waitlist_offers o WHERE o.cancellation_booking_id=b.id
    AND o.status IN ('CHECKOUT','BOOKED') OR (o.cancellation_booking_id=b.id AND o.status IN ('APPROVED','SENT') AND julianday(o.expires_at)>julianday('now'))),0)))
    FROM bookings b WHERE b.class_id=c.id AND b.status='CANCELLED' AND b.paid_at IS NOT NULL),0)
) protected_places
FROM classes c WHERE COALESCE(c.special_booking_format,'')<>'SUNDAY_SESSIONS'
 AND NOT EXISTS(SELECT 1 FROM anniversary_events e WHERE e.class_id=c.id AND e.active=1);

CREATE TRIGGER regular_class_waitlist_protect_public BEFORE INSERT ON booking_holds
WHEN NEW.id NOT LIKE 'regular-wait-%'
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM regular_class_waitlist_protected q JOIN classes c ON c.id=q.class_id
    WHERE c.id=NEW.class_id AND q.protected_places>0 AND c.capacity<
      NEW.quantity+q.protected_places
      +COALESCE((SELECT SUM(b.quantity) FROM bookings b WHERE b.class_id=c.id AND (b.status='PAID' OR (b.status='PENDING' AND b.payment_provider='MANUAL'))),0)
      +COALESCE((SELECT SUM(h.quantity) FROM booking_holds h WHERE h.class_id=c.id AND julianday(h.expires_at)>julianday('now')),0)
      +COALESCE((SELECT SUM(g.places) FROM class_guest_list g WHERE g.class_id=c.id AND g.status='ACTIVE'),0)
  ) THEN RAISE(IGNORE) END;
END;
