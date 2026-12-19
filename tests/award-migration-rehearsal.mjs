import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';

const db=new DatabaseSync(':memory:');
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
db.exec(read('fixtures/schema-only-20261112.sql'));
db.exec(`INSERT INTO customers(id,name,email) VALUES('historical','Fictional Historic Customer','historic@example.test');
INSERT INTO classes(id,title,venue,location,starts_at,price_pence,capacity,status) VALUES('historical-class','Fictional historic class','Fixture','Fixture','2026-01-02T19:00:00Z',800,75,'open');
INSERT INTO bookings(id,reference,class_id,customer_id,customer_name,customer_email,quantity,amount_pence,status,paid_at) VALUES('historical-booking','FIXTURE-HISTORY','historical-class','historical','Fictional Historic Customer','historic@example.test',1,800,'PAID','2026-01-01T19:00:00Z');`);
for(const prefix of ['0038_confirmation_dispatch_reliability','0039_payment_reconciliation'])db.exec(read('../migrations/'+prefix+'.sql'));
const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(x=>x.name);
const snapshot=()=>Object.fromEntries(tables.map(name=>[name,db.prepare(`SELECT * FROM "${name}"`).all().map(row=>JSON.stringify(row)).sort()]));
const before=snapshot();
db.exec('SAVEPOINT migration_rehearsal');
for(const file of ['0044_waitlists_and_complimentary_campaigns','0045_regular_class_waitlist','0046_complimentary_email_outbox','0047_award_session_guarantees'])db.exec(read('../migrations/'+file+'.sql'));
// Existing booking, payment, customer and capacity data must remain byte-identical.
assert.deepEqual(snapshot(),before);
assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
assert.equal(db.prepare('SELECT COUNT(*) n FROM complimentary_admission_entitlements').get().n,0);
assert.equal(db.prepare('SELECT COUNT(*) n FROM complimentary_email_outbox').get().n,0);
assert.equal(db.prepare('SELECT COUNT(*) n FROM admission_reward_session_guarantees').get().n,0);
db.exec('ROLLBACK TO migration_rehearsal; RELEASE migration_rehearsal');
assert.deepEqual(snapshot(),before);
assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='complimentary_email_outbox'").get().n,0);
assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
console.log('PASS isolated additive migrations 0044–0047, historical data preservation and transactional rehearsal rollback');
