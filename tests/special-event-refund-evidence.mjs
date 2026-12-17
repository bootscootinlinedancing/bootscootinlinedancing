import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { specialEventRefundEvidence as verify, recordVerifiedSpecialEventFullRefund as record } from '../special-events.js';

const booking = { provider_transaction_id: 'synthetic', amount_pence: 5000 };
const refund = { id: 1, event_type: 'REFUND', status: 'REFUNDED', amount: 50 };
const payment = { id: 'synthetic', amount: 50, currency: 'GBP', transaction_code: 'SYNTHETIC' };
const read = (events, extra = {}) => verify(booking, { ...payment, transaction_events: events, ...extra });
assert.deepEqual(read([refund], { events: [refund] }), {
  refund_amount_verified: true, confirmed_refund_pence: 5000, full_refund: true, transaction_code: 'SYNTHETIC'
});
assert.equal(read([refund], { id: 'other' }).reason, 'TRANSACTION_ID_MISMATCH');
assert.equal(read([refund], { currency: 'EUR' }).reason, 'AMOUNT_OR_CURRENCY_MISMATCH');
assert.equal(read([{ ...refund, amount: 20 }]).full_refund, false);
assert.equal(read([{ ...refund, amount: 20 }, { ...refund, id: 2, amount: 30 }]).full_refund, true);
assert.equal(read([{ ...refund, status: 'PENDING' }]).reason, 'REFUND_NOT_FINAL');
assert.equal(read([refund, refund]).reason, 'AMBIGUOUS_REFUND_HISTORY');
assert.equal(read([{ ...refund, amount: 60 }]).reason, 'INVALID_REFUND_TOTAL');
assert.equal(read([], { simple_status: 'REFUNDED' }).refund_amount_verified, false);
assert.equal(read([], { events: [{ id: 2, type: 'REFUND', amount: 50, status: 'SUCCESSFUL' }] }).full_refund, true);
console.log('Special event refund evidence: 10 checks passed.');

const sql = new DatabaseSync(':memory:');
sql.exec(`
CREATE TABLE special_event_bookings(id PRIMARY KEY,event_id,status,amount_pence,payment_provider,provider_transaction_id,cancelled_at,cancelled_by,cancellation_reason,updated_at);
CREATE TABLE special_event_activity(id PRIMARY KEY,event_id,action,target_type,target_id,actor,reason,metadata_json,idempotency_key UNIQUE);
CREATE TABLE special_event_attendees(booking_id,status,qr_token);
CREATE TABLE special_event_competition_entries(booking_id,status);
INSERT INTO special_event_bookings VALUES('b','e','PAID',5000,'SUMUP','synthetic',NULL,NULL,NULL,NULL);
INSERT INTO special_event_attendees VALUES('b','ACTIVE','keep-historical-qr'),('other','ACTIVE','other-qr');
INSERT INTO special_event_competition_entries VALUES('b','ACTIVE');
`);
const db = {
  prepare(query) {
    return { bind(...args) { return {
      run: () => ({meta:sql.prepare(query).run(...args)}),
      first: () => sql.prepare(query).get(...args)
    }; } };
  },
  async batch(statements) {
    sql.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.run());
      sql.exec('COMMIT');
      return results;
    } catch(error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  }
};
const source = { ...booking, id:'b', payment_provider:'SUMUP' };
assert.equal((await record(db, source, read([{...refund,amount:20}]), 'hq')).ok, false);
assert.equal((await record(db, {...source,provider_transaction_id:'stale'}, read([refund]), 'hq')).ok, false);
assert.equal(sql.prepare('SELECT status FROM special_event_bookings').get().status, 'PAID');
sql.exec("CREATE TRIGGER fail_cancel BEFORE UPDATE ON special_event_attendees BEGIN SELECT RAISE(ABORT,'test rollback'); END");
await assert.rejects(record(db, source, read([refund]), 'hq'), /test rollback/);
assert.equal(sql.prepare('SELECT count(*) count FROM special_event_activity').get().count, 0);
assert.equal(sql.prepare('SELECT status FROM special_event_bookings').get().status, 'PAID');
sql.exec('DROP TRIGGER fail_cancel');
const outcomes = await Promise.all([record(db,source,read([refund]),'hq'),record(db,source,read([refund]),'hq')]);
assert.equal(outcomes.filter(result => result.ok && !result.already_recorded).length, 1);
assert.equal(outcomes.filter(result => result.ok && result.already_recorded).length, 1);
const saved = sql.prepare('SELECT * FROM special_event_bookings').get();
assert.equal(saved.status,'REFUNDED');
assert.equal(saved.amount_pence,5000);
assert.equal(saved.provider_transaction_id,'synthetic');
assert.deepEqual(sql.prepare('SELECT status FROM special_event_attendees ORDER BY booking_id').all().map(row=>row.status),['CANCELLED','ACTIVE']);
assert.equal(sql.prepare('SELECT qr_token FROM special_event_attendees WHERE booking_id=?').get('b').qr_token,'keep-historical-qr');
assert.equal(sql.prepare('SELECT status FROM special_event_competition_entries').get().status,'WITHDRAWN');
assert.equal(sql.prepare('SELECT count(*) count FROM special_event_activity').get().count,1);
console.log('External refund recorder: guarded writes, rollback, idempotency, and admission cancellation passed.');

import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const ui=readFileSync(new URL('../ranch.js',import.meta.url),'utf8');
const orders=['PAID','REFUNDED','CANCELLED','FAILED','PENDING'].map((status,i)=>({id:String(i),status}));
const rows=orders.map(order=>({dataset:{specialBooking:order.id},style:{},textContent:'Fixture '+order.id}));
const control=group=>({dataset:{orderGroup:group},classList:{toggle(){}},setAttribute(){},addEventListener(event,fn){this[event]=fn;}});
const buttons=['active','archive','other'].map(control);
const search=Object.assign(control(),{value:''}),message={};
const root={querySelectorAll:()=>buttons,querySelector:key=>key==='input'?search:message};
const scope={orders,state:{},$:()=>root,$$:()=>rows};
runInNewContext(ui.slice(ui.indexOf('  function specialOrderGroup('),ui.indexOf('  async function loadSpecialEvents('))+'\nmountSpecialOrders(orders);',scope);
const visible=()=>rows.filter(row=>!row.hidden).map(row=>row.dataset.specialBooking);
assert.deepEqual(visible(),['0']);
buttons[1].click();
assert.deepEqual(visible(),['1','2']);
search.value='fixture 1';
search.input();
assert.deepEqual(visible(),['1']);
search.value='';
buttons[2].click();
assert.deepEqual(visible(),['3','4']);
for(const order of orders)assert.equal(scope.activeSpecialAttendee({status:'ACTIVE',booking_status:order.status}),order.status==='PAID');
assert.equal(scope.activeSpecialAttendee({status:'CANCELLED',booking_status:'PAID'}),false);
console.log('PASS special event order filters, search and active register eligibility');
