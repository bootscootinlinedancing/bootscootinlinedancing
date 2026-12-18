-- Separate durable delivery state; no email or entitlement is created by migration.
CREATE TABLE complimentary_email_outbox (
  campaign_id TEXT NOT NULL REFERENCES complimentary_admission_campaigns(id),
  recipient_email TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  entitlement_ids_json TEXT NOT NULL,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'READY' CHECK(state IN ('READY','SENDING','ACCEPTED','REVIEW')),
  provider_id TEXT UNIQUE,
  attempted_at TEXT,
  accepted_at TEXT,
  PRIMARY KEY(campaign_id,recipient_email)
);
