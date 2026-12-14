-- Saturday Social/Spectator is evening-only and must not consume or grant
-- Saturday daytime workshop admission. Preserve bookings, attendees, tickets,
-- QR tokens, payments and the separate product/evening allocations.

UPDATE special_event_product_days
SET places_per_ticket = 0
WHERE product_id = 'johnny-saturday-social'
  AND day_id = 'johnny-2027-saturday';

UPDATE special_event_booking_days
SET places = 0
WHERE day_id = 'johnny-2027-saturday'
  AND booking_id IN (
    SELECT id FROM special_event_bookings
    WHERE product_id = 'johnny-saturday-social'
  );

UPDATE special_event_hold_days
SET places = 0
WHERE day_id = 'johnny-2027-saturday'
  AND hold_id IN (
    SELECT id FROM special_event_holds
    WHERE product_id = 'johnny-saturday-social'
  );

DELETE FROM special_event_attendance
WHERE day_id = 'johnny-2027-saturday'
  AND attendee_id IN (
    SELECT a.id
    FROM special_event_attendees a
    JOIN special_event_bookings b ON b.id = a.booking_id
    WHERE b.product_id = 'johnny-saturday-social'
  );

INSERT OR IGNORE INTO special_event_activity(
  id,event_id,action,target_type,target_id,actor,reason,metadata_json,idempotency_key
) VALUES(
  lower(hex(randomblob(16))),
  'special-event-johnny-rossato-2027',
  'SATURDAY_SOCIAL_DAYTIME_ENTITLEMENT_CORRECTED',
  'TICKET_PRODUCT',
  'johnny-saturday-social',
  'OWNER',
  'Owner-approved correction: Saturday Social/Spectator does not consume or grant Saturday daytime workshop capacity.',
  '{"previous_places_per_ticket":1,"new_places_per_ticket":0,"shared_capacity_unchanged":75}',
  'saturday-social-daytime-entitlement-correction-2026-12-14'
);
