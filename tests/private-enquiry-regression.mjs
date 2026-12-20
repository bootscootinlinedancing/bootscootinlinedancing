import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {JSDOM} from 'jsdom';
import worker from '../_worker.js';

const read = file => readFileSync(new URL('../'+file,import.meta.url),'utf8');
const db = new DatabaseSync(':memory:');
db.exec(read('tests/fixtures/schema-only-20261112.sql'));
const prepare = (sql, args=[]) => ({
  bind(...params){return prepare(sql,params)},
  async first(){return db.prepare(sql).get(...args) || null},
  async all(){return {results:db.prepare(sql).all(...args)}},
  async run(){return {success:true,meta:db.prepare(sql).run(...args)}},
});
const env = {BOOKINGS_DB:{prepare,async batch(items){
  db.exec('BEGIN');
  try {const out=[];for(const item of items)out.push(await item.run());db.exec('COMMIT');return out}
  catch(error){db.exec('ROLLBACK');throw error}
}},ADMIN_EMAIL:'preview@example.test',RESEND_API_KEY:'local-test-only',EMAIL_FROM:'Local Test <local@example.test>',EMAIL_FROM_EVENTS:'Local Test <local@example.test>'};
const origin='https://bootscootinlinedancing.co.uk';
const context={waitUntil(){}};
const request = (path, options) => worker.fetch(new Request(origin+path,options),env,context);
const received=[];
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(url).host,'api.resend.com','only the fake transactional email transport is stubbed');
  received.push(JSON.parse(options.body));
  return Response.json({id:'local-email'});
};
const client = () => {
  const dom=new JSDOM(read('private-events.html'),{url:origin+'/private-events',runScripts:'outside-only',pretendToBeVisual:true});
  const {window}=dom;
  window.HTMLElement.prototype.scrollIntoView=function(){};
  let pending;
  window.fetch=(path,options)=>(pending=request(path,options));
  window.eval(read('private-events.js'));
  const form=window.document.querySelector('#privateEventForm');
  const field=name=>form.elements.namedItem(name);
  const set=(name,value)=>{field(name).value=value;field(name).dispatchEvent(new window.Event('input',{bubbles:true}));};
  const submit=async ()=>{
    pending=undefined;
    form.dispatchEvent(new window.Event('submit',{cancelable:true,bubbles:true}));
    const response=await pending;
    await new Promise(resolve=>setImmediate(resolve));
    return response;
  };
  return {dom,window,form,field,set,submit};
};
const common={customer_name:'Test Dancer',customer_email:'dancer@example.test',event_type:'Hen party',preferred_date:'2027-08-14',guest_count:'25'};
const populate=(c)=>{for(const [k,v] of Object.entries(common))c.set(k,v);c.window.document.getElementById('privateEventConsent').checked=true;};

const c=client();
assert.equal(c.form.querySelector('details').open,false);
assert(c.field('event_type_other').disabled);
populate(c);
assert.equal(await c.submit(),undefined,'no submission without a location');
assert.equal(c.field('venue_address').validationMessage,'Enter a town, area or venue postcode.');
c.set('venue_address','Kings Heath, Birmingham');
let result=await c.submit();
assert.equal(result.status,201,'local request should succeed');
assert(c.form.hidden);
assert.equal(c.window.document.querySelector('#privateEventSuccess').hidden,false);
const quote=c.window.document.querySelector('[data-status-link]').getAttribute('href');
assert.match(quote,/^\/private-quote\.html\?token=/);
let rows=db.prepare('SELECT * FROM private_event_inquiries ORDER BY rowid').all();
assert.equal(rows[0].venue_address,'Kings Heath, Birmingham');
assert.equal(rows[0].venue_postcode,'');
assert.equal(rows[0].guest_count,25);
assert.equal(rows[0].customer_phone,'');
assert.equal(rows[0].sound_system_provided,0);
assert.equal(db.prepare("SELECT count(*) n FROM private_event_timeline WHERE action='ADMIN_INQUIRY_EMAIL'").get().n,1);
assert(received[0].text.includes('Location: Kings Heath, Birmingham'));
result=await request('/api/private-events/quote?'+quote.split('?')[1]);
assert.equal(result.status,200,'local request should succeed');

const postcodeOnly=client();
populate(postcodeOnly);
postcodeOnly.set('venue_postcode','b14 7aa');
postcodeOnly.set('event_type','Other');
postcodeOnly.field('event_type').dispatchEvent(new postcodeOnly.window.Event('change',{bubbles:true}));
assert(!postcodeOnly.field('event_type_other').disabled);
postcodeOnly.set('event_type_other','Fundraiser');
postcodeOnly.set('additional_notes','Country birthday theme');
postcodeOnly.field('sound_system_provided').checked=true;
result=await postcodeOnly.submit();
assert.equal(result.status,201,'local request should succeed');
rows=db.prepare('SELECT * FROM private_event_inquiries ORDER BY rowid').all();
assert.equal(rows[1].venue_postcode,'B14 7AA');
assert.equal(rows[1].event_type_other,'Fundraiser');
assert.equal(rows[1].additional_notes,'Country birthday theme');
assert.equal(rows[1].sound_system_provided,1);
assert(received[1].text.includes('Location: B14 7AA'));

const post=data=>request('/api/private-events/inquiries',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
for(const data of [{...common},{...common,venue_address:'Birmingham',guest_count:0},{...common,venue_postcode:'B14',guest_count:3.5}]){
  assert.equal((await post(data)).status,400);
}
assert.equal(db.prepare('SELECT count(*) n FROM private_event_inquiries').get().n,2);
console.log('PASS: short and detailed forms, location validation, guest count, saved enquiries, notifications and secure quote link');
