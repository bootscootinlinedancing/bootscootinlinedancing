import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {DatabaseSync} from 'node:sqlite';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const ranch=read('ranch.js');
const worker=read('_worker.js');
const privateApi=worker.slice(worker.indexOf('async function adminPrivateEvents('));
const sql=privateApi.match(/prepare\(`(SELECT i\.\*.*?ORDER BY i\.created_at DESC)`\)/s)[1];
const db=new DatabaseSync(':memory:');
db.exec(read('tests/fixtures/schema-only-20261112.sql'));
db.exec(`
INSERT INTO private_event_inquiries (id, reference, secure_token, customer_name, customer_email, event_type, preferred_date, venue_address, venue_postcode, guest_count, status)
VALUES ('i', 'PE-TEST', 'synthetic', 'Test Customer', 'dancer@example.test', 'Birthday', '2026-12-26', 'Birmingham', 'B9', 50, 'CONFIRMED_DEPOSIT');
INSERT INTO private_event_quotes (id, inquiry_id, version, agreed_date, agreed_venue, base_fee_pence, total_pence, deposit_pence, balance_due_pence, balance_due_date, status)
VALUES ('q', 'i', 1, '2026-12-27', 'The Test Venue', 20000, 20000, 5000, 15000, '2026-12-20', 'QUOTE_ACCEPTED');
INSERT INTO private_event_payments (id, inquiry_id, quote_id, payment_kind, amount_pence, status)
VALUES ('p', 'i', 'q', 'DEPOSIT', 5000, 'PAID');
`);
const booking=db.prepare(sql).get();
const start=ranch.indexOf('  function privateInvoiceDate(');
const end=ranch.indexOf('  function openPrivateEvent(',start);
const money=p=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(p/100);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const {privateBalanceInvoice,privateBalanceInvoicePanel}=runInNewContext(ranch.slice(start,end)+'\n({privateBalanceInvoice,privateBalanceInvoicePanel});',{money,esc});

const invoice=privateBalanceInvoice(booking);
assert.equal(invoice.remaining,15000);
assert.equal(invoice.due,'20 December 2026');
assert.equal(invoice.description,'Remaining balance for private line dancing, 27 December 2026, The Test Venue');
assert.match(invoice.text,/Amount to invoice: £150\.00/);
assert.match(invoice.text,/£200\.00 agreed total; £50\.00 deposit already paid\./);
assert.doesNotMatch(invoice.text,/synthetic|token/);
assert.match(privateBalanceInvoicePanel({...booking,customer_name:'<b>Tester</b>'}),/&lt;b&gt;Tester&lt;\/b&gt;/);
assert.match(privateBalanceInvoicePanel(booking),/Copy invoice details/);
assert.equal(privateBalanceInvoice({...booking,status:'CONFIRMED_PAID',paid_pence:20000}),null);
assert.equal(privateBalanceInvoice({...booking,status:'QUOTE_SENT',paid_pence:0}),null);
for(const change of [{latest_payment_status:'PENDING'},{paid_pence:4900},{balance_due_pence:14000},{quote_status:'QUOTE_SENT'}]){
  assert.match(privateBalanceInvoice({...booking,...change}).warning,/Check the payment record/);
  assert.doesNotMatch(privateBalanceInvoicePanel({...booking,...change}),/Copy invoice details/);
}
assert.match(privateBalanceInvoice({...booking,balance_due_date:'2026-02-30'}).text,/Due date: Check agreed due date/);

const handlers={};
let clipboard=null,focused=false,selected=false;
const field={value:invoice.text,focus(){focused=true},select(){selected=true}};
const feedback={textContent:''};
const button={closest:()=>({querySelector:key=>key==='[data-private-balance-text]'?field:feedback})};
const clickCode=ranch.slice(ranch.indexOf("  $('#privateEventDetail')?.addEventListener('click'"),ranch.indexOf("  $('#privateEventDetail')?.addEventListener('input'"));
runInNewContext(clickCode,{$:()=>({addEventListener:(event,fn)=>handlers[event]=fn}),navigator:{clipboard:{writeText:async value=>{clipboard=value}}}});
await handlers.click({target:{closest:()=>button}});
assert.equal(clipboard,invoice.text);
assert.equal(feedback.textContent,'Invoice details copied.');
runInNewContext(clickCode,{$:()=>({addEventListener:(event,fn)=>handlers[event]=fn}),navigator:{}});
await handlers.click({target:{closest:()=>button}});
assert(focused&&selected);
console.log('PASS: accepted-quote due date and amount, no duplicate request while pending, secure token stays out of the clipboard, and clipboard fallback.');
