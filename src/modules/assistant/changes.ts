/**
 * Turning "drop the price 10% and make delivery two weeks" into a reviewed edit.
 *
 * The employee types what they want changed; the model turns that into a list
 * of operations; this validates them, applies them and reports exactly what
 * moved. The model never edits the document and never does arithmetic - it
 * says "reduce line 2 by 10 percent" and the multiplication happens here,
 * because a model that is allowed to compute a total will eventually compute a
 * wrong one and nobody will notice until the customer does.
 *
 * Three rules hold the whole thing together:
 *
 *  1. A whitelist, not a blacklist. Only the fields listed below can be
 *     touched. A proposal naming anything else - the reference number, the
 *     owner, the status, the dispatch log - is rejected, not silently dropped,
 *     so an employee can see the assistant tried.
 *
 *  2. Nothing is applied without a person approving it. These functions
 *     produce a proposal and a diff; committing it is a second, explicit call.
 *
 *  3. Totals are always recomputed from the lines, using the same formula the
 *     quotation screen uses. An edited price with a stale total is worse than
 *     no edit at all - it is a document that disagrees with itself.
 *
 * Pure: no database, no model, fully testable.
 */

export type Op = 'set_term' | 'set_line_field' | 'scale_line_price' | 'remove_line';

export const OPS: Op[] = ['set_term', 'set_line_field', 'scale_line_price', 'remove_line'];

/**
 * Quotation-level fields an assistant may change.
 *
 * Deliberately excludes ReferenceNumber, EnquiryNo, Eid, Status, financialYear,
 * isRevision and dispatches: those are the document's identity and its audit
 * trail, not its commercial terms, and an assistant has no business touching
 * them however the request is phrased.
 */
export const TERM_FIELDS = [
  'Paymentdue', 'validity', 'Warranty', 'Delivery', 'Gst', 'Freight', 'Discount', 'discount',
] as const;

/** Per-line fields an assistant may change. */
export const LINE_FIELDS = [
  'Quantity', 'UnitPrice', 'Description', 'UnitDescription', 'HSNCode', 'UOM',
] as const;

/** Fields that must parse as a non-negative number. */
const NUMERIC_TERMS = new Set(['Gst', 'Freight', 'Discount', 'discount']);
const NUMERIC_LINE = new Set(['Quantity', 'UnitPrice']);

export interface Change {
  op: Op;
  /** 1-based in the request, because that is how a person counts lines. */
  line?: number;
  field?: string;
  value?: string | number;
  percent?: number;
  /** The words in the request that asked for this. */
  source?: string;
}

export interface AppliedChange {
  op: Op;
  what: string;
  from: string;
  to: string;
}

export interface RejectedChange {
  change: Change;
  reason: string;
}

export interface QuotationDoc {
  ReferenceNumber?: string;
  products?: any[];
  Gst?: any;
  Freight?: any;
  PayableAmount?: any;
  [key: string]: any;
}

export interface Proposal {
  /** The document as it would be, if approved. Never saved by this module. */
  next: QuotationDoc;
  applied: AppliedChange[];
  rejected: RejectedChange[];
  /** Subtotal and payable before and after, so money is never a surprise. */
  totals: {
    subtotalBefore: number;
    subtotalAfter: number;
    payableBefore: number;
    payableAfter: number;
  };
}

const num = (v: unknown): number => {
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

const money = (n: number): string => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

/**
 * Line totals, subtotal and payable, by the same arithmetic the quotation
 * screen does: subtotal from the lines, freight added, GST on the sum of both.
 *
 * Discount is stored on the quotation but the screen does not subtract it when
 * computing the payable amount, so neither does this. Applying it here would
 * make an assistant-edited quotation total differently from a hand-edited one,
 * and a quiet disagreement between two screens is harder to find than an
 * obvious gap. Changing that is a decision about the document, not about this.
 */
export function recompute(doc: QuotationDoc): { subtotal: number; payable: number; products: any[] } {
  let subtotal = 0;
  const products = (doc.products || []).map((p: any) => {
    const total = num(p.Quantity) * num(p.UnitPrice);
    subtotal += total;
    return { ...p, Total: total.toFixed(2) };
  });

  const taxable = subtotal + num(doc.Freight);
  const gst = num(doc.Gst);
  const payable = gst > 0 ? taxable + taxable * (gst / 100) : taxable;

  return { subtotal, payable, products };
}

/** Why a single change cannot be applied, or null when it can. */
export function validate(change: Change, doc: QuotationDoc): string | null {
  if (!change || !OPS.includes(change.op)) {
    return `Unknown operation "${change?.op}"`;
  }

  const lineCount = (doc.products || []).length;

  if (change.op === 'set_term') {
    const field = String(change.field || '');
    if (!(TERM_FIELDS as readonly string[]).includes(field)) {
      return `"${field}" is not a field the assistant may change`;
    }
    if (NUMERIC_TERMS.has(field)) {
      const v = Number(String(change.value ?? '').replace(/[^0-9.-]/g, ''));
      if (!Number.isFinite(v) || v < 0) return `${field} must be a number that is not negative`;
      if (field === 'Gst' && v > 100) return 'GST cannot be more than 100%';
    }
    if (change.value === undefined || change.value === null || String(change.value).trim() === '') {
      return `No value given for ${field}`;
    }
    return null;
  }

  // Everything else addresses a line, so the line has to exist.
  const line = Number(change.line);
  if (!Number.isInteger(line) || line < 1 || line > lineCount) {
    return lineCount
      ? `There is no line ${change.line} - this quotation has ${lineCount}`
      : 'This quotation has no lines to change';
  }

  if (change.op === 'remove_line') return null;

  if (change.op === 'scale_line_price') {
    const pct = Number(change.percent);
    if (!Number.isFinite(pct)) return 'No percentage given';
    // A change this large is far more likely to be a misread than an intent,
    // and it is cheaper to ask than to send a customer a 90%-off offer.
    if (pct <= -100 || pct > 100) return 'A change of more than 100% needs to be entered by hand';
    if (num((doc.products || [])[line - 1]?.UnitPrice) <= 0) {
      return `Line ${line} has no unit price to adjust`;
    }
    return null;
  }

  const field = String(change.field || '');
  if (!(LINE_FIELDS as readonly string[]).includes(field)) {
    return `"${field}" is not a line field the assistant may change`;
  }
  if (NUMERIC_LINE.has(field)) {
    const v = Number(String(change.value ?? '').replace(/[^0-9.-]/g, ''));
    if (!Number.isFinite(v) || v < 0) return `${field} must be a number that is not negative`;
    if (field === 'Quantity' && v === 0) return 'Set the quantity above zero, or remove the line instead';
  }
  if (change.value === undefined || change.value === null || String(change.value).trim() === '') {
    return `No value given for ${field}`;
  }
  return null;
}

/**
 * Apply a proposed change set to a copy of the quotation.
 *
 * The original is never mutated - the caller holds the saved document and
 * needs it intact to show a before-and-after, and to leave it untouched if the
 * employee rejects the proposal.
 *
 * Invalid changes are collected rather than aborting the whole set: a request
 * naming four changes where one is wrong should apply the three that are
 * right and say plainly why the fourth was not.
 */
export function applyChanges(doc: QuotationDoc, changes: Change[]): Proposal {
  const before = recompute(doc);
  // Deep enough: products are replaced wholesale below, nothing else nests.
  const next: QuotationDoc = { ...doc, products: (doc.products || []).map((p: any) => ({ ...p })) };

  const applied: AppliedChange[] = [];
  const rejected: RejectedChange[] = [];

  // Removals are applied last, so earlier line numbers still refer to the
  // lines the person was looking at when they asked.
  const ordered = [...(changes || [])].sort(
    (a, b) => (a?.op === 'remove_line' ? 1 : 0) - (b?.op === 'remove_line' ? 1 : 0),
  );

  for (const change of ordered) {
    const problem = validate(change, next);
    if (problem) {
      rejected.push({ change, reason: problem });
      continue;
    }

    if (change.op === 'set_term') {
      const field = String(change.field);
      const from = String(next[field] ?? '');
      // A change that changes nothing is not a change. Listing it as applied
      // reads as "I altered the GST" when the GST was already that, and an
      // employee approving a diff has to be able to trust every line in it.
      if (from === String(change.value)) {
        rejected.push({ change, reason: `${field} is already ${change.value} - nothing to change` });
        continue;
      }
      next[field] = String(change.value);
      applied.push({ op: change.op, what: field, from: from || '(not set)', to: String(change.value) });
      continue;
    }

    const i = Number(change.line) - 1;
    const line = next.products![i];
    const label = line?.UnitDescription || line?.Description || `line ${change.line}`;

    if (change.op === 'remove_line') {
      next.products!.splice(i, 1);
      applied.push({ op: change.op, what: `line ${change.line} (${label})`, from: 'on the quotation', to: 'removed' });
      continue;
    }

    if (change.op === 'scale_line_price') {
      const old = num(line.UnitPrice);
      const updated = Math.round(old * (1 + Number(change.percent) / 100) * 100) / 100;
      line.UnitPrice = updated.toFixed(2);
      applied.push({
        op: change.op,
        what: `${label} unit price (${Number(change.percent) > 0 ? '+' : ''}${change.percent}%)`,
        from: money(old),
        to: money(updated),
      });
      continue;
    }

    const field = String(change.field);
    const from = String(line[field] ?? '');
    if (from === String(change.value)) {
      rejected.push({ change, reason: `${label} ${field} is already ${change.value} - nothing to change` });
      continue;
    }
    line[field] = String(change.value);
    applied.push({ op: change.op, what: `${label} ${field}`, from: from || '(not set)', to: String(change.value) });
  }

  // Always, even when nothing applied - a recompute of an unchanged document
  // is a no-op, and making it conditional is how a stale total gets shipped.
  const after = recompute(next);
  next.products = after.products;
  next.PayableAmount = after.payable.toFixed(2);

  return {
    next,
    applied,
    rejected,
    totals: {
      subtotalBefore: Math.round(before.subtotal * 100) / 100,
      subtotalAfter: Math.round(after.subtotal * 100) / 100,
      payableBefore: Math.round(before.payable * 100) / 100,
      payableAfter: Math.round(after.payable * 100) / 100,
    },
  };
}

/** The proposal as lines a person can read before approving it. */
export function describe(proposal: Proposal): string[] {
  const lines = proposal.applied.map((a) => `${a.what}: ${a.from} → ${a.to}`);
  const { payableBefore, payableAfter } = proposal.totals;
  if (payableBefore !== payableAfter) {
    lines.push(`Payable amount: ${money(payableBefore)} → ${money(payableAfter)}`);
  }
  return lines;
}
