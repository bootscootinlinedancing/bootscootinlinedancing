WITH purchase AS (
  SELECT id, reference, customer_name, customer_email, quantity
  FROM bookings
  WHERE class_id='class-social-2026-12-11-low-places'
    AND status='PAID' AND coalesce(refund_status,'')<>'REFUNDED'
), people AS (
  SELECT p.id, a.id attendee_id, a.snapshot_name,
    CASE WHEN lower(trim(a.snapshot_email)) LIKE '%_@_%._%' AND trim(a.snapshot_email) NOT LIKE '% %'
      THEN lower(trim(a.snapshot_email))
      WHEN lower(trim(p.customer_email)) LIKE '%_@_%._%' AND trim(p.customer_email) NOT LIKE '% %'
      THEN lower(trim(p.customer_email)) END recipient
  FROM purchase p JOIN booking_attendees a ON a.booking_id=p.id
  WHERE coalesce(a.attendance_status,'EXPECTED')<>'CANCELLED'
), recipients AS (
  SELECT id,recipient,count(*) codes FROM people WHERE recipient IS NOT NULL GROUP BY id,recipient
)
SELECT p.customer_name purchaser, p.reference, p.quantity original_quantity,
  (SELECT count(*) FROM people a WHERE a.id=p.id) eligible_records,
  (SELECT count(*) FROM people a WHERE a.id=p.id AND recipient IS NOT NULL) allocated_admissions,
  (SELECT json_group_array(json_object('attendee',snapshot_name,'recipient',recipient)) FROM people a WHERE a.id=p.id) attendees,
  (SELECT json_group_array(json_object('recipient',recipient,'codes',codes)) FROM recipients r WHERE r.id=p.id) recipient_allocations
FROM purchase p ORDER BY p.reference;
