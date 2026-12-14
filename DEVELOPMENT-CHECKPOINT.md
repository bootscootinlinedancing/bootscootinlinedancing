# Waiting list and complimentary admission development

- Verified GitHub main: `27adca1421025663658f72e5646fbb4f89197a0d`.
- Recovered the draft by replaying retained Codex patches in a persistent checkout. This is a recovery checkpoint, not a release candidate.
- Recovered the migration, customer registration and offer pages/scripts, HQ views, protected routes, complimentary preview and checkout hooks, and focused regression tests.
- Restored test loader edits. The unchanged baseline passed payment concurrency on Node 26.8.1; the recovered fixture failed because it did not apply migration 0044. With its minimal schema updated, the same test passes.
- Full validation passed 54 scripts and 20 suites. Added a fail-closed Saturday evening capacity check to the migration and reran the focused waitlist suite.
- Outstanding: verify offer dispatch retries and checkout atomicity, expiry during in-flight payments, race-safe complimentary revocation/restoration, complete regular-class and reusable HQ flows, and desktop/mobile browser journeys. Do not deploy with these gates open.
- Dispatch now reuses the same invitation URL, expiry and provider idempotency key after an uncertain send; a mock verifies identical retry payload and blocks dispatch after success. Withdrawal and expiry no longer release the offer row when a pending or paid booking exists. Still required: protect expired hold capacity while provider status is pending, and verify checkout creation and terminal-state recovery end to end.
- No production migration, deployment, additional Saturday inventory, or campaign dispatch is authorised by this checkpoint. Keep campaign preview-only.
- Pending special-event invitation checkout now pins the hold atomically when the booking is inserted. The invitation still closes to new checkout attempts at its original deadline. A verified failed/expired provider result restores authorised inventory. Synthetic schema test covers deadline crossing and exactly one returned place; full validator passed before the focused test was extended. Still test provider-ambiguous checkout creation and browser flows before release.
