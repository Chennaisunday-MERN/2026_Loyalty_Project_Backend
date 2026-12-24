/**
 * Turns "what the customer asked for" into "what we can do about it".
 *
 * For each requested line: find the product, count the stock, look for an open
 * purchase order covering a shortfall, and return one of five verdicts. Then
 * roll the lines up into a single recommended action for the enquiry.
 *
 * Every number here comes from the database. Nothing is estimated.
 */

import {
  availableQty,
  matchProduct,
  tokenise,
  type CatalogueProduct,
  type MatchKind,
} from './match.ts';

export type Verdict =
  | 'IN_STOCK'        // quote now, we hold enough
  | 'PARTIAL'         // quote now, some on lead time
  | 'ON_ORDER'        // none held, but already on a purchase order
  | 'OUT_OF_STOCK'    // none held, nothing on order - buy first
  | 'NOT_MATCHED';    // not recognisable as one of our products

export interface RequestedLine {
  text: string;
  quantity?: number | null;
  source?: string;
}

export interface OpenOrder {
  poNumber: string;
  quantity: number;
  supplier: string;
  deliveryTerms: string;
  raisedOn: string | null;
}

export interface LineAnalysis {
  requested: string;
  quantity: number | null;
  verdict: Verdict;
  action: string;
  match: {
    kind: MatchKind;
    confidence: number;
    itemcode: string;
    model: string;
    brand: string;
    uom: string;
    hsnCode: string;
    unitPrice: number | null;
  } | null;
  availableNow: number;
  shortfall: number;
  openOrders: OpenOrder[];
  alternatives: Array<{ itemcode: string; model: string; confidence: number }>;
  lineValue: number | null;
}

export interface EnquiryAnalysis {
  lines: LineAnalysis[];
  summary: {
    total: number;
    inStock: number;
    partial: number;
    onOrder: number;
    outOfStock: number;
    notMatched: number;
    quotableValue: number | null;
  };
  recommendedAction: string;
  blockers: string[];
}

const VERDICT_ACTION: Record<Verdict, string> = {
  IN_STOCK: 'Quote now',
  PARTIAL: 'Quote now, part on lead time',
  ON_ORDER: 'Quote with lead time',
  OUT_OF_STOCK: 'Raise a purchase order first',
  NOT_MATCHED: 'Ask the customer to confirm',
};

/** Purchase-order rows that look like they cover this product. */
export function findOpenOrders(product: CatalogueProduct, purchaseOrders: any[]): OpenOrder[] {
  const needle = [...new Set([...tokenise(product.Itemcode), ...tokenise(product.Model)])];
  if (!needle.length) return [];

  const orders: OpenOrder[] = [];
  for (const po of purchaseOrders || []) {
    for (const row of po?.rows || []) {
      const hay = new Set(tokenise(`${row?.unitDescription || ''} ${row?.Description || ''}`));
      // A purchase order line matches when it shares every identifying token.
      const covered = needle.every((t) => hay.has(t));
      if (!covered) continue;
      orders.push({
        poNumber: String(po.poNumber || ''),
        quantity: Number(row?.quantity) || 0,
        supplier: String(po.SupplierName || ''),
        deliveryTerms: String(po.deliveryTerms || ''),
        raisedOn: po.createdAt ? new Date(po.createdAt).toISOString() : null,
      });
      break; // one line per PO is enough
    }
  }
  return orders;
}

export function analyseLine(
  line: RequestedLine,
  catalogue: CatalogueProduct[],
  purchaseOrders: any[],
): LineAnalysis {
  const qtyRaw = Number(line.quantity);
  const quantity = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.floor(qtyRaw) : null;
  const m = matchProduct(line.text, catalogue);

  const alternatives = m.alternatives.map((a) => ({
    itemcode: String(a.product.Itemcode || ''),
    model: String(a.product.Model || ''),
    confidence: Math.round(a.confidence * 100) / 100,
  }));

  if (!m.product) {
    return {
      requested: line.text,
      quantity,
      verdict: 'NOT_MATCHED',
      action: VERDICT_ACTION.NOT_MATCHED,
      match: null,
      availableNow: 0,
      shortfall: quantity ?? 0,
      openOrders: [],
      alternatives,
      lineValue: null,
    };
  }

  const p = m.product;
  const have = availableQty(p);
  const want = quantity ?? 1;
  const shortfall = Math.max(0, want - have);
  const openOrders = shortfall > 0 ? findOpenOrders(p, purchaseOrders) : [];

  let verdict: Verdict;
  if (shortfall === 0) verdict = 'IN_STOCK';
  else if (have > 0) verdict = 'PARTIAL';
  else if (openOrders.length) verdict = 'ON_ORDER';
  else verdict = 'OUT_OF_STOCK';

  const unitPrice = Number.isFinite(Number(p.price)) ? Number(p.price) : null;

  return {
    requested: line.text,
    quantity,
    verdict,
    action: VERDICT_ACTION[verdict],
    match: {
      kind: m.kind,
      confidence: Math.round(m.confidence * 100) / 100,
      itemcode: String(p.Itemcode || ''),
      model: String(p.Model || ''),
      brand: String(p.Brand || ''),
      uom: String(p.UOM || 'Nos'),
      hsnCode: String(p.HSNCode || ''),
      unitPrice,
    },
    availableNow: have,
    shortfall,
    openOrders,
    alternatives,
    lineValue: unitPrice != null && quantity != null ? unitPrice * quantity : null,
  };
}

export function analyseEnquiry(
  lines: RequestedLine[],
  catalogue: CatalogueProduct[],
  purchaseOrders: any[],
): EnquiryAnalysis {
  const analysed = (lines || [])
    .filter((l) => l && String(l.text || '').trim())
    .map((l) => analyseLine(l, catalogue, purchaseOrders));

  const count = (v: Verdict) => analysed.filter((l) => l.verdict === v).length;
  const summary = {
    total: analysed.length,
    inStock: count('IN_STOCK'),
    partial: count('PARTIAL'),
    onOrder: count('ON_ORDER'),
    outOfStock: count('OUT_OF_STOCK'),
    notMatched: count('NOT_MATCHED'),
    quotableValue: null as number | null,
  };

  const values = analysed.filter((l) => l.lineValue != null).map((l) => l.lineValue as number);
  summary.quotableValue = values.length ? values.reduce((a, b) => a + b, 0) : null;

  const blockers: string[] = [];
  if (summary.notMatched) {
    blockers.push(
      `${summary.notMatched} line(s) do not match any catalogue product — confirm with the customer`,
    );
  }
  if (summary.outOfStock) {
    blockers.push(`${summary.outOfStock} line(s) need a purchase order before delivery can be promised`);
  }
  const lowConfidence = analysed.filter((l) => l.match && l.match.confidence < 0.9).length;
  if (lowConfidence) blockers.push(`${lowConfidence} line(s) matched loosely — check the product is right`);

  let recommendedAction: string;
  if (!summary.total) recommendedAction = 'No product lines were identified in this enquiry';
  else if (summary.notMatched === summary.total) recommendedAction = 'Nothing recognised — clarify with the customer';
  else if (summary.inStock === summary.total) recommendedAction = 'Quote now — everything is in stock';
  else if (summary.outOfStock || summary.onOrder || summary.partial) {
    const quotable = summary.inStock + summary.partial + summary.onOrder;
    recommendedAction =
      `Quote ${quotable} of ${summary.total} line(s) now` +
      (summary.outOfStock ? `; raise a PO for ${summary.outOfStock}` : '') +
      (summary.notMatched ? `; clarify ${summary.notMatched}` : '');
  } else recommendedAction = `Quote ${summary.inStock} line(s); clarify ${summary.notMatched}`;

  return { lines: analysed, summary, recommendedAction, blockers };
}
