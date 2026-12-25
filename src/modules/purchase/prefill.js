/**
 * Building a purchase order from the quotation that needs it.
 *
 * A purchase order is not a copy of the quotation. The quotation is what we
 * promised the customer; the purchase order is only what we cannot supply from
 * stock. Copying every quoted line into a PO would buy things already sitting
 * on the shelf, which is how stock turns into money nobody can spend.
 *
 * So each quoted line is checked against inventory, and only the shortfall is
 * ordered - three quoted against one held becomes a PO for two.
 *
 * Open purchase orders are taken into account too: if a previous PO already
 * covers the gap, ordering again would double-buy.
 *
 * Pure functions. The caller fetches, this decides.
 */

const { matchProduct, availableQty } = require('../availability/match');

const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** Quantity already covered by purchase orders that have not yet arrived. */
function onOrderQty(itemcode, openPOs) {
  if (!itemcode) return 0;
  let total = 0;
  for (const po of openPOs || []) {
    for (const row of po?.rows || []) {
      const code = String(row?.unitDescription || row?.Description || '');
      if (code.toUpperCase().includes(itemcode.toUpperCase())) {
        total += num(row?.quantity);
      }
    }
  }
  return total;
}

/**
 * One quoted line into at most one purchase row.
 *
 * Returns null when nothing needs buying, with the reason, so the caller can
 * show the person why a line they quoted is not on the PO.
 */
function rowFor(
  line,
  catalogue,
  openPOs = [],
) {
  const description = String(line.Description || line.UnitDescription || '').trim();
  const quoted = Math.max(0, Math.floor(num(line.Quantity)));

  if (quoted <= 0) {
    return { row: null, skipped: { description, reason: 'No quantity on the quoted line' } };
  }

  // A stored quotation line keeps the part number in UnitDescription and a
  // human label in Description - "DOP-107CV" beside "7 inch HMI". Matching on
  // Description alone handed the matcher the label while an exact item code
  // sat unread in the next field, so every one of the quotations on file
  // prefilled to nothing and the buyer retyped the whole order by hand.
  //
  // Both are tried and the stronger match wins, because which field holds the
  // code is not consistent: lines written by the quotation prefill put the
  // description in both.
  let match = matchProduct(description, catalogue);
  for (const alt of [line.UnitDescription, line.Description]) {
    const text = String(alt ?? '').trim();
    if (!text || text === description) continue;
    const m = matchProduct(text, catalogue);
    if (m?.product && (!match?.product || m.confidence > match.confidence)) match = m;
  }
  const product = match?.product;

  if (!product) {
    // Unmatched lines are often labour or a bought-in special. They may still
    // need ordering, so they are surfaced rather than dropped - but they
    // cannot be priced or stock-checked here.
    return {
      row: null,
      skipped: {
        description,
        reason: 'No catalogue match - add it to the PO by hand if it must be bought',
      },
    };
  }

  const itemcode = String(product.Itemcode || '');
  const inStock = availableQty(product);
  const onOrder = onOrderQty(itemcode, openPOs);
  const covered = inStock + onOrder;
  const shortfall = quoted - covered;

  if (shortfall <= 0) {
    return {
      row: null,
      skipped: {
        description: itemcode || description,
        reason: onOrder > 0
          ? `${quoted} quoted, ${inStock} in stock and ${onOrder} already on order`
          : `${quoted} quoted, ${inStock} in stock - nothing to buy`,
      },
    };
  }

  // Buy at the catalogue price. It is a starting figure the buyer edits once
  // the supplier quotes - this module has no supplier pricing to work from.
  const unitPrice = num(product.price);

  return {
    row: {
      hsnCode: String(product.HSNCode || ''),
      unitDescription: itemcode || description,
      Description: String(product.Model || description),
      uom: String(product.UOM || 'Nos'),
      quantity: shortfall,
      unitPrice,
      amount: Math.round(unitPrice * shortfall * 100) / 100,
      quoted,
      inStock,
      onOrder,
      matchedItemcode: itemcode,
      reason: onOrder > 0
        ? `${quoted} quoted, ${inStock} held, ${onOrder} on order - buy ${shortfall}`
        : `${quoted} quoted, ${inStock} held - buy ${shortfall}`,
    },
  };
}

/**
 * Everything that has to be bought to honour a quotation.
 *
 * The subtotal is at catalogue prices and is an estimate, not a commitment -
 * the buyer replaces it with what the supplier actually quotes.
 */
function prefillPurchaseOrder(
  quotedLines,
  catalogue,
  openPOs = [],
  options = {},
) {
  const rows = [];
  const skipped = [];

  for (const line of quotedLines || []) {
    const { row, skipped: s } = rowFor(line, catalogue, openPOs);

    if (row) {
      rows.push({ ...row, inCatalogue: true, needsPrice: !row.unitPrice });
      continue;
    }

    if (!s) continue;

    // Asked for the full list: a line that needs nothing bought still goes on,
    // carrying the quoted quantity and a note saying why it did not have to.
    if (options.includeAll) {
      const full = fullLineRow(line, catalogue, openPOs, s.reason);
      if (full) {
        rows.push(full);
        continue;
      }
    }

    skipped.push(s);
  }

  const subtotal = Math.round(rows.reduce((sum, r) => sum + r.amount, 0) * 100) / 100;

  const needsReview = [];
  for (const r of rows) {
    if (!r.unitPrice) needsReview.push(`${r.unitDescription}: no price in the inventory`);
    if (!r.hsnCode) needsReview.push(`${r.unitDescription}: no HSN code`);
  }
  for (const s of skipped) {
    if (/no catalogue match/i.test(s.reason)) needsReview.push(`${s.description}: ${s.reason}`);
  }

  return { rows, subtotal, skipped, needsReview };
}

/**
 * A quoted line as a purchase row regardless of stock or catalogue match.
 *
 * Used only when the buyer has asked for everything. Quantity is what was
 * quoted - not a shortfall - because the buyer asking for the full list is
 * asking to order the full quantity and will edit it if not.
 *
 * Returns null for a line with no quantity: there is nothing to put on a PO.
 */
function fullLineRow(
  line,
  catalogue,
  openPOs,
  why,
) {
  const description = String(line.Description || line.UnitDescription || '').trim();
  const quoted = Math.max(0, Math.floor(num(line.Quantity)));
  if (quoted <= 0) return null;

  // Same two-field lookup rowFor does, so a line it matched is described the
  // same way here.
  let match = matchProduct(description, catalogue);
  for (const alt of [line.UnitDescription, line.Description]) {
    const text = String(alt ?? '').trim();
    if (!text || text === description) continue;
    const m = matchProduct(text, catalogue);
    if (m?.product && (!match?.product || m.confidence > match.confidence)) match = m;
  }
  const product = match?.product;

  if (!product) {
    // Nothing in the catalogue to price it from, so the buyer types the price
    // and the HSN code. Quoted price is deliberately not reused: what the
    // customer was charged is not what the supplier charges.
    return {
      hsnCode: String(line.HSNCode || ''),
      unitDescription: description,
      Description: description,
      uom: String(line.UOM || 'Nos'),
      quantity: quoted,
      unitPrice: 0,
      amount: 0,
      quoted,
      inStock: 0,
      onOrder: 0,
      matchedItemcode: '',
      reason: 'Not in the catalogue - set the supplier price and HSN code by hand',
      inCatalogue: false,
      needsPrice: true,
    };
  }

  const itemcode = String(product.Itemcode || '');
  const inStock = availableQty(product);
  const onOrder = onOrderQty(itemcode, openPOs);
  const unitPrice = num(product.price);

  return {
    hsnCode: String(product.HSNCode || ''),
    unitDescription: itemcode || description,
    Description: String(product.Model || description),
    uom: String(product.UOM || 'Nos'),
    quantity: quoted,
    unitPrice,
    amount: Math.round(unitPrice * quoted * 100) / 100,
    quoted,
    inStock,
    onOrder,
    matchedItemcode: itemcode,
    reason: `Included at your request - ${why}`,
    inCatalogue: true,
    needsPrice: !unitPrice,
    coveredByStock: true,
  };
}

module.exports = { onOrderQty, rowFor, prefillPurchaseOrder };
