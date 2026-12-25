/**
 * Applying an assistant's proposed edits to a quotation.
 *
 * Two rules under test. A whitelist the model cannot talk its way past - no
 * proposal may touch the reference, the owner or the status however it is
 * phrased. And totals that always follow the lines: an edited price with a
 * stale payable amount is a document that disagrees with itself, which is
 * worse than refusing the edit.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyChanges, validate, recompute, describe } = require('./changes');

const quotation = () => ({
  ReferenceNumber: 'LAP/OFF/26-27/15',
  EnquiryNo: 'ENQ-100',
  Eid: 'LOY-1',
  Status: 'quotsreq',
  Gst: '18',
  Freight: '500',
  Delivery: '7 days',
  PayableAmount: '0',
  products: [
    { UnitDescription: 'DOP-107CV', Description: '7 inch HMI', Quantity: '2', UnitPrice: '13000', Total: '26000.00', HSNCode: '8537', UOM: 'Nos' },
    { UnitDescription: 'FX5U-64MR/ES', Description: 'PLC 64 I/O', Quantity: '1', UnitPrice: '35000', Total: '35000.00', HSNCode: '8537', UOM: 'Nos' },
  ],
});

test('totals follow the same arithmetic as the quotation screen', () => {
  // subtotal 61000, + freight 500 = 61500, + 18% GST = 72570
  const { subtotal, payable } = recompute(quotation());
  assert.equal(subtotal, 61000);
  assert.equal(Math.round(payable), 72570);
});

test('a percentage change is computed here, never taken from the model', () => {
  const p = applyChanges(quotation(), [{ op: 'scale_line_price', line: 1, percent: -10 }]);
  assert.equal(p.applied.length, 1);
  assert.equal(p.next.products[0].UnitPrice, '11700.00');
  // And the line total and payable amount move with it.
  assert.equal(p.next.products[0].Total, '23400.00');
  assert.equal(p.totals.subtotalAfter, 58400);
  assert.ok(p.totals.payableAfter < p.totals.payableBefore);
});

test('an exact new price is set as given', () => {
  const p = applyChanges(quotation(), [{ op: 'set_line_field', line: 2, field: 'UnitPrice', value: '31000' }]);
  assert.equal(p.next.products[1].UnitPrice, '31000');
  assert.equal(p.next.products[1].Total, '31000.00');
});

test('the payable amount is recomputed even when only a term changed', () => {
  const p = applyChanges(quotation(), [{ op: 'set_term', field: 'Gst', value: '0' }]);
  assert.equal(p.totals.payableAfter, 61500);
});

test('a term the assistant may change is changed', () => {
  const p = applyChanges(quotation(), [{ op: 'set_term', field: 'Delivery', value: '2 weeks from PO' }]);
  assert.equal(p.next.Delivery, '2 weeks from PO');
  assert.equal(p.applied[0].from, '7 days');
});

test('identity and status fields cannot be touched, however the change is phrased', () => {
  const p = applyChanges(quotation(), [
    { op: 'set_term', field: 'ReferenceNumber', value: 'LAP/OFF/99-99/99' },
    { op: 'set_term', field: 'Eid', value: 'LOY-999' },
    { op: 'set_term', field: 'Status', value: 'approved' },
    { op: 'set_term', field: 'EnquiryNo', value: 'ENQ-999' },
  ]);
  assert.equal(p.applied.length, 0);
  assert.equal(p.rejected.length, 4);
  assert.equal(p.next.ReferenceNumber, 'LAP/OFF/26-27/15');
  assert.equal(p.next.Eid, 'LOY-1');
  assert.equal(p.next.Status, 'quotsreq');
});

test('a rejected change is reported, not silently dropped', () => {
  const p = applyChanges(quotation(), [{ op: 'set_term', field: 'Status', value: 'approved' }]);
  assert.match(p.rejected[0].reason, /not a field the assistant may change/);
});

test('the original document is never mutated', () => {
  const original = quotation();
  applyChanges(original, [{ op: 'scale_line_price', line: 1, percent: -50 }, { op: 'remove_line', line: 2 }]);
  assert.equal(original.products[0].UnitPrice, '13000');
  assert.equal(original.products.length, 2);
});

test('a line number nobody has is refused with the count', () => {
  const p = applyChanges(quotation(), [{ op: 'set_line_field', line: 9, field: 'Quantity', value: '3' }]);
  assert.match(p.rejected[0].reason, /no line 9 - this quotation has 2/);
});

test('an absurd discount is refused rather than applied', () => {
  const p = applyChanges(quotation(), [{ op: 'scale_line_price', line: 1, percent: -150 }]);
  assert.equal(p.applied.length, 0);
  assert.match(p.rejected[0].reason, /more than 100%/);
});

test('a negative price or quantity is refused', () => {
  const p = applyChanges(quotation(), [
    { op: 'set_line_field', line: 1, field: 'UnitPrice', value: '-500' },
    { op: 'set_line_field', line: 1, field: 'Quantity', value: '-2' },
  ]);
  assert.equal(p.applied.length, 0);
  assert.equal(p.rejected.length, 2);
});

test('a quantity of zero is refused in favour of removing the line', () => {
  const p = applyChanges(quotation(), [{ op: 'set_line_field', line: 1, field: 'Quantity', value: '0' }]);
  assert.match(p.rejected[0].reason, /remove the line instead/);
});

test('GST above 100% is refused', () => {
  assert.match(String(validate({ op: 'set_term', field: 'Gst', value: '180' }, quotation())), /more than 100/);
  assert.equal(validate({ op: 'set_term', field: 'Gst', value: '18' }, quotation()), null);
});

test('removing a line keeps the other line numbers meaning what the person saw', () => {
  // Line 1 is scaled and line 1 is removed: the scale must hit the line the
  // employee was looking at, not whatever slid into position 1 afterwards.
  const p = applyChanges(quotation(), [
    { op: 'remove_line', line: 1 },
    { op: 'set_line_field', line: 2, field: 'Quantity', value: '4' },
  ]);
  assert.equal(p.next.products.length, 1);
  assert.equal(p.next.products[0].UnitDescription, 'FX5U-64MR/ES');
  assert.equal(p.next.products[0].Quantity, '4');
});

test('several changes apply together, and one bad one does not stop the rest', () => {
  const p = applyChanges(quotation(), [
    { op: 'scale_line_price', line: 1, percent: -10 },
    { op: 'set_term', field: 'Delivery', value: '2 weeks' },
    { op: 'set_term', field: 'Status', value: 'approved' },
  ]);
  assert.equal(p.applied.length, 2);
  assert.equal(p.rejected.length, 1);
  assert.equal(p.next.Delivery, '2 weeks');
});

test('an unknown operation is refused', () => {
  const p = applyChanges(quotation(), [{ op: 'delete_quotation'  }]);
  assert.match(p.rejected[0].reason, /Unknown operation/);
});

test('a missing value is refused rather than blanking the field', () => {
  const p = applyChanges(quotation(), [{ op: 'set_term', field: 'Delivery', value: '' }]);
  assert.equal(p.applied.length, 0);
  assert.equal(p.next.Delivery, '7 days');
});

test('a line with no price cannot be scaled', () => {
  const q = { ...quotation(), products: [{ UnitDescription: 'labour', Quantity: '1', UnitPrice: '' }] };
  const p = applyChanges(q, [{ op: 'scale_line_price', line: 1, percent: -10 }]);
  assert.match(p.rejected[0].reason, /no unit price to adjust/);
});

test('an empty quotation is refused rather than throwing', () => {
  const p = applyChanges({ ReferenceNumber: 'X', products: [] }, [{ op: 'remove_line', line: 1 }]);
  assert.equal(p.applied.length, 0);
  assert.match(p.rejected[0].reason, /no lines to change/);
});

test('an empty change set changes nothing but still settles the totals', () => {
  const p = applyChanges(quotation(), []);
  assert.equal(p.applied.length, 0);
  assert.equal(p.next.PayableAmount, '72570.00');
});

test('the summary reads as before and after, money included', () => {
  const p = applyChanges(quotation(), [{ op: 'scale_line_price', line: 1, percent: -10 }]);
  const lines = describe(p);
  assert.ok(lines.some((l) => /unit price/i.test(l) && /→/.test(l)));
  assert.ok(lines.some((l) => /Payable amount/i.test(l)));
});

test('a change that changes nothing is not reported as a change', () => {
  // "Set the GST to 18" when it is already 18 must not read as an edit - an
  // employee approving a diff has to be able to trust every line in it.
  const p = applyChanges(quotation(), [{ op: 'set_term', field: 'Gst', value: '18' }]);
  assert.equal(p.applied.length, 0);
  assert.match(p.rejected[0].reason, /already 18 - nothing to change/);
});

test('a no-op on a line is reported the same way', () => {
  const p = applyChanges(quotation(), [{ op: 'set_line_field', line: 1, field: 'Quantity', value: '2' }]);
  assert.equal(p.applied.length, 0);
  assert.match(p.rejected[0].reason, /already 2 - nothing to change/);
});
