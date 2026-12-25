/**
 * Which column a card belongs in.
 *
 * The rule under test is that evidence beats the status flag, because the flag
 * is unreliable in this database - nothing writes 'Enquiry-3stage' at all, and
 * most enquiries sit at 'Enquiry-2stage' regardless of what has happened. A
 * board that trusted it would show paid deals as unassigned.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { derivedColumn, columnFor, isPaid, nextAction, COLUMNS } = require('./board');

const quoted = { quotations: [{ ReferenceNumber: 'LAP/OFF/26-27/01' }] };
const withPo = { ...quoted, purchaseOrders: [{ poNumber: 'LAP/PO/26-27/002' }] };

test('an enquiry nobody owns is new', () => {
  assert.equal(derivedColumn({ EnquiryNo: 'ENQ-1' }, {}), 'new');
});

test('assignment is the first stage, before any quotation', () => {
  // The whole point: giving a lead an owner has to be visible as progress.
  assert.equal(derivedColumn({ EnquiryNo: 'ENQ-1', Eid: 'LOY-1' }, {}), 'assigned');
});

test('an assigned lead does not jump to quoted', () => {
  const e = { EnquiryNo: 'ENQ-1', Eid: 'LOY-1', Status: 'Enquiry-2stage' };
  assert.equal(derivedColumn(e, {}), 'assigned');
  assert.equal(derivedColumn(e, { quotations: [{ ReferenceNumber: 'Q1' }] }), 'quoted');
});

test('a quotation moves it to quoted', () => {
  assert.equal(derivedColumn({ EnquiryNo: 'ENQ-1' }, quoted), 'quoted');
});

test('a purchase order moves it past quoted', () => {
  assert.equal(derivedColumn({ EnquiryNo: 'ENQ-1' }, withPo), 'po');
});

test('a conversion record moves it to converted', () => {
  assert.equal(derivedColumn({ EnquiryNo: 'ENQ-1' }, { ...withPo, converted: true }), 'converted');
});

test('a settled invoice is paid, whatever Status says', () => {
  const e = { EnquiryNo: 'ENQ-1', Status: 'Enquiry-2stage' };   // the stale flag
  const ev = { ...withPo, invoices: [{ totalPayable: 1000, amountPaid: 1000 }] };
  assert.equal(derivedColumn(e, ev), 'paid');
});

test('a part-paid invoice is not paid', () => {
  assert.equal(isPaid({ invoices: [{ totalPayable: 1000, amountPaid: 999 }] }), false);
  assert.equal(isPaid({ invoices: [{ totalPayable: 1000, amountPaid: 1000 }] }), true);
});

test('one unpaid invoice among several keeps it out of paid', () => {
  const ev = {
    invoices: [
      { totalPayable: 1000, amountPaid: 1000 },
      { totalPayable: 500, amountPaid: 0 },
    ],
  };
  assert.equal(isPaid(ev), false);
});

test('no invoices at all is not the same as paid', () => {
  assert.equal(isPaid({ invoices: [] }), false);
  assert.equal(isPaid({}), false);
});

test('money is read from strings as well as numbers', () => {
  assert.equal(isPaid({ invoices: [{ totalPayable: '1,000.00', amountPaid: '1000' }] }), true);
});

test('dragging a card forward is respected', () => {
  // Nothing raised yet, but the employee knows a quotation went out by phone.
  const out = columnFor({ EnquiryNo: 'ENQ-1', boardColumn: 'quoted' }, {});
  assert.equal(out.column, 'quoted');
  assert.equal(out.derived, 'new');
  assert.match(out.reason, /by hand/i);
});

test('dragging a card backwards cannot hide a fact', () => {
  // Someone drags a paid deal back to New Lead; the money does not un-arrive.
  const out = columnFor(
    { EnquiryNo: 'ENQ-1', boardColumn: 'new' },
    { invoices: [{ totalPayable: 1000, amountPaid: 1000 }] },
  );
  assert.equal(out.column, 'paid');
  assert.equal(out.manual, 'new');
  assert.match(out.reason, /further on than where it was dragged/i);
});

test('a manual move matching the evidence reads as the evidence', () => {
  const out = columnFor({ EnquiryNo: 'ENQ-1', boardColumn: 'quoted' }, quoted);
  assert.equal(out.column, 'quoted');
  assert.doesNotMatch(out.reason, /by hand/i);
});

test('an unrecognised manual column is ignored rather than trusted', () => {
  const out = columnFor({ EnquiryNo: 'ENQ-1', boardColumn: 'nonsense'  }, quoted);
  assert.equal(out.column, 'quoted');
  assert.equal(out.manual, null);
});

test('every column has a next action, and the last one says done', () => {
  COLUMNS.forEach((c) => assert.ok(nextAction(c).length > 0));
  assert.match(nextAction('paid'), /done/i);
});
