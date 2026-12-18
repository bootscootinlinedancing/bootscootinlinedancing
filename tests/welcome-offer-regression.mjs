import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const special=readFileSync(new URL('../special-events.js',import.meta.url),'utf8').replace(/^import .*payment-reconciliation\.js';\s*/m,'').replace(/^export /gm,'');
const source=special+'\n'+readFileSync(new URL('../_worker.js',import.meta.url),'utf8').replace(/^import .*special-events\.js';\s*/m,'').replaceAll("'./payment-reconciliation.js'",JSON.stringify(new URL('../payment-reconciliation.js',import.meta.url).href)).replaceAll("'./event-waiting-list-api.js'",JSON.stringify(new URL('../event-waiting-list-api.js',import.meta.url).href));
assert.match(source,/if\(!name\) return json\(\{error:'Please enter your first name\.'/,'mailing-list endpoint rejects a blank first name server-side');
assert.match(source,/INSERT INTO bookings\([\s\S]+welcomePromotionClaimed=await claimSingleUsePromotion/,'booking marker is created before atomic single-use claim');
assert.match(source,/if\(!welcomePromotionClaimed\)\{[\s\S]+DELETE FROM bookings WHERE id=\?[\s\S]+UPDATE booking_holds SET expires_at/,'losing checkout removes its provisional booking and expires its hold');
const mod=await import(`data:text/javascript;base64,${Buffer.from(source+'\nexport {issueWelcomePromotion,validatePromotion,claimSingleUsePromotion,releaseSingleUsePromotion};').toString('base64')}`);
const db=new DatabaseSync(':memory:');
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE promotions(id TEXT PRIMARY KEY,name TEXT,code_prefix TEXT,discount_type TEXT,discount_value INTEGER,starts_at TEXT,ends_at TEXT,max_uses INTEGER,uses_per_customer INTEGER,applicable_class_id TEXT,personal_only INTEGER,active INTEGER);
CREATE TABLE promotion_codes(id TEXT PRIMARY KEY,promotion_id TEXT REFERENCES promotions(id),code TEXT UNIQUE,customer_email TEXT,issued_reason TEXT,issued_at TEXT DEFAULT CURRENT_TIMESTAMP,expires_at TEXT,max_uses INTEGER,active INTEGER);
CREATE TABLE bookings(id TEXT PRIMARY KEY,customer_email TEXT,status TEXT,promo_code TEXT,hold_id TEXT);
CREATE TABLE booking_holds(id TEXT PRIMARY KEY,expires_at TEXT);
CREATE TABLE promotion_redemptions(id TEXT PRIMARY KEY,promotion_code_id TEXT REFERENCES promotion_codes(id),booking_id TEXT,customer_email TEXT,discount_pence INTEGER);
CREATE TABLE complimentary_admission_campaigns(id TEXT PRIMARY KEY,promotion_id TEXT,valid_from TEXT,valid_until TEXT);
`);
const env={BOOKINGS_DB:{prepare(sql){let args=[];return{bind(...values){args=values;return this},async first(){return db.prepare(sql).get(...args)||null},async run(){const result=db.prepare(sql).run(...args);return{meta:{changes:Number(result.changes)}}}}}}};
const email='new.dancer@example.com';
const offer=await mod.issueWelcomePromotion(env,email);
assert.ok(offer?.code?.startsWith('WELCOME-'),'new subscriber receives welcome code');
assert.equal((await mod.issueWelcomePromotion(env,email)).code,offer.code,'exact signup retry returns same code');

const input={code:offer.code,email,classId:'class-a',subtotal:600,anniversary:false};
assert.equal((await mod.validatePromotion(env,input)).valid,true,'A: new subscriber with no paid booking is valid');
assert.equal((await mod.validatePromotion(env,{...input,email:'someone.else@example.com'})).valid,false,'F: different email is rejected');
assert.match((await mod.validatePromotion(env,{...input,anniversary:true})).error,/regular class/i,'E: Anniversary is rejected');

const validated=await mod.validatePromotion(env,input);
const claims=await Promise.all([mod.claimSingleUsePromotion(env,validated),mod.claimSingleUsePromotion(env,validated)]);
assert.deepEqual(claims.sort(),[false,true],'overlapping checkouts have exactly one winner');
db.prepare(`INSERT INTO booking_holds(id,expires_at) VALUES('hold-a',strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`).run();
db.prepare(`INSERT INTO bookings(id,customer_email,status,promo_code,hold_id) VALUES('pending-a',?,'PENDING',?,'hold-a')`).run(email,offer.code);
await mod.releaseSingleUsePromotion(env,offer.id);
assert.equal(db.prepare(`SELECT active FROM promotion_codes WHERE id=?`).get(offer.id).active,0,'active pending checkout retains reservation');
db.prepare(`UPDATE bookings SET status='FAILED' WHERE id='pending-a'`).run();
db.prepare(`UPDATE booking_holds SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute') WHERE id='hold-a'`).run();
await mod.releaseSingleUsePromotion(env,offer.id);
assert.equal(db.prepare(`SELECT active FROM promotion_codes WHERE id=?`).get(offer.id).active,1,'failed/expired attempt releases offer');
assert.equal(await mod.claimSingleUsePromotion(env,validated),true,'failed payment can retry');

db.prepare(`INSERT INTO bookings(id,customer_email,status,promo_code) VALUES('paid-a',?,'PAID',?)`).run(email,offer.code);
db.prepare(`INSERT INTO promotion_redemptions(id,promotion_code_id,booking_id,customer_email,discount_pence) VALUES('redemption-a',?,'paid-a',?,60)`).run(offer.id,email);
assert.match((await mod.validatePromotion(env,input)).error,/first booking/i,'B: later validation is rejected after a paid booking');
await mod.releaseSingleUsePromotion(env,offer.id);
assert.equal(db.prepare(`SELECT active FROM promotion_codes WHERE id=?`).get(offer.id).active,0,'successful redemption remains consumed');

const paidEmail='existing@example.com';
db.prepare(`INSERT INTO bookings(id,customer_email,status) VALUES('paid-existing',?,'PAID')`).run(paidEmail);
assert.equal(await mod.issueWelcomePromotion(env,paidEmail),null,'D: existing paid customer gets no welcome code');
db.exec(`INSERT INTO promotions(id,name,discount_type,discount_value,active,uses_per_customer) VALUES('gift','Synthetic gift','FIXED',0,1,1);
INSERT INTO complimentary_admission_campaigns VALUES('campaign','gift','2027-01-01','2027-12-31');
INSERT INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,max_uses,active) VALUES
('gift1','gift','GIFT-ONE','group@example.test','COMPLIMENTARY_CLASS',1,1),
('gift2','gift','GIFT-TWO','group@example.test','COMPLIMENTARY_CLASS',1,1);`);
const gift={email:'group@example.test',classId:'regular',classStartsAt:'2027-08-06T18:00:00Z',ticketProductCode:'CLASS_SOCIAL',subtotal:1600,unitPrice:800};
for(const patch of [{classStartsAt:'2026-12-31T19:00:00Z'},{classStartsAt:'2028-01-01T00:00:00Z'},{classStartsAt:'2027-08-01T18:00:00Z'},{classStartsAt:'2027-08-06T23:30:00Z'},{classStartsAt:'invalid'},{ticketProductCode:'SOCIAL_ONLY'},{anniversary:true},{classId:'christmas-hoedown-2026-12-18-low-places'}]){
  assert.equal((await mod.validatePromotion(env,{...gift,...patch,code:'GIFT-ONE'})).valid,false);
}
const first=await mod.validatePromotion(env,{...gift,code:'GIFT-ONE'});
assert.equal(first.total_pence,800);
assert.deepEqual((await Promise.all([mod.claimSingleUsePromotion(env,first),mod.claimSingleUsePromotion(env,first)])).sort(),[false,true]);
const second=await mod.validatePromotion(env,{...gift,code:'GIFT-TWO',subtotal:800});
assert.equal(second.total_pence,0);
assert.equal(await mod.claimSingleUsePromotion(env,second),true);
console.log('PASS welcome and complimentary ownership, 2027 class eligibility, independent group codes, one-ticket discount and atomic claims');
