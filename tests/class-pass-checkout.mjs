import app from '../_worker.js';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('fixtures/schema-only-20261112.sql',import.meta.url),'utf8'));
db.exec(`insert into customers(id,name,email) values('c','Test User','test@example.test');
insert into member_accounts(id,customer_id,email,password_hash,password_salt) values('m','c','test@example.test','fixture','fixture');
insert into member_sessions(id,member_id,token_hash,expires_at) values('s','m','${createHash('sha256').update('mock').digest('hex')}','2099-01-01');`);
let n=0;
const prepare=(sql,args=[])=>({bind(...args){return prepare(sql,args)},async first(){n++;return db.prepare(sql).get(...args)},async all(){n++;return {results:db.prepare(sql).all(...args)}},async run(){n++;return {meta:db.prepare(sql).run(...args)}}});
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
const page=readFileSync(new URL('../member-hub.html',import.meta.url),'utf8');
const landing=readFileSync(new URL('../class-pass.html',import.meta.url),'utf8');
assert(landing.includes('member-hub.html#passes') && !landing.includes('member-hub.html#class-passes'));
const source=page.slice(page.indexOf('    function show(view'),page.indexOf('    buttons.forEach(button => button.addEventListener'));
for(const view of ['passes','class-passes','buyClassPassHeading','dashboard']){
 let selected;
 const panels=['dashboard','passes'].map(name=>({dataset:{memberPanel:name},classList:{toggle(_,on){if(on)selected=name}}}));
 runInNewContext(source+'\nshow(view,false)',{panels,view,buttons:[],window:{scrollTo(){}}});
 assert.equal(selected,view==='dashboard'?'dashboard':'passes');
}
db.exec(`INSERT INTO class_pass_products(id,code,name,price_pence,original_credits,validity_days,active,display_order) VALUES
('class-pass-4','CLASS_PASS_4','4-Class Pass',2200,4,42,1,10),
('class-pass-6','CLASS_PASS_6','6-Class Pass',3200,6,56,1,20)`);
const env={BOOKINGS_DB:{prepare,async batch(statements){db.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());db.exec('COMMIT');return results;}catch(error){db.exec('ROLLBACK');throw error;}}},SUMUP_API_KEY:'mock',SUMUP_MERCHANT_CODE:'mock'};
const origin='https://fixture.example.test';
const calls=[];
const checkouts=new Map();
global.fetch=async (url,opts)=>{
 if(opts.method==='GET'){const id=url.split('/').at(-1);return Response.json(checkouts.get(id)||{}, {status:checkouts.has(id)?200:404});}
 calls.push(JSON.parse(opts.body));
 const checkout={id:crypto.randomUUID(),...calls.at(-1),status:'PENDING',hosted_checkout_url:'https://example.test/payment',transactions:[]};
 checkouts.set(checkout.id,checkout);return Response.json(checkout);
};
async function request(product_id,cookie='bs_member_session=mock',from=origin){
 n=0;
 const response=await app.fetch(new Request(origin+'/api/member/'+(product_id?'class-pass-checkout':'class-passes'),{
  method:product_id?'POST':'GET',headers:{origin:from,cookie,'content-type':'application/json'},
  body:product_id?JSON.stringify({product_id,price_pence:1}):undefined
 }),env,{});
 assert(n<60,'Unexpected database setup during checkout: '+n);
 return response;
}
assert.equal((await request('class-pass-4','')).status,401);
assert.equal((await request('class-pass-4',undefined,'https://other.example.test')).status,403);
assert.equal((await request('missing')).status,400);
assert.equal(calls.length,0);
const list=await (await request()).json();
assert.equal(list.products.length,2);
for(const product of list.products){
 const r=await request(product.id);
 assert.equal(r.status,201);
 assert(n<12,'Unexpected database setup during new checkout: '+n);
 assert.equal((await r.json()).checkout_url,'https://example.test/payment');
 assert.equal(calls.at(-1).currency,'GBP');
 assert.equal(calls.at(-1).amount,product.price_pence/100);
 console.log('PASS',product.name,n,'database operations, mocked SumUp');
}
assert.equal(db.prepare("SELECT COUNT(*) n FROM member_passes WHERE status='PENDING'").get().n,2);
assert.equal(db.prepare('SELECT COUNT(*) n FROM class_pass_credit_ledger').get().n,0);
const before=calls.length;
const resumed=await (await request('class-pass-4')).json();
assert.equal(resumed.checkout_url,'https://example.test/payment');
assert.equal(calls.length,before);
const pending=db.prepare("SELECT provider_checkout_id FROM member_passes WHERE product_id='class-pass-4'").get();
checkouts.get(pending.provider_checkout_id).status='EXPIRED';
assert.equal((await (await request('class-pass-4')).json()).status,'RESTART_REQUIRED');
assert.equal(calls.length,before);
const retries=await Promise.all([request('class-pass-4'),request('class-pass-4')]);
assert.equal(retries.filter(r=>r.status===201).length,1);
assert.equal(calls.length,before+1);
const newPending=db.prepare("SELECT provider_checkout_id FROM member_passes WHERE product_id='class-pass-4' AND status='PENDING'").get();
const paid=checkouts.get(newPending.provider_checkout_id);
paid.status='PAID';paid.transactions=[{id:'synthetic-paid',status:'SUCCESSFUL',currency:'GBP',amount:22}];
assert.equal((await (await request('class-pass-4')).json()).status,'ACTIVE');
assert.equal(db.prepare("SELECT SUM(amount) n FROM class_pass_credit_ledger").get().n,4);
assert.equal(calls.length,before+1);
console.log('PASS pending resume, explicit restart, concurrent checkout prevention');
