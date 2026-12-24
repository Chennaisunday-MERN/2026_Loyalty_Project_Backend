/**
 * Building a quotation from the enquiry that asked for it.
 *
 * Today a sales employee opens an empty quotation form and retypes what the
 * customer already wrote, then looks up each part number for its price, HSN
 * code and unit. All of that is already in the database - the enquiry holds
 * what was asked for, the inventory holds the commercial detail.
 *
 * The same matcher the stock check uses is reused here on purpose. If
 * availability says a line matched DOP-107CV, the quotation must price
 * DOP-107CV; two matchers would eventually disagree and nobody would know
 * which screen to believe.
 *
 * Pure functions: no database, no HTTP. The caller fetches, this maps.
 *
 * Discount is deliberately absent. The employee sets it, every time.
 */

import { matchProduct, availableQty } from '../availability/match.ts';
import type { CatalogueProduct } from '../availability/match.ts';

export interface RequestedItem {
  text: string;
  quantity: number | null;
  source?: string;
}

export interface QuotationRow {
  HSNCode: string;
  UnitDescription: string;
  Description: string;
  UOM: string;
  Quantity: string;
  UnitPrice: string;
  Total: string;
  LP: string;
  /** How this row was arrived at, so a reviewer can see what to check. */
  matchedItemcode: string;
  confidence: 'exact' | 'close' | 'none';
  availableNow: number;
  note: string;
}

export interface PrefillResult {
  rows: QuotationRow[];
  subtotal: number;
  unmatched: number;
  needsReview: string[];
}

/** Money as the quotation schema wants it: a plain string, two decimals. */
const money = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);

/**
 * One requested line into one quotation row.
 *
 * A line that cannot be matched still produces a row. Dropping it would mean
 * the customer asked for five things and got a quotation for four, which is a
 * worse failure than a row the employee has to price by hand.
 */
export function rowFor(item: RequestedItem, catalogue: CatalogueProduct[]): QuotationRow {
  const qty = Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0
    ? Number(item.quantity)
    : 1;

  const match = matchProduct(item.text, catalogue);
  const product = match?.product;

  if (!product) {
    return {
      HSNCode: '',
      UnitDescription: item.text,
      Description: item.text,
      UOM: 'Nos',
      Quantity: String(qty),
      UnitPrice: '',
      Total: '',
      LP: '',
      matchedItemcode: '',
      confidence: 'none',
      availableNow: 0,
      note: 'No catalogue match - price and HSN code must be entered by hand',
    };
  }

  const unit = Number(product.price) || 0;
  // Real enquiries embed the part number in a description - "2 nos DOP-107CV
  // Delta HMI 7 inch" matches as "contains", not "itemcode". Keying on the
  // kind would therefore flag nearly every line for confirmation, and a
  // warning on every row is a warning nobody reads. The score is the honest
  // signal: a unique part number found inside a description is as certain as
  // one quoted alone.
  const confidence: 'exact' | 'close' = match.confidence >= 0.9 ? 'exact' : 'close';

  return {
    HSNCode: String(product.HSNCode || ''),
    UnitDescription: String(product.Model || product.Itemcode || item.text),
    Description: String(product.Model || product.Itemcode || item.text),
    UOM: String(product.UOM || 'Nos'),
    Quantity: String(qty),
    UnitPrice: unit ? money(unit) : '',
    Total: unit ? money(unit * qty) : '',
    LP: unit ? money(unit) : '',
    matchedItemcode: String(product.Itemcode || ''),
    confidence,
    availableNow: availableQty(product),
    note: confidence === 'close'
      ? `Matched loosely to ${product.Itemcode} - confirm this is the right product`
      : unit
        ? ''
        : `${product.Itemcode} has no price in the inventory`,
  };
}

/**
 * Every requested line, priced, plus what a person still has to look at.
 *
 * The subtotal is the sum of what could be priced. It is not a quotation
 * total: nothing here applies discount, freight or GST, because those are
 * commercial decisions and this module does not make them.
 */
export function prefillQuotation(
  items: RequestedItem[],
  catalogue: CatalogueProduct[],
): PrefillResult {
  const rows = (items || []).map((item) => rowFor(item, catalogue));

  const subtotal = rows.reduce((sum, r) => sum + (Number(r.Total) || 0), 0);
  const unmatched = rows.filter((r) => r.confidence === 'none').length;

  const needsReview: string[] = [];
  for (const r of rows) {
    if (r.note) needsReview.push(`${r.Description}: ${r.note}`);
    else if (r.availableNow < Number(r.Quantity)) {
      needsReview.push(
        `${r.Description}: ${r.availableNow} in stock against ${r.Quantity} quoted`,
      );
    }
  }

  return {
    rows,
    subtotal: Math.round(subtotal * 100) / 100,
    unmatched,
    needsReview,
  };
}
