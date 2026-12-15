PRAGMA foreign_keys = ON;

ALTER TABLE waiting_list ADD COLUMN accepts_fewer INTEGER NOT NULL DEFAULT 0 CHECK(accepts_fewer IN (0,1));
CREATE UNIQUE INDEX waiting_list_active_customer_product
  ON waiting_list(class_id,lower(customer_email),COALESCE(ticket_product_code,''))
  WHERE status IN ('WAITING','OFFERED');

-- Waiting lists are opt-in per product. authorised_inventory is deliberately
-- separate from ordinary spare capacity: only a confirmed cancellation or an
-- explicit HQ decision may increase it.
CREATE TABLE special_event_waitlist_settings (
  product_id TEXT PRIMARY KEY REFERENCES special_event_ticket_products(id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  target_product_id TEXT REFERENCES special_event_ticket_products(id),
  authorised_inventory INTEGER NOT NULL DEFAULT 0 CHECK(authorised_inventory >= 0),
  approval_required INTEGER NOT NULL DEFAULT 1 CHECK(approval_required IN (0,1)),
  updated_by TEXT NOT NULL DEFAULT 'MIGRATION',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE special_event_waitlist_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  product_id TEXT NOT NULL REFERENCES special_event_ticket_products(id),
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  requested_quantity INTEGER NOT NULL CHECK(requested_quantity BETWEEN 1 AND 20),
  accepts_fewer INTEGER NOT NULL DEFAULT 0 CHECK(accepts_fewer IN (0,1)),
  status TEXT NOT NULL DEFAULT 'WAITING' CHECK(status IN ('WAITING','OFFERED','BOOKED','EXPIRED','WITHDRAWN')),
  manage_token_hash TEXT NOT NULL UNIQUE,
  joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX special_event_waitlist_active_unique
  ON special_event_waitlist_entries(product_id,customer_email)
  WHERE status IN ('WAITING','OFFERED');
CREATE INDEX special_event_waitlist_queue
  ON special_event_waitlist_entries(product_id,status,seq);

CREATE TABLE special_event_waitlist_offers (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL UNIQUE REFERENCES special_event_waitlist_entries(id),
  hold_id TEXT NOT NULL UNIQUE REFERENCES special_event_holds(id),
  offered_quantity INTEGER NOT NULL CHECK(offered_quantity BETWEEN 1 AND 20),
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'APPROVED' CHECK(status IN ('APPROVED','SENT','CHECKOUT','BOOKED','EXPIRED','WITHDRAWN')),
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  sent_at TEXT,
  dispatch_payload TEXT,
  booking_id TEXT REFERENCES special_event_bookings(id),
  CHECK(datetime(expires_at) IS NOT NULL)
);

CREATE TRIGGER special_event_waitlist_hold_capacity
BEFORE INSERT ON special_event_holds
WHEN NEW.id LIKE 'wait-%'
BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM special_event_waitlist_settings s
    WHERE s.product_id=NEW.product_id AND s.enabled=1
      AND s.authorised_inventory>=NEW.quantity
  ) THEN RAISE(ABORT,'WAITLIST_INVENTORY_NOT_AUTHORISED') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM special_event_ticket_products p
    WHERE p.id=NEW.product_id AND p.allocation IS NOT NULL
      AND NEW.quantity
        +COALESCE((SELECT SUM(b.quantity) FROM special_event_bookings b WHERE b.product_id=p.id AND b.status='PAID'),0)
        +COALESCE((SELECT SUM(h.quantity) FROM special_event_holds h WHERE h.product_id=p.id AND h.status='ACTIVE' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')),0)
        >p.allocation
  ) THEN RAISE(ABORT,'WAITLIST_PRODUCT_CAPACITY') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM special_event_product_days pd JOIN special_event_days d ON d.id=pd.day_id
    WHERE pd.product_id=NEW.product_id AND pd.places_per_ticket>0
      AND NEW.quantity*pd.places_per_ticket
        +COALESCE((SELECT SUM(bd.places) FROM special_event_booking_days bd JOIN special_event_bookings b ON b.id=bd.booking_id WHERE bd.day_id=d.id AND b.status='PAID'),0)
        +COALESCE((SELECT SUM(hd.places) FROM special_event_hold_days hd JOIN special_event_holds h ON h.id=hd.hold_id WHERE hd.day_id=d.id AND h.status='ACTIVE' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')),0)
        >d.capacity
  ) THEN RAISE(ABORT,'WAITLIST_SHARED_CAPACITY') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM special_event_ticket_products p JOIN special_events e ON e.id=p.event_id
    WHERE p.id=NEW.product_id AND p.includes_saturday_evening=1
      AND (e.saturday_evening_capacity IS NULL OR NEW.quantity
        +COALESCE((SELECT SUM(b.quantity) FROM special_event_bookings b JOIN special_event_ticket_products bp ON bp.id=b.product_id WHERE b.event_id=e.id AND b.status='PAID' AND bp.includes_saturday_evening=1),0)
        +COALESCE((SELECT SUM(h.quantity) FROM special_event_holds h JOIN special_event_ticket_products hp ON hp.id=h.product_id WHERE h.event_id=e.id AND h.status='ACTIVE' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND hp.includes_saturday_evening=1),0)
        >e.saturday_evening_capacity)
  ) THEN RAISE(ABORT,'WAITLIST_EVENING_CAPACITY') END;
END;

CREATE TRIGGER special_event_waitlist_offer_inventory
AFTER INSERT ON special_event_waitlist_offers
BEGIN
  UPDATE special_event_waitlist_settings
    SET authorised_inventory=authorised_inventory-NEW.offered_quantity,updated_at=CURRENT_TIMESTAMP
    WHERE product_id=(SELECT product_id FROM special_event_waitlist_entries WHERE id=NEW.entry_id)
      AND authorised_inventory>=NEW.offered_quantity;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'WAITLIST_INVENTORY_RACE') END;
  UPDATE special_event_waitlist_entries SET status='OFFERED',updated_at=CURRENT_TIMESTAMP WHERE id=NEW.entry_id;
END;

CREATE TRIGGER special_event_waitlist_offer_release
AFTER UPDATE OF status ON special_event_waitlist_offers
WHEN NEW.status IN ('EXPIRED','WITHDRAWN') AND OLD.status NOT IN ('EXPIRED','WITHDRAWN','BOOKED')
BEGIN
  UPDATE special_event_holds SET status='RELEASED',expires_at=CURRENT_TIMESTAMP WHERE id=NEW.hold_id AND status='ACTIVE';
  UPDATE special_event_waitlist_settings SET authorised_inventory=authorised_inventory+NEW.offered_quantity,updated_at=CURRENT_TIMESTAMP
    WHERE product_id=(SELECT product_id FROM special_event_waitlist_entries WHERE id=NEW.entry_id);
  UPDATE special_event_waitlist_entries SET status=NEW.status,updated_at=CURRENT_TIMESTAMP WHERE id=NEW.entry_id;
END;

CREATE TABLE special_event_waitlist_audit (
  id TEXT PRIMARY KEY,
  entry_id TEXT REFERENCES special_event_waitlist_entries(id),
  product_id TEXT NOT NULL REFERENCES special_event_ticket_products(id),
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The invitation deadline limits checkout creation, not payment settlement.
-- Pin the existing hold in the same transaction that creates the booking.
CREATE TRIGGER special_event_waitlist_begin_checkout
AFTER INSERT ON special_event_bookings
WHEN NEW.hold_id LIKE 'wait-%' AND NEW.status='PENDING'
BEGIN
  UPDATE special_event_waitlist_offers SET status='CHECKOUT',booking_id=NEW.id
    WHERE hold_id=NEW.hold_id AND status='SENT' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now');
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'WAITLIST_OFFER_NOT_AVAILABLE') END;
  UPDATE special_event_holds SET expires_at='9999-12-31T23:59:59.000Z'
    WHERE id=NEW.hold_id AND status='ACTIVE';
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'WAITLIST_HOLD_NOT_AVAILABLE') END;
END;

CREATE TRIGGER special_event_waitlist_failed_checkout
AFTER UPDATE OF status ON special_event_bookings
WHEN NEW.hold_id LIKE 'wait-%' AND OLD.status='PENDING' AND NEW.status='FAILED'
BEGIN
  UPDATE special_event_waitlist_offers SET status='EXPIRED'
    WHERE hold_id=NEW.hold_id AND booking_id=NEW.id AND status='CHECKOUT';
END;
CREATE TRIGGER special_event_waitlist_audit_no_update BEFORE UPDATE ON special_event_waitlist_audit BEGIN
  SELECT RAISE(ABORT,'waitlist audit is immutable');
END;
CREATE TRIGGER special_event_waitlist_audit_no_delete BEFORE DELETE ON special_event_waitlist_audit BEGIN
  SELECT RAISE(ABORT,'waitlist audit is immutable');
END;

-- A reusable campaign layer over the existing promotion-code redemption path.
-- Customer mail remains disabled until an explicit, separately audited send.
CREATE TABLE complimentary_admission_campaigns (
  id TEXT PRIMARY KEY,
  promotion_id TEXT NOT NULL UNIQUE REFERENCES promotions(id),
  name TEXT NOT NULL,
  source_class_id TEXT REFERENCES classes(id),
  valid_from TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  email_subject TEXT NOT NULL,
  email_status TEXT NOT NULL DEFAULT 'PREVIEW_ONLY' CHECK(email_status IN ('PREVIEW_ONLY','APPROVED','SENDING','SENT','PAUSED')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(date(valid_from) IS NOT NULL AND date(valid_until) IS NOT NULL AND date(valid_until)>=date(valid_from))
);

CREATE TABLE complimentary_admission_entitlements (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES complimentary_admission_campaigns(id),
  promotion_code_id TEXT NOT NULL UNIQUE REFERENCES promotion_codes(id),
  source_booking_id TEXT REFERENCES bookings(id),
  source_attendee_id TEXT REFERENCES booking_attendees(id),
  recipient_name TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ISSUED' CHECK(status IN ('ISSUED','EMAILED','REDEEMED','EXPIRED','REVOKED')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  emailed_at TEXT,
  redemption_booking_id TEXT REFERENCES bookings(id)
);
CREATE UNIQUE INDEX complimentary_source_attendee_unique
  ON complimentary_admission_entitlements(campaign_id,source_attendee_id)
  WHERE source_attendee_id IS NOT NULL;

-- A checkout can reserve several independent entitlements. The partial index
-- allows a restored entitlement to be used again without deleting its history.
CREATE TABLE complimentary_checkout_claims (
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  entitlement_id TEXT NOT NULL REFERENCES complimentary_admission_entitlements(id),
  group_source_booking_id TEXT REFERENCES bookings(id),
  discount_pence INTEGER NOT NULL CHECK(discount_pence>0),
  recovery_checked_at TEXT,
  status TEXT NOT NULL DEFAULT 'HELD' CHECK(status IN ('HELD','REDEEMED','RELEASED','RESTORED')),
  PRIMARY KEY(booking_id,entitlement_id)
);
CREATE UNIQUE INDEX complimentary_checkout_active_claim
ON complimentary_checkout_claims(entitlement_id) WHERE status IN ('HELD','REDEEMED');
CREATE TRIGGER complimentary_checkout_reserve AFTER INSERT ON complimentary_checkout_claims
BEGIN
  UPDATE promotion_codes SET active=0 WHERE active=1 AND id=(
    SELECT e.promotion_code_id FROM complimentary_admission_entitlements e JOIN bookings b ON b.id=NEW.booking_id
    WHERE e.id=NEW.entitlement_id AND e.status IN ('ISSUED','EMAILED')
      AND b.status='PENDING' AND (lower(b.customer_email)=lower(e.recipient_email) OR EXISTS(
        SELECT 1 FROM bookings original JOIN booking_attendees a ON a.booking_id=original.id
        WHERE original.id=NEW.group_source_booking_id AND original.id=e.source_booking_id AND a.id=e.source_attendee_id
          AND original.quantity>1 AND original.status='PAID' AND COALESCE(original.refund_status,'')<>'REFUNDED'
          AND COALESCE(a.attendance_status,'EXPECTED')<>'CANCELLED' AND lower(trim(original.customer_email))=lower(b.customer_email))));
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'COMPLIMENTARY_CODE_UNAVAILABLE') END;
  UPDATE booking_holds SET expires_at='9999-12-31T23:59:59.000Z' WHERE id=(SELECT hold_id FROM bookings WHERE id=NEW.booking_id AND amount_pence>0);
END;
CREATE TRIGGER complimentary_checkout_settle AFTER UPDATE OF status ON bookings
WHEN OLD.status='PENDING' AND NEW.status='PAID'
BEGIN
  INSERT INTO promotion_redemptions(id,promotion_code_id,booking_id,customer_email,discount_pence)
    SELECT NEW.id||':'||e.id,e.promotion_code_id,NEW.id,NEW.customer_email,c.discount_pence
    FROM complimentary_checkout_claims c JOIN complimentary_admission_entitlements e ON e.id=c.entitlement_id
    WHERE c.booking_id=NEW.id AND c.status='HELD';
  UPDATE complimentary_admission_entitlements SET status='REDEEMED',redemption_booking_id=NEW.id
    WHERE id IN (SELECT entitlement_id FROM complimentary_checkout_claims WHERE booking_id=NEW.id AND status='HELD');
  UPDATE complimentary_checkout_claims SET status='REDEEMED' WHERE booking_id=NEW.id AND status='HELD';
END;
CREATE TRIGGER complimentary_checkout_release AFTER UPDATE OF status ON bookings
WHEN (OLD.status='PENDING' AND NEW.status='FAILED')
 OR (OLD.status='PAID' AND NEW.status='CANCELLED' AND NEW.cancellation_band IN ('FULL_REFUND','CLASS_CREDIT'))
BEGIN
  UPDATE promotion_codes SET active=1 WHERE id IN (
    SELECT e.promotion_code_id FROM complimentary_admission_entitlements e JOIN complimentary_checkout_claims c ON c.entitlement_id=e.id
    WHERE c.booking_id=NEW.id AND c.status=CASE WHEN NEW.status='FAILED' THEN 'HELD' ELSE 'REDEEMED' END);
  DELETE FROM promotion_redemptions WHERE booking_id=NEW.id AND promotion_code_id IN (
    SELECT e.promotion_code_id FROM complimentary_admission_entitlements e JOIN complimentary_checkout_claims c ON c.entitlement_id=e.id
    WHERE c.booking_id=NEW.id AND c.status='REDEEMED' AND NEW.status='CANCELLED');
  UPDATE complimentary_admission_entitlements SET status='ISSUED',redemption_booking_id=NULL WHERE redemption_booking_id=NEW.id
    AND id IN (SELECT entitlement_id FROM complimentary_checkout_claims WHERE booking_id=NEW.id AND status='REDEEMED' AND NEW.status='CANCELLED');
  UPDATE complimentary_checkout_claims SET status=CASE WHEN NEW.status='FAILED' THEN 'RELEASED' ELSE 'RESTORED' END
    WHERE booking_id=NEW.id AND status=CASE WHEN NEW.status='FAILED' THEN 'HELD' ELSE 'REDEEMED' END;
END;
CREATE TRIGGER complimentary_checkout_pending_cancel BEFORE UPDATE OF status ON bookings
WHEN OLD.status='PENDING' AND NEW.status='CANCELLED' AND EXISTS(
  SELECT 1 FROM complimentary_checkout_claims WHERE booking_id=NEW.id AND status='HELD')
BEGIN
  SELECT RAISE(ABORT,'COMPLIMENTARY_PAYMENT_PENDING');
END;

CREATE TABLE complimentary_admission_audit (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES complimentary_admission_campaigns(id),
  entitlement_id TEXT REFERENCES complimentary_admission_entitlements(id),
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER complimentary_admission_audit_no_update BEFORE UPDATE ON complimentary_admission_audit BEGIN
  SELECT RAISE(ABORT,'complimentary admission audit is immutable');
END;
CREATE TRIGGER complimentary_admission_audit_no_delete BEFORE DELETE ON complimentary_admission_audit BEGIN
  SELECT RAISE(ABORT,'complimentary admission audit is immutable');
END;

-- Johnny products: expired promotional products point to the standard-price
-- weekend queue. No inventory is opened by this migration.
INSERT INTO special_event_waitlist_settings(product_id,enabled,target_product_id)
SELECT p.id,
  CASE WHEN p.code IN ('STANDARD_WEEKEND','SATURDAY_EXPERIENCE','SATURDAY_SOCIAL','JUNIOR_WEEKEND','JUNIOR_SATURDAY','SUNDAY_WORKSHOP','SUNDAY_EXPERIENCE','EARLY_BIRD_WEEKEND','LOYALTY_WEEKEND') THEN 1 ELSE 0 END,
  CASE WHEN p.code IN ('EARLY_BIRD_WEEKEND','LOYALTY_WEEKEND') THEN
    (SELECT id FROM special_event_ticket_products s WHERE s.event_id=p.event_id AND s.code='STANDARD_WEEKEND')
  ELSE NULL END
FROM special_event_ticket_products p
WHERE p.event_id='special-event-johnny-rossato-2027'
  AND p.code IN ('STANDARD_WEEKEND','SATURDAY_EXPERIENCE','SATURDAY_SOCIAL','JUNIOR_WEEKEND','JUNIOR_SATURDAY','SUNDAY_WORKSHOP','SUNDAY_EXPERIENCE','EARLY_BIRD_WEEKEND','LOYALTY_WEEKEND')
ON CONFLICT(product_id) DO NOTHING;
