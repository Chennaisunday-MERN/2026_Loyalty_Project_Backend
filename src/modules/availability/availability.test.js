/**
 * Availability engine tests. Run with: npm test
 *
 * A wrong product match becomes a wrong price on a customer document, so the
 * matcher is tested against the kind of text real enquiries actually contain.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchProduct, availableQty } = require('./match');
const { analyseEnquiry, analyseLine, findOpenOrders } = require('./availability');

const CATALOGUE = [
  { Itemcode: 'DOP-107CV', Model: 'Delta DOP-107CV HMI 7"', Brand: 'Delta', UOM: 'Nos', HSNCode: '8537', price: 12500, Inward: 6, Outward: 2 },
  { Itemcode: 'DVP14SS211R', Model: 'Delta DVP-SS2 PLC, 14 point, relay output', Brand: 'Delta', UOM: 'Nos', HSNCode: '8537', price: 4500, Inward: 1, Outward: 0 },
  { Itemcode: 'DELTA-SERVO-750W', Model: 'Delta AC servo motor 750W', Brand: 'Delta', UOM: 'Set', HSNCode: '8501', price: 18500, Inward: 2, Outward: 2 },
  { Itemcode: 'ATV320D15N4C', Model: 'Schneider Altivar ATV320 VFD 15kW 400V', Brand: 'Schneider', UOM: 'Nos', HSNCode: '8504', price: 113000, Inward: 0, Outward: 0 },
  { Itemcode: 'CONT-9A-230V', Model: 'Contactor 9A 230V', Brand: '', UOM: 'Nos', HSNCode: '8536', price: 200, Inward: 40, Outward: 5 },
];

const PURCHASE_ORDERS = [
  {
    poNumber: 'LAP/PO/26-27/004', SupplierName: 'Delta Distributor', deliveryTerms: '30 days PDC',
    createdAt: '2026-12-01T00:00:00Z',
    rows: [{ unitDescription: 'Delta AC servo motor 750W', quantity: 4, unitPrice: 17000 }],
  },
];

/* ---------------- matching ---------------- */

test('matches an exact part number', () => {
  const m = matchProduct('DOP-107CV', CATALOGUE);
  assert.equal(m.product?.Itemcode, 'DOP-107CV');
  assert.equal(m.kind, 'itemcode');
  assert.equal(m.confidence, 1);
});

test('matches a part number embedded in a sentence', () => {
  const m = matchProduct('2 nos DOP-107CV Delta HMI 7 inch', CATALOGUE);
  assert.equal(m.product?.Itemcode, 'DOP-107CV');
  assert.ok(m.confidence >= 0.9);
});

test('ignores punctuation and case differences', () => {
  assert.equal(matchProduct('dop 107 cv', CATALOGUE).product?.Itemcode, 'DOP-107CV');
  assert.equal(matchProduct('atv320d15n4c', CATALOGUE).product?.Itemcode, 'ATV320D15N4C');
});

test('matches on descriptive words when no part number is given', () => {
  const m = matchProduct('Delta AC servo motor 750W', CATALOGUE);
  assert.equal(m.product?.Itemcode, 'DELTA-SERVO-750W');
});

test('returns no match for something not in the catalogue', () => {
  const m = matchProduct('stainless steel enclosure 600x400', CATALOGUE);
  assert.equal(m.product, null);
  assert.equal(m.kind, 'none');
});

test('a bare quantity word never matches a product', () => {
  assert.equal(matchProduct('2 nos', CATALOGUE).product, null);
  assert.equal(matchProduct('please send price', CATALOGUE).product, null);
});

test('counts stock as inward minus outward', () => {
  assert.equal(availableQty({ Inward: 6, Outward: 2 }), 4);
  assert.equal(availableQty({ Inward: 2, Outward: 5 }), 0); // never negative
  assert.equal(availableQty({ Current: 14 } ), 14);   // falls back to Current
});

/* ---------------- verdicts ---------------- */

test('enough stock gives IN_STOCK', () => {
  const l = analyseLine({ text: 'DOP-107CV', quantity: 2 }, CATALOGUE, PURCHASE_ORDERS);
  assert.equal(l.verdict, 'IN_STOCK');
  assert.equal(l.availableNow, 4);
  assert.equal(l.shortfall, 0);
  assert.equal(l.lineValue, 25000);
});

test('some but not enough gives PARTIAL', () => {
  const l = analyseLine({ text: 'DVP14SS211R', quantity: 3 }, CATALOGUE, PURCHASE_ORDERS);
  assert.equal(l.verdict, 'PARTIAL');
  assert.equal(l.availableNow, 1);
  assert.equal(l.shortfall, 2);
});

test('none held but on a purchase order gives ON_ORDER with the PO number', () => {
  const l = analyseLine({ text: 'Delta AC servo motor 750W', quantity: 4 }, CATALOGUE, PURCHASE_ORDERS);
  assert.equal(l.verdict, 'ON_ORDER');
  assert.equal(l.availableNow, 0);
  assert.equal(l.openOrders.length, 1);
  assert.equal(l.openOrders[0].poNumber, 'LAP/PO/26-27/004');
  assert.equal(l.openOrders[0].deliveryTerms, '30 days PDC');
});

test('none held and nothing on order gives OUT_OF_STOCK', () => {
  const l = analyseLine({ text: 'ATV320D15N4C', quantity: 1 }, CATALOGUE, PURCHASE_ORDERS);
  assert.equal(l.verdict, 'OUT_OF_STOCK');
  assert.equal(l.openOrders.length, 0);
  assert.match(l.action, /purchase order/i);
});

test('an unrecognised line gives NOT_MATCHED, not a guess', () => {
  const l = analyseLine({ text: 'panel wiring work', quantity: 1 }, CATALOGUE, PURCHASE_ORDERS);
  assert.equal(l.verdict, 'NOT_MATCHED');
  assert.equal(l.match, null);
});

test('missing quantity is treated as one, not as zero', () => {
  const l = analyseLine({ text: 'DOP-107CV' }, CATALOGUE, PURCHASE_ORDERS);
  assert.equal(l.quantity, null);
  assert.equal(l.verdict, 'IN_STOCK');
});

test('purchase-order lookup does not match a different product', () => {
  const orders = findOpenOrders(CATALOGUE[3], PURCHASE_ORDERS); // the Schneider VFD
  assert.equal(orders.length, 0);
});

/* ---------------- roll-up ---------------- */

test('a mixed enquiry produces a usable recommendation', () => {
  const a = analyseEnquiry(
    [
      { text: '2 nos DOP-107CV Delta HMI 7 inch', quantity: 2 },
      { text: '1 no DVP14SS211R PLC', quantity: 1 },
      { text: '4 x Delta AC servo motor 750W', quantity: 4 },
      { text: 'panel wiring', quantity: 1 },
    ],
    CATALOGUE,
    PURCHASE_ORDERS,
  );

  assert.equal(a.summary.total, 4);
  assert.equal(a.summary.inStock, 2);     // HMI and the single PLC
  assert.equal(a.summary.onOrder, 1);     // servo, covered by the PO
  assert.equal(a.summary.notMatched, 1);  // panel wiring
  assert.match(a.recommendedAction, /Quote 3 of 4/);
  assert.ok(a.blockers.some((b) => /do not match/.test(b)));
});

test('everything in stock recommends quoting immediately', () => {
  const a = analyseEnquiry(
    [{ text: 'DOP-107CV', quantity: 1 }, { text: 'CONT-9A-230V', quantity: 10 }],
    CATALOGUE,
    PURCHASE_ORDERS,
  );
  assert.equal(a.summary.inStock, 2);
  assert.match(a.recommendedAction, /Quote now/);
  assert.equal(a.blockers.length, 0);
  assert.equal(a.summary.quotableValue, 12500 + 2000);
});

test('an empty catalogue matches nothing rather than guessing', () => {
  const a = analyseEnquiry([{ text: 'DOP-107CV', quantity: 1 }], [], []);
  assert.equal(a.summary.notMatched, 1);
  assert.equal(a.summary.inStock, 0);
});
