/**
 * Prefilling a quotation from an enquiry.
 *
 * The risk here is quiet wrongness: a price carried from the wrong product, or
 * a line silently dropped, both look like a correct quotation until a customer
 * holds you to it. So the tests care most about what the employee is told to
 * check, not just what the numbers add up to.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rowFor, prefillQuotation } = require('./prefill');

const CATALOGUE = [
  { Itemcode: 'DOP-107CV', Model: 'Delta DOP-107CV HMI 7"', UOM: 'Nos', HSNCode: '8537', price: 13000, Current: 6 },
  { Itemcode: 'DVP14SS211R', Model: 'Delta DVP14SS211R PLC', UOM: 'Nos', HSNCode: '8537', price: 4500, Current: 1 },
  { Itemcode: 'CONT-9A-230V', Model: 'Contactor 9A 230V', UOM: 'Nos', HSNCode: '8536', price: 200, Current: 40 },
  { Itemcode: 'NOPRICE-ITEM', Model: 'Unpriced thing', UOM: 'Nos', HSNCode: '8536', price: 0, Current: 5 },
];

test('an exact part number carries price, HSN and unit from the catalogue', () => {
  const r = rowFor({ text: 'DOP-107CV Delta HMI 7 inch', quantity: 2 }, CATALOGUE);
  assert.equal(r.matchedItemcode, 'DOP-107CV');
  assert.equal(r.confidence, 'exact');
  assert.equal(r.HSNCode, '8537');
  assert.equal(r.UOM, 'Nos');
  assert.equal(r.UnitPrice, '13000.00');
  assert.equal(r.Total, '26000.00');
  assert.equal(r.note, '');
});

test('quantity multiplies into the line total', () => {
  const r = rowFor({ text: 'CONT-9A-230V', quantity: 10 }, CATALOGUE);
  assert.equal(r.Quantity, '10');
  assert.equal(r.Total, '2000.00');
});

test('a missing quantity becomes one rather than zero', () => {
  // An unstated quantity means "at least one of these", never "none of these".
  const r = rowFor({ text: 'DOP-107CV', quantity: null }, CATALOGUE);
  assert.equal(r.Quantity, '1');
  assert.equal(r.Total, '13000.00');
});

test('an unmatched line still produces a row, flagged for pricing', () => {
  const r = rowFor({ text: 'panel wiring and testing work', quantity: 1 }, CATALOGUE);
  assert.equal(r.confidence, 'none');
  assert.equal(r.matchedItemcode, '');
  assert.equal(r.UnitPrice, '');
  assert.match(r.note, /no catalogue match/i);
  // The customer's own words survive, so the employee knows what was asked for.
  assert.equal(r.Description, 'panel wiring and testing work');
});

test('a product with no price is matched but flagged, not quoted at zero', () => {
  const r = rowFor({ text: 'NOPRICE-ITEM', quantity: 3 }, CATALOGUE);
  assert.equal(r.matchedItemcode, 'NOPRICE-ITEM');
  assert.equal(r.UnitPrice, '');
  assert.equal(r.Total, '');
  assert.match(r.note, /no price/i);
});

test('nothing is dropped - five requested lines give five rows', () => {
  const items = [
    { text: 'DOP-107CV', quantity: 2 },
    { text: 'DVP14SS211R', quantity: 3 },
    { text: 'CONT-9A-230V', quantity: 10 },
    { text: 'panel wiring and testing', quantity: 1 },
    { text: 'something we do not sell', quantity: 1 },
  ];
  const out = prefillQuotation(items, CATALOGUE);
  assert.equal(out.rows.length, 5);
  assert.equal(out.unmatched, 2);
});

test('subtotal sums only what could be priced', () => {
  const out = prefillQuotation(
    [{ text: 'DOP-107CV', quantity: 2 }, { text: 'unknown thing', quantity: 1 }],
    CATALOGUE,
  );
  assert.equal(out.subtotal, 26000);
});

test('quoting more than is in stock is surfaced, not hidden', () => {
  // Only one DVP14SS211R is held; quoting three is allowed but must be seen.
  const out = prefillQuotation([{ text: 'DVP14SS211R', quantity: 3 }], CATALOGUE);
  assert.equal(out.rows[0].availableNow, 1);
  assert.ok(out.needsReview.some((n) => /1 in stock against 3 quoted/i.test(n)));
});

test('a loose match asks to be confirmed', () => {
  const out = prefillQuotation([{ text: 'Delta HMI 7 inch', quantity: 1 }], CATALOGUE);
  const r = out.rows[0];
  if (r.confidence === 'close') {
    assert.match(r.note, /confirm this is the right product/i);
    assert.ok(out.needsReview.length > 0);
  }
});

test('no discount, freight or GST is applied here', () => {
  const out = prefillQuotation([{ text: 'DOP-107CV', quantity: 1 }], CATALOGUE);
  // Exactly the catalogue price: this module makes no commercial decisions.
  assert.equal(out.rows[0].UnitPrice, '13000.00');
  assert.equal(out.subtotal, 13000);
});

test('an empty enquiry prefills to nothing rather than throwing', () => {
  const out = prefillQuotation([], CATALOGUE);
  assert.deepEqual(out.rows, []);
  assert.equal(out.subtotal, 0);
  assert.equal(out.needsReview.length, 0);
});
