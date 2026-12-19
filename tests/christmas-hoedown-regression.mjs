import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {recoverComplimentaryCheckout} from '../payment-reconciliation.js';
const root=new URL('../',import.meta.url);
// Keep the historical December checkout scenario independent of the host clock.
const HostDate=Date;
globalThis.Date=class extends HostDate{static now(){return HostDate.parse('2026-12-17T12:00:00Z')}constructor(...args){super(...(args.length?args:[Date.now()]))}};
const schema=readFileSync(new URL('fixtures/schema-only-20261112.sql',import.meta.url),'utf8');
const migration=readFileSync(new URL('../migrations/0042_christmas_hoedown.sql',import.meta.url),'utf8');
const source=readFileSync(new URL('../_worker.js',import.meta.url),'utf8').replaceAll("'./special-events.js'",JSON.stringify(new URL('../special-events.js',import.meta.url).href)).replaceAll("'./payment-reconciliation.js'",JSON.stringify(new URL('../payment-reconciliation.js',import.meta.url).href)).replaceAll("'./event-waiting-list-api.js'",JSON.stringify(new URL('../event-waiting-list-api.js',import.meta.url).href));
const mod=await import(`data:text/javascript;base64,${Buffer.from(source+'\nexport {classTicketProducts,resolveTicketProduct,bookingConfirmationPayload,bookingActionLinks,bookingCalendar,applySumUpCheckoutState,bookingWithClass};').toString('base64')}`);
const db=new DatabaseSync(':memory:');db.exec(schema);for(const name of ['0038_confirmation_dispatch_reliability.sql','0039_payment_reconciliation.sql']){const file=new URL('../migrations/'+name,import.meta.url);if(existsSync(file))db.exec(readFileSync(file,'utf8'))}db.exec('PRAGMA foreign_keys=ON');db.exec("INSERT INTO booking_confirmation_policy(id,eligible_paid_from,delivery_enabled) VALUES(1,'2026-01-01',0)");db.exec(migration);db.exec(migration);
const id=mod.CHRISTMAS_HOEDOWN.id;
let klass=db.prepare('SELECT * FROM classes WHERE id=?').get(id);assert.equal(klass.status,'draft');assert.equal(klass.capacity,50);assert.equal(klass.price_pence,800);assert.equal(klass.starts_at,'2026-12-18T19:15:00.000Z');assert.equal(klass.ends_at,'2026-12-19T01:00:00.000Z');assert.equal(db.prepare('SELECT count(*) n FROM classes WHERE id=?').get(id).n,1);assert.equal(db.prepare('SELECT count(*) n FROM bookings').get().n,0);
assert.equal(createHash('sha256').update(readFileSync(new URL('../christmas-hoedown-18-december-2026.png',import.meta.url))).digest('hex'),'d52ed7b5732f228fef367007e9486f6379ed58dce3937b6ef9a83c1e59581056');
// A differently configured existing entry or same-day venue duplicate must abort, never overwrite.
const different=new DatabaseSync(':memory:');different.exec(schema);different.exec(migration);different.prepare('UPDATE classes SET price_pence=600 WHERE id=?').run(id);assert.throws(()=>different.exec(migration),/CHRISTMAS_EXISTING_ENTRY_DIFFERS/);assert.equal(different.prepare('SELECT price_pence FROM classes WHERE id=?').get(id).price_pence,600);
const duplicate=new DatabaseSync(':memory:');duplicate.exec(schema);duplicate.exec(`INSERT INTO classes(id,title,venue,location,starts_at,price_pence,capacity,status) VALUES('prior-draft','Existing Christmas draft','Low Places Bar','Synthetic venue','2026-12-18T19:15:00Z',800,50,'draft')`);assert.throws(()=>duplicate.exec(migration),/CHRISTMAS_DUPLICATE_REQUIRES_REVIEW/);assert.equal(duplicate.prepare('SELECT count(*) n FROM classes').get().n,1);
// Historical fixture uses application time and SQLite time consistently.
const fixtureSql=sql=>globalThis.Date===HostDate?sql:sql.replace(/'now'/g, "'2026-12-17T12:00:00Z'");
const prepare=(sql,args=[])=>({sql:fixtureSql(sql),args,bind(...v){return prepare(sql,v)},async first(){return db.prepare(fixtureSql(sql)).get(...args)||null},async all(){return {results:db.prepare(fixtureSql(sql)).all(...args)}},async run(){return {success:true,meta:db.prepare(fixtureSql(sql)).run(...args)}}});
const env={PAYMENT_RECONCILIATION_ENABLED:process.env.TEST_RECONCILIATION==='true'?'true':'false',ADMIN_EMAIL:'owner@example.test',SUMUP_API_KEY:'SYNTHETIC_ONLY',SUMUP_MERCHANT_CODE:'SYNTHETIC',BOOKINGS_DB:{prepare,async batch(items){db.exec('BEGIN');try{const result=items.map(s=>({success:true,meta:db.prepare(s.sql).run(...s.args)}));db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}}};
let providerCalls=[],checkouts=new Map(),counter=0;
globalThis.fetch=async(url,options={})=>{
 providerCalls.push({url,method:options.method});
 assert(url.startsWith('https://api.sumup.com/v0.1/checkouts'),'Synthetic tests must never contact a real service');
 if(options.method==='POST'){const payload=JSON.parse(options.body);assert.equal(payload.currency,'GBP');assert.equal(payload.merchant_code,'SYNTHETIC');assert.equal(payload.amount%8,0);const cid=`synthetic-checkout-${++counter}`;checkouts.set(cid,{...payload,id:cid,status:'PENDING'});return Response.json({id:cid,hosted_checkout_url:`https://pay.example.test/${cid}`})}
 return Response.json(checkouts.get(url.split('/').at(-1)));
};
const request=(path,body)=>mod.default.fetch(new Request(`https://bootscootinlinedancing.co.uk${path}`,{method:body?'POST':'GET',headers:{origin:'https://bootscootinlinedancing.co.uk','content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env,{waitUntil(){}});
let response=await request('/api/classes?calendar=1');assert.equal(response.status,200);assert(!(await response.json()).some(c=>c.id===id),'draft seed is not advertised');
// Synthetic publication only; this database has no production binding.
db.prepare("UPDATE classes SET status='open' WHERE id=?").run(id);db.exec(migration);assert.equal(db.prepare('SELECT status FROM classes WHERE id=?').get(id).status,'open','rerunning the seed must not reset publication');
response=await request('/api/classes?calendar=1');const calendar=await response.json(),event=calendar.find(c=>c.id===id);assert(event);assert.equal(event.price_pence,800);assert.equal(event.event_type,'CHRISTMAS_HOEDOWN');assert.equal(event.ticket_products.length,1);assert.equal(event.ticket_products[0].code,'CLASS_SOCIAL');assert.equal(event.ticket_products[0].class_pass_eligible,false);assert.equal(event.social_only_enabled,0);
const body={classId:id,name:'Synthetic Christmas Guest',email:'christmas@example.test',quantity:2,terms_accepted:true,ticket_product_code:'CLASS_SOCIAL',guests:[{place_number:2,name:'Synthetic Christmas Friend',email:'friend@example.test'}]};
for(const ticket_product_code of ['SOCIAL_ONLY','BEGINNER_SOCIAL','IMPROVER_SOCIAL','BEGINNER_IMPROVER_SOCIAL']){response=await request('/api/class-reservations',{...body,ticket_product_code});assert.equal(response.status,409);}
response=await request('/api/class-reservations',{...body,promo_code:'SYNTHETIC'});assert.equal(response.status,409);assert.equal(providerCalls.length,0);
response=await request('/api/class-reservations',body);assert.equal(response.status,201,await response.clone().text());const result=await response.json();let booking=db.prepare('SELECT * FROM bookings WHERE reference=?').get(result.reference);assert(booking);assert.equal(booking.amount_pence,1600);assert.equal(booking.ticket_unit_price_pence,800);assert.equal(booking.ticket_product_label,'Christmas Hoedown admission');assert.equal(booking.ticket_ends_at,'2026-12-19T01:00:00.000Z');assert.equal(booking.status,'PENDING');assert.equal(providerCalls.filter(c=>c.method==='POST').length,1);
// Authoritative synthetic checkout GET drives the existing webhook, never a new charge.
const checkout=checkouts.get(booking.provider_checkout_id);Object.assign(checkout,{status:'PAID',transaction_id:'synthetic-christmas-paid',transactions:[{id:'synthetic-christmas-paid',status:'SUCCESSFUL',amount:16,currency:'GBP'}]});
response=await request('/api/sumup-webhook',{id:checkout.id,event_type:'CHECKOUT_STATUS_CHANGED'});assert.equal(response.status,204,await response.clone().text());await request('/api/sumup-webhook',{id:checkout.id,event_type:'CHECKOUT_STATUS_CHANGED'});
booking=await mod.bookingWithClass(env,booking.id);assert.equal(booking.status,'PAID');assert.equal(db.prepare('SELECT count(*) n FROM booking_confirmation_jobs WHERE booking_id=?').get(booking.id).n,1);assert.equal(db.prepare('SELECT count(*) n FROM booking_attendees WHERE booking_id=?').get(booking.id).n,2);
const copy=mod.bookingConfirmationPayload({...env,EMAIL_FROM_BOOKINGS:'Boot Scootin <bookings@example.test>'},booking);for(const expected of ['Christmas Hoedown','18 December 2026','Low Places','Christmas Hoedown admission','7:30–8:30 pm','1:00 am Saturday 19 December','£16.00'])assert(copy.text.includes(expected),expected);assert(copy.html.includes('Christmas Hoedown admission'));
const google=new URL(mod.bookingActionLinks(booking).google);assert.equal(google.searchParams.get('dates'),'20261218T191500Z/20261219T010000Z');
response=await mod.bookingCalendar(new Request('https://bootscootinlinedancing.co.uk/api/booking-calendar'),env,new URL(`https://bootscootinlinedancing.co.uk/api/booking-calendar?token=${booking.secure_token}`));assert((await response.text()).includes('DTEND:20261219T010000Z'));
// Even accidentally copied normal-class configuration cannot offer a £6/£4 alternative.
const malformed={...klass,price_pence:600,social_only_enabled:1,social_only_price_pence:400,booking_format:'BEGINNER_IMPROVER'};assert.deepEqual((await mod.classTicketProducts(env,malformed)).map(p=>p.price_pence),[800]);assert.equal((await mod.resolveTicketProduct(env,malformed,{ticket_product_code:'SOCIAL_ONLY'})).status,409);
assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
globalThis.Date=HostDate;
db.exec(readFileSync(new URL('../migrations/0044_waitlists_and_complimentary_campaigns.sql',import.meta.url),'utf8'));
db.exec(`
INSERT INTO classes(id,title,venue,location,starts_at,ends_at,price_pence,capacity,status) VALUES('synthetic-free-class','Synthetic 2027 Class','Local venue','Local address','2027-12-24T19:00:00Z','2027-12-24T21:00:00Z',800,10,'open');
INSERT INTO promotions(id,name,code_prefix,discount_type,discount_value,uses_per_customer,personal_only,active) VALUES('synthetic-complimentary','Synthetic admission','THANKYOU','FIXED',0,1,1,1);
INSERT INTO complimentary_admission_campaigns(id,promotion_id,name,valid_from,valid_until,email_subject,created_by) VALUES('synthetic-campaign','synthetic-complimentary','Synthetic campaign','2027-01-01','2027-12-31','Synthetic only','test');
INSERT INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,active) VALUES('synthetic-code','synthetic-complimentary','THANKYOU-SYNTHETIC','complimentary@example.test','COMPLIMENTARY_CLASS',1);
INSERT INTO complimentary_admission_entitlements(id,campaign_id,promotion_code_id,recipient_name,recipient_email) VALUES('synthetic-entitlement','synthetic-campaign','synthetic-code','Synthetic Guest','complimentary@example.test');
`);
const freeBody={...body,classId:'synthetic-free-class',email:'complimentary@example.test',quantity:1,guests:[],promo_code:'THANKYOU-SYNTHETIC'};
const providerCount=providerCalls.length;
const free=await request('/api/class-reservations',freeBody);
assert.equal(free.status,201,await free.clone().text());
const freeResult=await free.json();
assert.equal(freeResult.total_pence,0);
assert.equal(providerCalls.length,providerCount);
for(const [quantity,number,expected] of [[2,2,0],[3,2,800],[4,4,0]]){
  const email=`synthetic-multi-${quantity}@example.test`,codes=[];
  for(let i=0;i<number;i++){
    const key=`GROUP-${quantity}-${i}`;codes.push(key);
    db.prepare("INSERT INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,active) VALUES(?,'synthetic-complimentary',?,?,'COMPLIMENTARY_CLASS',1)").run(key,key,email);
    db.prepare("INSERT INTO complimentary_admission_entitlements(id,campaign_id,promotion_code_id,recipient_name,recipient_email) VALUES(?,'synthetic-campaign',?,'Synthetic Attendee',?)").run(key,key,email);
  }
  const result=await request('/api/class-reservations',{...freeBody,email,quantity,promo_code:'',promo_codes:codes});
  assert.equal(result.status,201,await result.clone().text());
  const payload=await result.json(),b=db.prepare('SELECT * FROM bookings WHERE reference=?').get(payload.reference);
  assert.equal(b.amount_pence,expected);
  assert.equal(b.status,expected?'PENDING':'PAID');
  assert.equal(db.prepare('SELECT count(*) n FROM complimentary_checkout_claims WHERE booking_id=? AND status=?').get(b.id,expected?'HELD':'REDEEMED').n,number);
  if(expected){
    const checkout=checkouts.get(b.provider_checkout_id);
    Object.assign(checkout,{status:'FAILED'});
    assert.equal((await request('/api/sumup-webhook',{id:checkout.id,event_type:'CHECKOUT_STATUS_CHANGED'})).status,204);
    assert.equal(db.prepare("SELECT count(*) n FROM complimentary_checkout_claims WHERE booking_id=? AND status='RELEASED'").get(b.id).n,number);
  }else{
    assert.equal((await request('/api/booking-cancel',{token:b.secure_token})).status,200);
    assert.equal(db.prepare("SELECT count(*) n FROM complimentary_checkout_claims WHERE booking_id=? AND status='RESTORED'").get(b.id).n,number);
  }
}
const freeBooking=db.prepare('SELECT * FROM bookings WHERE reference=?').get(freeResult.reference);
assert.equal(freeBooking.status,'PAID');
assert.equal(db.prepare('SELECT count(*) n FROM booking_attendees WHERE booking_id=?').get(freeBooking.id).n,1);
assert.equal(db.prepare('SELECT count(*) n FROM booking_confirmation_jobs WHERE booking_id=?').get(freeBooking.id).n,1);
assert.equal(db.prepare("SELECT status FROM complimentary_admission_entitlements WHERE id='synthetic-entitlement'").get().status,'REDEEMED');
const refunded=await request('/api/booking-cancel',{token:freeResult.secure_token});
assert.equal(refunded.status,200,await refunded.clone().text());
assert.equal(db.prepare("SELECT status FROM complimentary_admission_entitlements WHERE id='synthetic-entitlement'").get().status,'ISSUED');
assert.equal(db.prepare("SELECT active FROM promotion_codes WHERE id='synthetic-code'").get().active,1);
const beforeRetry=providerCalls.length;
assert.equal((await request('/api/class-reservations',freeBody)).status,201);
assert.equal(providerCalls.length,beforeRetry);
const originalGroup=db.prepare('SELECT * FROM bookings WHERE class_id=? AND status=?').get(id,'PAID');
const originalAttendees=db.prepare('SELECT id,snapshot_email FROM booking_attendees WHERE booking_id=? ORDER BY place_number').all(originalGroup.id);
const groupCodes=originalAttendees.map((attendee,index)=>{
  const code=`ORIGINAL-GROUP-${index}`,recipient=attendee.snapshot_email||originalGroup.customer_email;
  db.prepare("INSERT INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,active) VALUES(?,'synthetic-complimentary',?,?,'COMPLIMENTARY_CLASS',1)").run(code,code,recipient);
  db.prepare("INSERT INTO complimentary_admission_entitlements(id,campaign_id,promotion_code_id,source_booking_id,source_attendee_id,recipient_name,recipient_email) VALUES(?,'synthetic-campaign',?,?,?,'Synthetic group attendee',?)").run(code,code,originalGroup.id,attendee.id,recipient);
  return code;
});
const groupRequest={...freeBody,email:originalGroup.customer_email,quantity:2,promo_code:'',promo_codes:groupCodes};
assert.equal((await request('/api/class-reservations',{...groupRequest,email:'outsider@example.test'})).status,400);
const attempts=await Promise.all([request('/api/class-reservations',groupRequest),request('/api/class-reservations',groupRequest)]);
assert.equal(attempts.filter(result=>result.status===201).length,1);
const groupBooking=attempts.find(result=>result.status===201);
assert.equal(groupBooking.status,201,await groupBooking.clone().text());
const groupResult=await groupBooking.json();
assert.equal(groupResult.total_pence,0);
assert.equal((await request('/api/class-reservations',groupRequest)).status,400);
assert.equal((await request('/api/booking-cancel',{token:groupResult.secure_token})).status,200);
db.exec("INSERT INTO classes(id,title,venue,location,starts_at,ends_at,price_pence,capacity,status) VALUES('synthetic-second-date','Synthetic second class','Local venue','Local address','2027-12-31T18:00:00Z','2027-12-31T20:00:00Z',800,10,'open')");
for(const [index,attendee] of originalAttendees.entries()){
  const response=await request('/api/class-reservations',{...freeBody,classId:index?'synthetic-second-date':'synthetic-free-class',email:attendee.snapshot_email||originalGroup.customer_email,promo_code:groupCodes[index]});
  assert.equal(response.status,201,await response.clone().text());
  assert.equal((await response.json()).total_pence,0);
}
const mixedBody={...freeBody,email:'synthetic-multi-3@example.test',quantity:3,promo_code:'',promo_codes:['GROUP-3-0','GROUP-3-1']};
const mixed=await request('/api/class-reservations',mixedBody);
assert.equal(mixed.status,201,await mixed.clone().text());
const mixedBooking=db.prepare('SELECT * FROM bookings WHERE reference=?').get((await mixed.json()).reference);
const lostId=mixedBooking.provider_checkout_id;
const pendingCheckout=checkouts.get(lostId);
db.prepare("UPDATE bookings SET provider_checkout_id=NULL,created_at='2001-01-01' WHERE id=?").run(mixedBooking.id);
env.PAYMENT_RECONCILIATION_ENABLED='true';
let lookups=0;
const recovery={list:async reference=>{lookups++;assert.equal(reference,mixedBooking.reference);return [pendingCheckout]},retrieve:async()=>pendingCheckout,regular:(booking,provider)=>mod.applySumUpCheckoutState(env,booking,provider)};
await Promise.all([recoverComplimentaryCheckout(env,recovery),recoverComplimentaryCheckout(env,recovery)]);
assert.equal(lookups,1);
assert.equal(db.prepare('SELECT provider_checkout_id FROM bookings WHERE id=?').get(mixedBooking.id).provider_checkout_id,lostId);
assert.equal(db.prepare("SELECT count(*) n FROM complimentary_checkout_claims WHERE booking_id=? AND status='HELD'").get(mixedBooking.id).n,2);
Object.assign(pendingCheckout,{status:'PAID',transaction_id:'mixed-late-capture',transactions:[{id:'mixed-late-capture',status:'SUCCESSFUL',amount:8,currency:'GBP'}]});
await Promise.all(Array.from({length:2},()=>request('/api/sumup-webhook',{id:lostId,event_type:'CHECKOUT_STATUS_CHANGED'})));
assert.equal(db.prepare('SELECT status FROM bookings WHERE id=?').get(mixedBooking.id).status,'PAID');
assert.equal(db.prepare("SELECT count(*) n FROM complimentary_checkout_claims WHERE booking_id=? AND status='REDEEMED'").get(mixedBooking.id).n,2);
assert.equal(db.prepare('SELECT count(*) n FROM booking_confirmation_jobs WHERE booking_id=?').get(mixedBooking.id).n,1);
db.exec(readFileSync(new URL('../migrations/0045_regular_class_waitlist.sql',import.meta.url),'utf8'));
db.exec(`INSERT INTO classes(id,title,venue,location,starts_at,ends_at,price_pence,capacity,status) VALUES('friday','Synthetic Friday','Local','Local','2099-05-08T18:00:00Z','2099-05-08T20:00:00Z',800,1,'open');
INSERT INTO waiting_list(id,class_id,customer_name,customer_email,quantity) VALUES('friday-queue','friday','Fictional Friday','friday@example.test',1);
INSERT INTO bookings(id,reference,class_id,customer_name,customer_email,quantity,amount_pence,status,paid_at) VALUES('friday-cancel','BS-FRIDAY-CANCEL','friday','Fictional Cancellation','cancelled@example.test',1,800,'CANCELLED',CURRENT_TIMESTAMP);
INSERT INTO booking_holds(id,class_id,quantity,expires_at) VALUES('regular-wait-friday','friday',1,strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day'));`);
const fridayToken='synthetic-friday-invite';
db.prepare("INSERT INTO regular_class_waitlist_offers(id,waiting_id,cancellation_booking_id,hold_id,quantity,token_hash,expires_at,actor,reason,status) SELECT 'friday-invite','friday-queue','friday-cancel',id,1,?,expires_at,'test','test','SENT' FROM booking_holds WHERE id='regular-wait-friday'").run(createHash('sha256').update(fridayToken).digest('hex'));
const friday=await request('/api/regular-class-invitation',{token:fridayToken,email:'friday@example.test',terms_accepted:true});
assert.equal(friday.status,201,await friday.clone().text());
const fridayBooking=db.prepare('SELECT * FROM bookings WHERE reference=?').get((await friday.json()).reference);
assert.equal((await request('/api/regular-class-invitation',{token:fridayToken,email:'friday@example.test',terms_accepted:true})).status,410);
Object.assign(checkouts.get(fridayBooking.provider_checkout_id),{status:'PAID',transaction_id:'friday-payment',transactions:[{id:'friday-payment',status:'SUCCESSFUL',amount:8,currency:'GBP'}]});
assert.equal((await request('/api/sumup-webhook',{id:fridayBooking.provider_checkout_id,event_type:'CHECKOUT_STATUS_CHANGED'})).status,204);
assert.equal(db.prepare("SELECT status FROM regular_class_waitlist_offers WHERE id='friday-invite'").get().status,'BOOKED');
assert.equal(db.prepare('SELECT count(*) n FROM booking_confirmation_jobs WHERE booking_id=?').get(fridayBooking.id).n,1);
const fridayTickets=(await (await request('/api/booking-status?token='+fridayBooking.secure_token)).json()).admission_tickets;
assert.equal(fridayTickets.length,1);
assert.match(fridayTickets[0].qr,/^BSCLASS:[0-9a-f-]{36}$/);
assert.equal((await (await request('/api/booking-status?reference='+fridayBooking.reference)).json()).admission_tickets,undefined);
const scan=()=>mod.default.fetch(new Request('https://bootscootinlinedancing.co.uk/api/admin/bookings',{method:'PATCH',headers:{Origin:'https://bootscootinlinedancing.co.uk','Content-Type':'application/json','Cf-Access-Authenticated-User-Email':env.ADMIN_EMAIL},body:JSON.stringify({action:'CLASS_QR_CHECK_IN',class_id:'friday',qr:fridayTickets[0].qr})}),env,{});
assert.equal((await scan()).status,200);
assert.equal((await scan()).status,409);
for(const [offset,band,restored] of [[48,'FULL_REFUND',true],[25,'CLASS_CREDIT',true],[24,'CLASS_CREDIT',true],[23+59/60,'LATE_CANCELLATION',false],[-1,'LATE_CANCELLATION',false]]){
  const key='BOUNDARY-'+Math.round(offset*60),email='boundary@example.test';
  db.prepare("INSERT INTO promotion_codes(id,promotion_id,code,customer_email,issued_reason,active) VALUES(?,'synthetic-complimentary',?,?,'COMPLIMENTARY_CLASS',1)").run(key,key,email);
  db.prepare("INSERT INTO complimentary_admission_entitlements(id,campaign_id,promotion_code_id,recipient_name,recipient_email) VALUES(?,'synthetic-campaign',?,'Synthetic boundary',?)").run(key,key,email);
  const booked=await request('/api/class-reservations',{...freeBody,email,promo_code:key});
  assert.equal(booked.status,201,await booked.clone().text());
  const receipt=await booked.json(),RealDate=Date;
  const now=Date.parse('2027-12-24T19:00:00Z')-Math.round(offset*3600000);
  globalThis.Date=class extends RealDate{static now(){return now}constructor(...args){super(...(args.length?args:[now]))}};
  try{
    const response=await request('/api/booking-cancel',{token:receipt.secure_token});
    assert.equal(response.status,200,await response.clone().text());
    const outcome=await response.json();
    assert.equal(outcome.band,band);
    assert.equal(outcome.refund_status,restored?'COMPLIMENTARY_RESTORED':'COMPLIMENTARY_USED');
    assert.equal(db.prepare('SELECT active FROM promotion_codes WHERE id=?').get(key).active,Number(restored));
    assert.deepEqual((await (await request('/api/booking-status?token='+receipt.secure_token)).json()).admission_tickets,[]);
  }finally{globalThis.Date=RealDate;}
}
if(process.env.CHRISTMAS_EVIDENCE){writeFileSync(`${process.env.CHRISTMAS_EVIDENCE}/synthetic-calendar.json`,JSON.stringify([event]));writeFileSync(`${process.env.CHRISTMAS_EVIDENCE}/synthetic-confirmation.html`,copy.html)}
console.log('PASS Christmas draft seed/duplicates, unchanged flyer, £8-only tickets, synthetic checkout/payment callback, two attendees, one confirmation, full programme/venue/date/price and next-day calendar end. No real provider calls or emails.');
