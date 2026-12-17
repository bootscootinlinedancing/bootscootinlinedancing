import assert from 'node:assert/strict';
import { specialEventRefundEvidence as verify } from '../special-events.js';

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
