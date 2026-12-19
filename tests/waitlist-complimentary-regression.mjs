import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {recoverWaitlistCheckout} from '../payment-reconciliation.js';
import {applySpecialEventCheckoutState} from '../special-events.js';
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
const env={BOOKINGS_DB:{prepare,async batch(statements){db.exec('SAVEPOINT fixture_batch');try{const results=statements.map(statement=>({meta:db.prepare(statement.sql).run(...statement.params)}));db.exec('RELEASE fixture_batch');return results;}catch(error){db.exec('ROLLBACK TO fixture_batch; RELEASE fixture_batch');throw error;}}}};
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
const leave=()=>publicEventWaitlist(new Request(`https://example.test/api/event-waiting-list?token=${manageToken}`,{method:'DELETE',headers:{origin:'https://example.test'}}),env);
assert.equal((await leave()).status,409,'expired entry cannot be withdrawn');
const joinAgain=await publicEventWaitlist(new Request('https://example.test/api/event-waiting-list',{method:'POST',headers:{origin:'https://example.test','content-type':'application/json'},body:JSON.stringify({product_id:'product',name:'Queue Customer',email:'queue@example.test',quantity:1})}),env,async()=>{});
assert.equal(joinAgain.status,201);
const leaveUrl=new URL((await joinAgain.json()).manage_url);
const remove=()=>publicEventWaitlist(new Request(`https://example.test/api/event-waiting-list${leaveUrl.search}`,{method:'DELETE',headers:{origin:'https://example.test'}}),env);
assert.equal((await remove()).status,200);
assert.equal((await remove()).status,200);
assert.equal(db.prepare("SELECT count(*) n FROM special_event_waitlist_audit WHERE action='WITHDRAWN'").get().n,1);
const ranchSource=readFileSync(new URL('../ranch.js',import.meta.url),'utf8');
const csvSource=ranchSource.slice(ranchSource.indexOf('function waitlistCsvCell('),ranchSource.indexOf('function renderWaitingListAdmin('));
const csvCell=Function(csvSource+';return waitlistCsvCell;')();
assert.equal(csvCell('=1+1'),"\"'=1+1\"");
assert.equal(csvCell('A "quoted" name'),'"A ""quoted"" name"');
db.exec(`
  INSERT INTO customers(id,name,email) VALUES('payer','Synthetic payer','payer@example.test');
  INSERT INTO special_event_waitlist_entries(id,product_id,customer_name,customer_email,requested_quantity,manage_token_hash) VALUES('payer-entry','product','Synthetic payer','payer@example.test',1,'payer-manage');
  INSERT INTO special_event_holds(id,event_id,product_id,customer_email,quantity,amount_pence,status,expires_at,idempotency_key) VALUES('wait-payer','event','product','payer@example.test',1,5000,'ACTIVE','2099-01-01T00:00:00.000Z','payer-hold');
  INSERT INTO special_event_waitlist_offers(id,entry_id,hold_id,offered_quantity,token_hash,approved_by,expires_at,status) VALUES('payer-offer','payer-entry','wait-payer',1,'payer-offer-token','hq@example.test','2099-01-01T00:00:00.000Z','SENT');
  INSERT INTO special_event_bookings(id,reference,event_id,product_id,hold_id,customer_id,customer_name,customer_email,quantity,product_code_snapshot,product_name_snapshot,unit_price_pence_snapshot,amount_pence,secure_token,customer_token,terms_accepted_at) VALUES('payer-booking','BSE-SYNTHETIC','event','product','wait-payer','payer','Synthetic payer','payer@example.test',1,'SATURDAY_EXPERIENCE','Saturday Experience',5000,5000,'payer-secure','payer-customer',CURRENT_TIMESTAMP);
  UPDATE special_event_waitlist_offers SET expires_at='2001-01-01T00:00:00.000Z' WHERE id='payer-offer';
  INSERT INTO special_event_hold_days(hold_id,day_id,places) VALUES('wait-payer','day',1);
  INSERT INTO special_event_booking_days(booking_id,day_id,places) VALUES('payer-booking','day',1);
`);
await expireEventWaitlistOffers(env);
assert.equal(db.prepare("SELECT status FROM special_event_waitlist_offers WHERE id='payer-offer'").get().status,'CHECKOUT');
assert.equal(db.prepare("SELECT count(*) n FROM special_event_holds WHERE id='wait-payer' AND status='ACTIVE' AND julianday(expires_at)>julianday('now')").get().n,1);
const before=db.prepare("SELECT authorised_inventory n FROM special_event_waitlist_settings WHERE product_id='product'").get().n;
env.PAYMENT_RECONCILIATION_ENABLED='true';
env.SUMUP_MERCHANT_CODE='SYNTHETIC';
const ageBooking=()=>db.exec("UPDATE special_event_bookings SET updated_at='2001-01-01' WHERE id='payer-booking'");
const row=()=>db.prepare("SELECT status,provider_checkout_id FROM special_event_bookings WHERE id='payer-booking'").get();
const captured={id:'provider-1',checkout_reference:'BSE-SYNTHETIC',merchant_code:'SYNTHETIC',currency:'GBP',amount:50,status:'PAID',transactions:[{id:'transaction-1',status:'SUCCESSFUL',currency:'GBP',amount:50}]};
let settled=0;
const recover={list:async reference=>{assert.equal(reference,captured.checkout_reference);return [captured]},retrieve:async()=>captured,special:async()=>{settled++}};
ageBooking();
await assert.rejects(()=>recoverWaitlistCheckout(env,{...recover,list:async()=>{throw Error('Synthetic timeout')}}),/Synthetic timeout/);
assert.equal(row().status,'PENDING');
ageBooking();
await recoverWaitlistCheckout(env,{...recover,list:async()=>[]});
assert.equal(row().provider_checkout_id,null);
ageBooking();
db.exec("CREATE TRIGGER synthetic_write_failure BEFORE UPDATE OF provider_checkout_id ON special_event_bookings BEGIN SELECT RAISE(ABORT,'Synthetic write failure'); END");
await assert.rejects(()=>recoverWaitlistCheckout(env,recover),/Synthetic write failure/);
assert.equal(row().status,'PENDING');
assert.equal(row().provider_checkout_id,null);
db.exec("DROP TRIGGER synthetic_write_failure");
ageBooking();
await Promise.all([recoverWaitlistCheckout(env,recover),recoverWaitlistCheckout(env,recover)]);
assert.equal(row().provider_checkout_id,'provider-1');
assert.equal(settled,1);
db.exec(readFileSync(new URL('../migrations/0038_confirmation_dispatch_reliability.sql',import.meta.url),'utf8'));
db.exec(readFileSync(new URL('../migrations/0039_payment_reconciliation.sql',import.meta.url),'utf8'));
const payer=()=>db.prepare("SELECT * FROM special_event_bookings WHERE id='payer-booking'").get();
await applySpecialEventCheckoutState(env,payer(),{...captured,status:'PENDING',transactions:[]});
assert.equal(payer().status,'PENDING');
db.exec('SAVEPOINT simulated_failure');
await applySpecialEventCheckoutState(env,payer(),{...captured,status:'FAILED',transactions:[]});
assert.equal(db.prepare("SELECT status FROM special_event_holds WHERE id='wait-payer'").get().status,'RELEASED');
assert.equal(db.prepare("SELECT authorised_inventory n FROM special_event_waitlist_settings WHERE product_id='product'").get().n,before+1);
db.exec('ROLLBACK TO simulated_failure; RELEASE simulated_failure');
await applySpecialEventCheckoutState(env,payer(),captured);
assert.equal(payer().status,'PAID');
assert.equal(db.prepare("SELECT status FROM special_event_holds WHERE id='wait-payer'").get().status,'CONSUMED');
assert.equal(db.prepare("SELECT status FROM special_event_waitlist_offers WHERE id='payer-offer'").get().status,'BOOKED');
assert.equal(db.prepare("SELECT count(*) n FROM special_event_confirmation_outbox WHERE booking_id='payer-booking'").get().n,1);
assert.match(worker,/issued_reason==='COMPLIMENTARY_CLASS'.*Math\.min\(total,Math\.max\(0,Number\(unitPrice\)/s);
assert.match(worker,/ticketProductCode!==['"]CLASS_SOCIAL['"]/);
assert.match(worker,/COMPLIMENTARY_CAMPAIGN_ID='complimentary-2026-12-11'/);
assert.match(worker,/send_enabled:String\(env\.COMPLIMENTARY_CAMPAIGN_SEND_ENABLED/);
assert.doesNotMatch(worker,/action==='SEND_COMPLIMENTARY_CAMPAIGN'/);

db.exec(readFileSync(new URL('../migrations/0045_regular_class_waitlist.sql',import.meta.url),'utf8'));
db.exec(`INSERT INTO classes(id,title,venue,location,starts_at,capacity,price_pence,status)
VALUES('regular','Synthetic Friday','Local','Local','2099-05-08T18:00:00Z',1,800,'open');
INSERT INTO waiting_list(id,class_id,customer_name,customer_email,quantity,created_at) VALUES
('regular-first','regular','First Dancer','first@example.test',1,'2026-01-01'),
('regular-next','regular','Next Dancer','next@example.test',1,'2026-01-02');
INSERT INTO bookings(id,reference,class_id,customer_name,customer_email,quantity,amount_pence,status,paid_at)
VALUES('cancelled-source','BS-SYNTHETIC-CANCELLED','regular','Cancelled Dancer','cancelled@example.test',1,800,'CANCELLED',CURRENT_TIMESTAMP);
`);
import app from '../_worker.js';
db.exec('SAVEPOINT friday_dispatch');
const origin='https://bootscootinlinedancing.co.uk';
const hq={...env,ADMIN_EMAIL:'hq@example.test',EMAIL_FROM:'sender@example.test'};
const admin=(body,email=hq.ADMIN_EMAIL)=>app.fetch(new Request(origin+'/ranch/api/admin/bookings',{
  method:body?'PATCH':'GET',headers:{origin,'Cf-Access-Authenticated-User-Email':email,'Content-Type':'application/json'},body:JSON.stringify(body)
}),hq,{});
const approveFriday={id:'regular-first',action:'APPROVE_REGULAR_WAITING',quantity:1,cancellation_reference:'BS-SYNTHETIC-CANCELLED',reason:'Fixture'};
const originalFetch=globalThis.fetch;
const attempts=[];
try{
  globalThis.fetch=async(url,{headers,body})=>{
    assert.equal(url,'https://api.resend.com/emails');
    attempts.push({key:headers['Idempotency-Key'],body});
    if(attempts.length===1)throw Error('Simulated timeout');
    return Response.json(attempts.length===2?{}:{id:'fixture-receipt'});
  };
  assert.equal((await admin(approveFriday,'')).status,401);
  assert.equal((await admin(approveFriday)).status,503);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM regular_class_waitlist_offers').get().n,0);
  hq.RESEND_API_KEY='synthetic';
  const failed=await admin(approveFriday);
  assert.equal(failed.status,502);
  const retry={action:'RETRY_REGULAR_WAITING',id:(await failed.json()).offer_id};
  const offer=()=>db.prepare('SELECT * FROM regular_class_waitlist_offers WHERE id=?').get(retry.id);
  const before=offer();
  assert.equal(before.status,'APPROVED');
  assert.equal((await (await admin()).json()).waiting.find(w=>w.id==='regular-first').retry_offer_id,retry.id);
  assert.equal((await admin(retry,'other@example.test')).status,403);
  assert.equal((await admin(retry)).status,502);
  assert.deepEqual(offer(),before);
  assert.equal((await admin(retry)).status,201);
  assert.deepEqual({...offer()},{...before,status:'SENT'});
  assert.equal((await admin(retry)).status,409);
  assert.equal(attempts.length,3);
  assert(attempts[0].key);
  assert.deepEqual(attempts[1],attempts[0]);
  assert.deepEqual(attempts[2],attempts[0]);
  const link=new URL(JSON.parse(attempts[0].body).text.split(' ').at(-1));
  const view=await app.fetch(new Request(origin+'/api/regular-class-invitation?token='+link.searchParams.get('class_waitlist')),hq,{});
  assert.equal(view.status,200);
  assert.equal((await view.json()).offer.expires_at,before.expires_at);
}finally{
  globalThis.fetch=originalFetch;
  db.exec('ROLLBACK TO friday_dispatch; RELEASE friday_dispatch');
}
db.exec(`
INSERT INTO booking_holds(id,class_id,quantity,expires_at) VALUES('regular-wait-hold','regular',1,'2099-05-07T18:00:00Z');
`);
const offerRegular=db.prepare("INSERT INTO regular_class_waitlist_offers(id,waiting_id,cancellation_booking_id,hold_id,quantity,token_hash,expires_at,actor,reason) VALUES(?,?,'cancelled-source','regular-wait-hold',1,?,'2099-05-07T18:00:00Z','test','synthetic cancellation')");
assert.throws(()=>offerRegular.run('skipped','regular-next','skip-token'),/REGULAR_WAITLIST_RESERVATION_NOT_AVAILABLE/);
offerRegular.run('regular-offer','regular-first','first-token');
assert.equal(db.prepare("SELECT status FROM waiting_list WHERE id='regular-first'").get().status,'OFFERED');
db.exec("UPDATE regular_class_waitlist_offers SET status='DECLINED' WHERE id='regular-offer'");
assert.equal(db.prepare("SELECT julianday(expires_at)<=julianday('now') expired FROM booking_holds WHERE id='regular-wait-hold'").get().expired,1);
assert.equal(db.prepare("INSERT INTO booking_holds(id,class_id,quantity,expires_at) VALUES('public-attempt','regular',1,'2099-05-07T18:00:00Z')").run().changes,0);
assert.equal(db.prepare("SELECT status FROM waiting_list WHERE id='regular-first'").get().status,'CANCELLED');

//CAMPAIGN
db.exec('SAVEPOINT campaign_test');
const sourceClass='class-social-2026-12-11-low-places';
db.exec(`
INSERT INTO classes(id,title,venue,location,starts_at,capacity,price_pence,status) VALUES
('${sourceClass}','December','Local','Local','2026-12-11T19:30:00Z',75,800,'open'),
('new-friday','Friday Test','Local','Local','2027-05-07T18:30:00Z',75,800,'open');
INSERT INTO bookings(id,reference,class_id,customer_name,customer_email,quantity,amount_pence,status,paid_at)
VALUES('group1','SYNTHETIC-GROUP','${sourceClass}','Alex Test','alex@example.test',3,2400,'PAID',CURRENT_TIMESTAMP);
INSERT INTO booking_attendees(id,booking_id,class_id,role,place_number,snapshot_name,snapshot_email) VALUES
('lead','group1','${sourceClass}','LEAD',1,'Alex Test','alex@example.test'),
('guest1','group1','${sourceClass}','GUEST',2,'Sam Test',NULL),
('guest2','group1','${sourceClass}','GUEST',3,'Chris Test','chris@example.test');
`);
const call=async(path,body,overrides={})=>app.fetch(new Request(origin+'/api/'+path,{
  method:body?'POST':'GET',headers:{origin,'Cf-Access-Authenticated-User-Email':hq.ADMIN_EMAIL,'Content-Type':'application/json'},body:JSON.stringify(body)
}),{...hq,RESEND_API_KEY:'',...overrides},{waitUntil(){}});
const campaignPath='admin/complimentary-admission-campaign';
db.exec(readFileSync(new URL('../migrations/0046_complimentary_email_outbox.sql',import.meta.url),'utf8'));
const campaign=await (await call(campaignPath,{action:'PREPARE',confirmation:'PREPARE 11 DECEMBER COMPLIMENTARY CAMPAIGN — DO NOT SEND'})).json();
assert.equal(campaign.send_enabled,false,JSON.stringify(campaign.error));
const buyer=campaign.recipients.find(x=>x.email==='alex@example.test');
const guest=campaign.recipients.find(x=>x.email==='chris@example.test');
assert.equal(campaign.recipients.length,2);
assert.equal(buyer.codes.length,2);
assert.equal(guest.codes.length,1);
assert.equal(new Set([...buyer.codes,...guest.codes]).size,3);
assert(buyer.codes.every(code=>buyer.preview_html.includes(code)&&!guest.preview_html.includes(code)));
assert(!buyer.preview_html.includes(guest.codes[0]));
assert(buyer.preview_html.includes('Sam Test'));
const approval={action:'DISPATCH',confirmation:'APPROVE AND SEND 11 DECEMBER COMPLIMENTARY CAMPAIGN',entitlement_count:3,recipient_count:2};
assert.equal((await call(campaignPath,approval)).status,409);
assert.equal(db.prepare('SELECT COUNT(*) n FROM complimentary_email_outbox').get().n,0);
db.exec('SAVEPOINT delivery_fixture');
const savedFetch=globalThis.fetch, deliveries=[];
try{
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'https://api.resend.com/emails');
    const payload=JSON.parse(options.body);
    deliveries.push(payload);
    assert(options.headers['Idempotency-Key']);
    return Response.json({id:'synthetic-provider-'+deliveries.length});
  };
  const enabled={COMPLIMENTARY_CAMPAIGN_SEND_ENABLED:'true',RESEND_API_KEY:'synthetic-key',EMAIL_FROM:'Boot Scootin <test@example.test>'};
  assert.equal((await call(campaignPath,{...approval,recipient_count:99},enabled)).status,409);
  const sent=await (await call(campaignPath,approval,enabled)).json();
  assert.equal(sent.ok,true,JSON.stringify(sent));
  assert.equal(deliveries.length,2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM complimentary_email_outbox WHERE state='ACCEPTED'").get().n,2);
  for(const row of deliveries){
    const own=row.to[0]===buyer.email?buyer:guest,other=row.to[0]===buyer.email?guest:buyer;
    assert(own.codes.every(code=>row.html.includes(code)));
    assert(other.codes.every(code=>!row.html.includes(code)));
  }
  await call(campaignPath,approval,enabled);
  assert.equal(deliveries.length,2);
}finally{
  globalThis.fetch=savedFetch;db.exec('ROLLBACK TO delivery_fixture; RELEASE delivery_fixture');
}
for(const preview of [buyer.preview_html,guest.preview_html]){
  assert.match(preview,/home now and recovering/);
  assert.doesNotMatch(preview,/still in hospital|doctors/);
  assert.match(preview,/1 January to 31 December 2027 inclusive/);
  assert.match(preview,/at least 24 hours before class/);
  assert.match(preview,/https:\/\/bootscootinlinedancing\.co\.uk\/bookings\.html/);
}
const reservation={name:'Alex Test',email:buyer.email,classId:'new-friday',quantity:1,terms_accepted:true,promo_code:buyer.codes[0],ticket_product_code:'CLASS_SOCIAL'};
const RealDate=Date;
globalThis.Date=class extends RealDate{
  static now(){return RealDate.parse('2027-01-08T12:00:00Z');}
  constructor(...args){super(...(args.length?args:[Date.now()]));}
};
try{
  const purchase=async()=>call('class-reservations',reservation);
  const result=await (await purchase()).json();
  assert.equal(result.total_pence,0,result.error);
  assert.equal(result.status,'PAID');
  assert.equal((await purchase()).ok,false);
  const cancelled=await call('booking-cancel',{token:result.secure_token});
  assert(cancelled.ok,await cancelled.text());
  Object.assign(reservation,{quantity:2,promo_codes:buyer.codes});
  const groupResult=await (await purchase()).json();
  assert.equal(groupResult.total_pence,0,groupResult.error);
  const status=await (await call('booking-status?token='+groupResult.secure_token)).json();
  assert.match(status.cancellation_guidance,/complimentary/);
  assert.equal(status.ticket_product_code,'CLASS_SOCIAL');
  const groupCancel=await (await call('booking-cancel',{token:groupResult.secure_token})).json();
  assert.equal(groupCancel.refund_status,'COMPLIMENTARY_RESTORED');
  assert.equal(db.prepare("SELECT count(*) n FROM complimentary_checkout_claims WHERE status='RESTORED'").get().n,2);
  delete reservation.promo_codes;
  reservation.quantity=1;
  const again=await (await purchase()).json();
  assert.equal(again.total_pence,0,again.error);
  const report=await (await admin()).json();
  const entry=report.bookings.find(b=>b.reference===again.reference);
  assert.deepEqual([entry.original_amount_pence,entry.discount_pence,entry.amount_pence],[800,800,0]);
  assert.equal(report.stats.paid,2400);
  assert.equal(report.stats.refunds_due,0);
}finally{globalThis.Date=RealDate;db.exec('ROLLBACK TO campaign_test; RELEASE campaign_test');}
console.log('PASS duplicate queue protection, transactional confirmation, cancellation-only inventory, FIFO offer approval/dispatch, private email verification, expiry release, complimentary one-ticket scope and campaign no-send guard.');
