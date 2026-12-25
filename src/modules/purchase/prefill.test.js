/**
 * Turning a quotation into a purchase order.
 *
 * The expensive mistake here is buying something you already have. A PO that
 * copies the quotation looks right and quietly orders stock off the shelf, so
 * most of these tests are about what must NOT end up on the order.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rowFor, prefillPurchaseOrder, onOrderQty } = require('./prefill');

const CATALOGUE = [
  { Itemcode: 'DVP14SS211R', Model: 'Delta DVP14SS211R PLC', UOM: 'Nos', HSNCode: '8537', price: 4500, Inward: 1, Outward: 0 },
  { Itemcode: 'ATV320D15N4C', Model: 'Schneider ATV320 15kW', UOM: 'Nos', HSNCode: '8504', price: 113000, Inward: 0, Outward: 0 },
  { Itemcode: 'CONT-9A-230V', Model: 'Contactor 9A 230V', UOM: 'Nos', HSNCode: '8536', price: 200, Inward: 40, Outward: 0 },
  { Itemcode: 'NOPRICE', Model: 'Unpriced part', UOM: 'Nos', HSNCode: '', price: 0, Inward: 0, Outward: 0 },
];

test('only the shortfall is ordered, not the quoted quantity', () => {
  // Three quoted, one held: buy two.
  const { row } = rowFor({ Description: 'DVP14SS211R', Quantity: '3' }, CATALOGUE);
  assert.equal(row?.quantity, 2);
  assert.equal(row?.quoted, 3);
  assert.equal(row?.inStock, 1);
  assert.equal(row?.amount, 9000);
});

test('a line fully covered by stock is not ordered at all', () => {
  const { row, skipped } = rowFor({ Description: 'CONT-9A-230V', Quantity: '10' }, CATALOGUE);
  assert.equal(row, null, 'buying stock already on the shelf is the mistake this prevents');
  assert.match(skipped.reason, /nothing to buy/i);
});

test('nothing in stock means the whole quantity is ordered', () => {
  const { row } = rowFor({ Description: 'ATV320D15N4C', Quantity: '2' }, CATALOGUE);
  assert.equal(row?.quantity, 2);
  assert.equal(row?.inStock, 0);
});

test('an existing open PO stops a second order for the same gap', () => {
  const openPOs = [{ rows: [{ unitDescription: 'ATV320D15N4C', quantity: 2 }] }];
  const { row, skipped } = rowFor({ Description: 'ATV320D15N4C', Quantity: '2' }, CATALOGUE, openPOs);
  assert.equal(row, null, 'double-buying is the other expensive mistake');
  assert.match(skipped.reason, /already on order/i);
});

test('a partly covering open PO still leaves the remainder to buy', () => {
  const openPOs = [{ rows: [{ unitDescription: 'ATV320D15N4C', quantity: 1 }] }];
  const { row } = rowFor({ Description: 'ATV320D15N4C', Quantity: '3' }, CATALOGUE, openPOs);
  assert.equal(row?.quantity, 2);
  assert.equal(row?.onOrder, 1);
  assert.match(row.reason, /on order/i);
});

test('on-order quantities add up across several POs', () => {
  const pos = [
    { rows: [{ unitDescription: 'ATV320D15N4C', quantity: 1 }] },
    { rows: [{ unitDescription: 'ATV320D15N4C 15kW drive', quantity: 2 }] },
    { rows: [{ unitDescription: 'SOMETHING-ELSE', quantity: 9 }] },
  ];
  assert.equal(onOrderQty('ATV320D15N4C', pos), 3);
});

test('a line with no quantity is skipped rather than ordered as one', () => {
  const { row, skipped } = rowFor({ Description: 'DVP14SS211R', Quantity: '' }, CATALOGUE);
  assert.equal(row, null);
  assert.match(skipped.reason, /no quantity/i);
});

test('an unmatched line is surfaced, not silently dropped', () => {
  const { row, skipped } = rowFor({ Description: 'panel wiring and testing', Quantity: '1' }, CATALOGUE);
  assert.equal(row, null);
  assert.match(skipped.reason, /no catalogue match/i);
  assert.equal(skipped.description, 'panel wiring and testing');
});

test('the whole quotation becomes only what must be bought', () => {
  const out = prefillPurchaseOrder(
    [
      { Description: 'CONT-9A-230V', Quantity: '10' },   // fully in stock
      { Description: 'DVP14SS211R', Quantity: '3' },     // 1 held, buy 2
      { Description: 'ATV320D15N4C', Quantity: '1' },    // none held, buy 1
      { Description: 'panel wiring', Quantity: '1' },    // no match
    ],
    CATALOGUE,
  );
  assert.equal(out.rows.length, 2, 'four quoted lines, two that need buying');
  assert.equal(out.skipped.length, 2);
  assert.equal(out.subtotal, 9000 + 113000);
});

test('an unpriced or un-coded part is flagged for the buyer', () => {
  const out = prefillPurchaseOrder([{ Description: 'NOPRICE', Quantity: '2' }], CATALOGUE);
  assert.equal(out.rows[0].quantity, 2);
  assert.ok(out.needsReview.some((n) => /no price/i.test(n)));
  assert.ok(out.needsReview.some((n) => /no HSN/i.test(n)));
});

test('an empty quotation produces an empty PO rather than throwing', () => {
  const out = prefillPurchaseOrder([], CATALOGUE);
  assert.deepEqual(out.rows, []);
  assert.equal(out.subtotal, 0);
});

/* ---------- includeAll: the buyer asked for the whole quotation ---------- */

test('asked for everything, a line with no catalogue match still appears', () => {
  // The whole point: a labour or bought-in line the buyer may need to order
  // must be visible to be judged. Dropping it means it can never be ordered.
  const quoted = [{ Description: 'Panel wiring and on-site commissioning', Quantity: '1' }];
  const bare = prefillPurchaseOrder(quoted, CATALOGUE, []);
  assert.equal(bare.rows.length, 0);
  assert.equal(bare.skipped.length, 1);

  const all = prefillPurchaseOrder(quoted, CATALOGUE, [], { includeAll: true });
  assert.equal(all.rows.length, 1);
  assert.equal(all.rows[0].inCatalogue, false);
  assert.equal(all.rows[0].needsPrice, true);
  assert.equal(all.rows[0].quantity, 1);
  assert.match(all.rows[0].reason, /set the supplier price/i);
});

test('an unmatched line is never priced from what the customer was charged', () => {
  // The customer's price is not the supplier's price, and carrying it over
  // would put a made-up figure on a document somebody signs.
  const all = prefillPurchaseOrder(
    [{ Description: 'Panel wiring', Quantity: '2', UnitPrice: '5000' }],
    CATALOGUE, [], { includeAll: true },
  );
  assert.equal(all.rows[0].unitPrice, 0);
  assert.equal(all.rows[0].amount, 0);
});

test('asked for everything, a fully stocked line appears at the quoted quantity', () => {
  const quoted = [{ UnitDescription: 'CONT-9A-230V', Description: 'Contactor 9A', Quantity: '5' }];
  const bare = prefillPurchaseOrder(quoted, CATALOGUE, []);
  assert.equal(bare.rows.length, 0);

  const all = prefillPurchaseOrder(quoted, CATALOGUE, [], { includeAll: true });
  assert.equal(all.rows.length, 1);
  // The quoted quantity, not a shortfall - asking for the full list means
  // asking to order the full amount.
  assert.equal(all.rows[0].quantity, 5);
  assert.equal(all.rows[0].coveredByStock, true);
  assert.match(all.rows[0].reason, /Included at your request/);
});

test('a line that genuinely needs buying is unchanged by the option', () => {
  const quoted = [{ UnitDescription: 'DVP14SS211R', Description: 'Delta PLC', Quantity: '10' }];
  const bare = prefillPurchaseOrder(quoted, CATALOGUE, []);
  const all = prefillPurchaseOrder(quoted, CATALOGUE, [], { includeAll: true });
  assert.equal(bare.rows[0].quantity, all.rows[0].quantity);
  assert.equal(all.rows[0].coveredByStock, undefined);
});

test('a line with no quantity stays off the PO even when everything is asked for', () => {
  const all = prefillPurchaseOrder(
    [{ Description: 'Freight', Quantity: '' }], CATALOGUE, [], { includeAll: true },
  );
  assert.equal(all.rows.length, 0);
  assert.equal(all.skipped.length, 1);
});

test('the whole Sriperumbudur quotation, both ways', () => {
  const quoted = [
    { UnitDescription: 'ATV320D15N4C', Description: 'Schneider drive', Quantity: '4' },
    { UnitDescription: 'DVP14SS211R', Description: 'Delta PLC', Quantity: '10' },
    { UnitDescription: 'CONT-9A-230V', Description: 'Contactor 9A', Quantity: '5' },
    { Description: 'Panel wiring and on-site commissioning', Quantity: '1' },
  ];
  const bare = prefillPurchaseOrder(quoted, CATALOGUE, []);
  const all = prefillPurchaseOrder(quoted, CATALOGUE, [], { includeAll: true });

  // Every quoted line is accounted for in both modes - nothing vanishes.
  assert.equal(bare.rows.length + bare.skipped.length, 4);
  assert.equal(all.rows.length + all.skipped.length, 4);
  // And asking for everything never shows fewer lines than the default.
  assert.ok(all.rows.length >= bare.rows.length);
});
