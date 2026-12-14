import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {publicEventWaitlist,publicEventWaitlistOffer,adminEventWaitlist,expireEventWaitlistOffers} from '../event-waiting-list-api.js';

const db=new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('fixtures/schema-only-20261112.sql',import.meta.url),'utf8'));
db.exec(`
  INSERT INTO special_events(id,slug,title,venue_name,status,saturday_evening_capacity) VALUES('event','event','Synthetic Event','Synthetic Venue','PUBLISHED',20);
  INSERT INTO special_event_days(id,event_id,label,event_date,capacity,display_order) VALUES('day','event','Saturday','2027-02-20',20,1);
  INSERT INTO special_event_ticket_products(id,event_id,code,name,product_type,price_pence,allocation,max_per_checkout,release_state,display_order)
    VALUES('product','event','SATURDAY_EXPERIENCE','Saturday Experience','ADMISSION',5000,20,6,'SOLD_OUT',1);
  INSERT INTO special_event_product_days(product_id,day_id,places_per_ticket) VALUES('product','day',1);
`);
db.exec(readFileSync(new URL('../migrations/0044_waitlists_and_complimentary_campaigns.sql',import.meta.url),'utf8'));

assert.equal(db.prepare("SELECT dflt_value FROM pragma_table_info('waiting_list') WHERE name='accepts_fewer'").get().dflt_value,'0');
db.prepare(`INSERT INTO special_event_waitlist_settings(product_id,enabled) VALUES('product',1)`).run();
db.prepare(`INSERT INTO special_event_waitlist_entries(id,product_id,customer_name,customer_email,requested_quantity,accepts_fewer,manage_token_hash) VALUES('entry','product','Synthetic Dancer','synthetic@example.test',2,1,'manage-hash')`).run();
assert.throws(()=>db.prepare(`INSERT INTO special_event_waitlist_entries(id,product_id,customer_name,customer_email,requested_quantity,manage_token_hash) VALUES('duplicate','product','Synthetic Dancer','synthetic@example.test',1,'other-hash')`).run(),/UNIQUE/);
assert.throws(()=>db.prepare(`INSERT INTO special_event_holds(id,event_id,product_id,customer_email,quantity,amount_pence,competition_quantity,status,expires_at,idempotency_key) VALUES('wait-offer','event','product','synthetic@example.test',2,10000,0,'ACTIVE','2099-01-01T00:00:00.000Z','waitlist-test')`).run(),/WAITLIST_INVENTORY_NOT_AUTHORISED/);

db.prepare(`UPDATE special_event_waitlist_settings SET authorised_inventory=2 WHERE product_id='product'`).run();
db.prepare(`INSERT INTO special_event_holds(id,event_id,product_id,customer_email,quantity,amount_pence,competition_quantity,status,expires_at,idempotency_key) VALUES('wait-offer','event','product','synthetic@example.test',2,10000,0,'ACTIVE','2099-01-01T00:00:00.000Z','waitlist-test')`).run();
db.prepare(`INSERT INTO special_event_hold_days(hold_id,day_id,places) VALUES('wait-offer','day',2)`).run();
db.prepare(`INSERT INTO special_event_waitlist_offers(id,entry_id,hold_id,offered_quantity,token_hash,approved_by,expires_at) VALUES('offer','entry','wait-offer',2,'offer-hash','hq@example.test','2099-01-01T00:00:00.000Z')`).run();
assert.equal(db.prepare(`SELECT authorised_inventory FROM special_event_waitlist_settings WHERE product_id='product'`).get().authorised_inventory,0);
assert.equal(db.prepare(`SELECT status FROM special_event_waitlist_entries WHERE id='entry'`).get().status,'OFFERED');
db.prepare(`UPDATE special_event_waitlist_offers SET status='EXPIRED' WHERE id='offer'`).run();
assert.equal(db.prepare(`SELECT authorised_inventory FROM special_event_waitlist_settings WHERE product_id='product'`).get().authorised_inventory,2);
assert.equal(db.prepare(`SELECT status FROM special_event_holds WHERE id='wait-offer'`).get().status,'RELEASED');
assert.equal(db.prepare(`SELECT status FROM special_event_waitlist_entries WHERE id='entry'`).get().status,'EXPIRED');

const prepare=(sql,params=[])=>({sql,params,bind(...values){return prepare(sql,values)},async first(){return db.prepare(sql).get(...params)||null},async all(){return {results:db.prepare(sql).all(...params)}},async run(){return {meta:db.prepare(sql).run(...params)}}});
const env={BOOKINGS_DB:{prepare,async batch(statements){db.exec('BEGIN');try{const results=statements.map(statement=>({meta:db.prepare(statement.sql).run(...statement.params)}));db.exec('COMMIT');return results;}catch(error){db.exec('ROLLBACK');throw error;}}}};
let confirmations=0;
const joinRequest=new Request('https://example.test/api/event-waiting-list',{method:'POST',headers:{origin:'https://example.test','content-type':'application/json'},body:JSON.stringify({product_id:'product',name:'Queue Customer',email:'queue@example.test',quantity:1,accepts_fewer:false})});
const joined=await publicEventWaitlist(joinRequest,env,async()=>{confirmations+=1;});assert.equal(joined.status,201);const joinedBody=await joined.json();assert.equal(confirmations,1);const manageToken=new URL(joinedBody.manage_url).searchParams.get('token');
const duplicate=await publicEventWaitlist(new Request('https://example.test/api/event-waiting-list',{method:'POST',headers:{origin:'https://example.test','content-type':'application/json'},body:JSON.stringify({product_id:'product',name:'Queue Customer',email:'queue@example.test',quantity:1,accepts_fewer:false})}),env,async()=>{});assert.equal(duplicate.status,409);
await adminEventWaitlist(new Request('https://example.test/api/admin/event-waiting-list',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'AUTHORISE_INVENTORY',product_id:'product',quantity:1,reason:'Synthetic cancellation'})}),env,{email:'hq@example.test'});
const queueEntry=db.prepare(`SELECT id FROM special_event_waitlist_entries WHERE customer_email='queue@example.test'`).get();
const approved=await adminEventWaitlist(new Request('https://example.test/api/admin/event-waiting-list',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'OFFER',entry_id:queueEntry.id,quantity:1,reason:'FIFO synthetic offer'})}),env,{email:'hq@example.test'});assert.equal(approved.status,200);
let firstDispatch;
const dispatchRequest=()=>new Request('https://example.test/api/admin/event-waiting-list',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'DISPATCH',entry_id:queueEntry.id,reason:'Synthetic dispatch'})});
await assert.rejects(()=>adminEventWaitlist(dispatchRequest(),env,{email:'hq@example.test'},{sendEmail:async(to,subject,html,text,options)=>{firstDispatch={to,subject,html,text,options};throw Error('Uncertain provider response');}}));
let privateUrl='';
const dispatched=await adminEventWaitlist(dispatchRequest(),env,{email:'hq@example.test'},{sendEmail:async(to,subject,html,text,options)=>{assert.deepEqual({to,subject,html,text,options},firstDispatch);privateUrl=text.match(/https:\/\/\S+/)?.[0]||'';}});
assert.equal(dispatched.status,200);assert(privateUrl);
assert.equal((await adminEventWaitlist(dispatchRequest(),env,{email:'hq@example.test'},{sendEmail:async()=>assert.fail('Sent offer must not be dispatched again')})).status,409);
const offerToken=new URL(privateUrl).searchParams.get('token');const offerView=await publicEventWaitlistOffer(new Request(`https://example.test/api/event-waiting-list-offer?token=${offerToken}`),env,{}),offerViewBody=await offerView.json();assert.equal(offerView.status,200);assert.equal(offerViewBody.offer.quantity,1);assert.equal('customer_email' in offerViewBody.offer,false,'private offer lookup must not disclose the validating email');
let reservationBody=null;const offerCheckout=await publicEventWaitlistOffer(new Request('https://example.test/api/event-waiting-list-offer',{method:'POST',headers:{origin:'https://example.test','content-type':'application/json'},body:JSON.stringify({token:offerToken,email:'queue@example.test',name:'Queue Customer',quantity:1,terms_accepted:true})}),env,{reserve:async request=>{reservationBody=await request.json();return new Response(JSON.stringify({ok:true,checkout_url:'https://payments.example.test/checkout'}),{headers:{'content-type':'application/json'}});}});assert.equal(offerCheckout.status,200);assert.equal(reservationBody.email,'queue@example.test');
const currentExpiry=db.prepare(`SELECT expires_at FROM special_event_waitlist_offers WHERE entry_id=?`).get(queueEntry.id).expires_at;db.prepare(`UPDATE special_event_waitlist_offers SET expires_at='2001-01-01T00:00:00.000Z' WHERE entry_id=?`).run(queueEntry.id);await expireEventWaitlistOffers(env);assert.equal(db.prepare(`SELECT status FROM special_event_waitlist_offers WHERE entry_id=?`).get(queueEntry.id).status,'EXPIRED');assert(currentExpiry>'2026-01-01');

const worker=readFileSync(new URL('../_worker.js',import.meta.url),'utf8');
db.exec(`
  INSERT INTO customers(id,name,email) VALUES('payer','Synthetic payer','payer@example.test');
  INSERT INTO special_event_waitlist_entries(id,product_id,customer_name,customer_email,requested_quantity,manage_token_hash) VALUES('payer-entry','product','Synthetic payer','payer@example.test',1,'payer-manage');
  INSERT INTO special_event_holds(id,event_id,product_id,customer_email,quantity,amount_pence,status,expires_at,idempotency_key) VALUES('wait-payer','event','product','payer@example.test',1,5000,'ACTIVE','2099-01-01T00:00:00.000Z','payer-hold');
  INSERT INTO special_event_waitlist_offers(id,entry_id,hold_id,offered_quantity,token_hash,approved_by,expires_at,status) VALUES('payer-offer','payer-entry','wait-payer',1,'payer-offer-token','hq@example.test','2099-01-01T00:00:00.000Z','SENT');
  INSERT INTO special_event_bookings(id,reference,event_id,product_id,hold_id,customer_id,customer_name,customer_email,quantity,product_code_snapshot,product_name_snapshot,unit_price_pence_snapshot,amount_pence,secure_token,customer_token,terms_accepted_at) VALUES('payer-booking','BSE-SYNTHETIC','event','product','wait-payer','payer','Synthetic payer','payer@example.test',1,'SATURDAY_EXPERIENCE','Saturday Experience',5000,5000,'payer-secure','payer-customer',CURRENT_TIMESTAMP);
  UPDATE special_event_waitlist_offers SET expires_at='2001-01-01T00:00:00.000Z' WHERE id='payer-offer';
`);
await expireEventWaitlistOffers(env);
assert.equal(db.prepare("SELECT status FROM special_event_waitlist_offers WHERE id='payer-offer'").get().status,'CHECKOUT');
assert.equal(db.prepare("SELECT count(*) n FROM special_event_holds WHERE id='wait-payer' AND status='ACTIVE' AND julianday(expires_at)>julianday('now')").get().n,1);
const before=db.prepare("SELECT authorised_inventory n FROM special_event_waitlist_settings WHERE product_id='product'").get().n;
db.exec("UPDATE special_event_bookings SET status='FAILED' WHERE id='payer-booking'");
assert.equal(db.prepare("SELECT status FROM special_event_holds WHERE id='wait-payer'").get().status,'RELEASED');
assert.equal(db.prepare("SELECT authorised_inventory n FROM special_event_waitlist_settings WHERE product_id='product'").get().n,before+1);
assert.match(worker,/issued_reason==='COMPLIMENTARY_CLASS'.*Math\.min\(total,Math\.max\(0,Number\(unitPrice\)/s);
assert.match(worker,/ticketProductCode!==['"]CLASS_SOCIAL['"]/);
assert.match(worker,/COMPLIMENTARY_CAMPAIGN_ID='complimentary-2026-12-11'/);
assert.match(worker,/send_enabled:false/);
assert.doesNotMatch(worker,/action==='SEND_COMPLIMENTARY_CAMPAIGN'/);

console.log('PASS duplicate queue protection, transactional confirmation, cancellation-only inventory, FIFO offer approval/dispatch, private email verification, expiry release, complimentary one-ticket scope and campaign no-send guard.');
