-- Opt-in only. Existing awards are unchanged until an administrator selects a guarantee.
CREATE TABLE admission_reward_session_guarantees (
  reward_id TEXT PRIMARY KEY REFERENCES customer_admission_rewards(id),
  minimum_sessions INTEGER NOT NULL CHECK(minimum_sessions BETWEEN 1 AND 100),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Explicitly approved, eligible Friday classes only. No dates are invented.
-- A cancelled class or an unpublished date is not an opportunity.
CREATE VIEW admission_reward_guarantee_progress AS
SELECT r.id reward_id,g.minimum_sessions,
  (SELECT COUNT(DISTINCT date(c.starts_at)) FROM admission_reward_class_eligibility e
    JOIN classes c ON c.id=e.class_id
    WHERE e.program_id=r.program_id AND e.eligible=1 AND c.status='open'
      AND strftime('%w',c.starts_at)='5' AND date(c.starts_at)>=date(r.active_from)
      AND date(c.starts_at)<=date(r.expires_on)) scheduled_sessions
FROM customer_admission_rewards r JOIN admission_reward_session_guarantees g ON g.reward_id=r.id;

-- The effective horizon is the Nth distinct approved open Friday, not a guessed
-- calendar date. Until enough dates exist, retain the current expiry and flag
-- the award as awaiting scheduling; newly approved dates can extend it later.
CREATE VIEW admission_reward_guarantee_dates AS
SELECT r.id reward_id,date(c.starts_at) session_date,
  ROW_NUMBER() OVER(PARTITION BY r.id ORDER BY date(c.starts_at)) session_number
FROM customer_admission_rewards r JOIN admission_reward_session_guarantees g ON g.reward_id=r.id
JOIN admission_reward_class_eligibility e ON e.program_id=r.program_id AND e.eligible=1
JOIN classes c ON c.id=e.class_id AND c.status='open'
WHERE strftime('%w',c.starts_at)='5' AND date(c.starts_at)>=date(r.active_from)
GROUP BY r.id,date(c.starts_at);

CREATE VIEW admission_reward_guarantee_horizon AS
SELECT g.reward_id,g.minimum_sessions,d.session_date guaranteed_through,
  (SELECT MAX(x.session_date) FROM admission_reward_guarantee_dates x WHERE x.reward_id=g.reward_id AND x.session_number<=g.minimum_sessions) scheduled_through
FROM admission_reward_session_guarantees g
LEFT JOIN admission_reward_guarantee_dates d ON d.reward_id=g.reward_id AND d.session_number=g.minimum_sessions;
