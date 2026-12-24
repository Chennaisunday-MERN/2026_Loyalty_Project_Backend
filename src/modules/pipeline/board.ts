/**
 * Which column of the pipeline board an enquiry belongs in.
 *
 * The obvious implementation reads Status and trusts it. That does not work
 * here: Status has five values, nothing in the codebase ever writes
 * 'Enquiry-3stage', and 71 of 114 enquiries sit at 'Enquiry-2stage' whatever
 * has actually happened to them since. A board built on that would show a deal
 * as "Assigned" while its invoice sits paid in the database.
 *
 * So the stage is derived from evidence - a quotation exists, an invoice
 * exists, money has arrived - and Status is used only as a manual override for
 * the one thing evidence cannot show: that a person decided to move a card.
 *
 * Evidence beats the flag, except where a person deliberately overrode it.
 * Pure functions: the caller fetches, this decides.
 */

export type Column =
  | 'new'            // nobody owns it yet
  | 'assigned'       // it has an owner, but no quotation
  | 'quoted'         // a quotation exists
  | 'po'             // a purchase order has been raised against it
  | 'converted'      // the customer accepted
  | 'paid';          // money received in full

export const COLUMNS: Column[] = ['new', 'assigned', 'quoted', 'po', 'converted', 'paid'];

export const COLUMN_LABEL: Record<Column, string> = {
  new: 'New Lead',
  assigned: 'Assigned',
  quoted: 'Quotation Sent',
  po: 'PO Sent',
  converted: 'Customer Conversion',
  paid: 'Payment Paid',
};

/** Status values that pin a card, whatever the evidence says. */
export const STATUS_FOR_COLUMN: Record<Column, string> = {
  new: 'Enquiry-1stage',
  assigned: 'Enquiry-2stage',
  quoted: 'Enquiry-3stage',
  po: 'Enquiry-3stage',
  converted: 'Enquiry-4thstage',
  paid: 'Enquiry-4thstage',
};

export interface Evidence {
  /** Quotations raised against this enquiry. */
  quotations?: Array<{ ReferenceNumber?: string; Status?: string; createdAt?: any }>;
  /** Purchase orders traceable to one of those quotations. */
  purchaseOrders?: Array<{ poNumber?: string; createdAt?: any }>;
  /** Proforma invoices raised against this enquiry. */
  invoices?: Array<{ referenceNumber?: string; totalPayable?: any; amountPaid?: any }>;
  /** A conversion record exists for this enquiry. */
  converted?: boolean;
}

export interface EnquiryLike {
  EnquiryNo?: string;
  Status?: string;
  Eid?: string;
  createdAt?: any;
  updatedAt?: any;
  /** Set when a person drags a card; overrides the derived column. */
  boardColumn?: Column | null;
}

const num = (v: unknown): number => {
  const n = Number(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

/** Fully paid when every invoice raised against the enquiry is settled. */
export function isPaid(evidence: Evidence): boolean {
  const invoices = evidence?.invoices || [];
  if (!invoices.length) return false;
  return invoices.every((i) => {
    const total = num(i.totalPayable);
    return total > 0 && num(i.amountPaid) >= total;
  });
}

/**
 * The column the evidence puts this enquiry in, ignoring any manual move.
 *
 * Worked from the far end backwards: the furthest thing that has demonstrably
 * happened is the stage it has reached. An enquiry with a paid invoice is paid
 * even if nobody ever recorded the quotation that must have preceded it.
 */
export function derivedColumn(enquiry: EnquiryLike, evidence: Evidence): Column {
  if (isPaid(evidence)) return 'paid';
  if (evidence?.converted || enquiry?.Status === 'Enquiry-4thstage') return 'converted';
  if ((evidence?.purchaseOrders || []).length) return 'po';
  if ((evidence?.quotations || []).length) return 'quoted';
  // Assignment is the first real step: a lead with an owner is somebody's job,
  // one without an owner is nobody's. Keeping them in one column hid the pile
  // a sales head most needs to see.
  if (String(enquiry?.Eid || '').trim()) return 'assigned';
  return 'new';
}

/**
 * Where the card actually goes.
 *
 * A manual move wins, but only forwards of the evidence. Dragging a card back
 * to "New Lead" when its invoice is paid would hide a real fact, so evidence
 * that has moved past the manual position takes the card with it.
 */
export function columnFor(enquiry: EnquiryLike, evidence: Evidence): {
  column: Column;
  derived: Column;
  manual: Column | null;
  reason: string;
} {
  const derived = derivedColumn(enquiry, evidence);
  const manual = (enquiry?.boardColumn as Column) || null;

  if (!manual || !COLUMNS.includes(manual)) {
    return { column: derived, derived, manual: null, reason: reasonFor(derived, evidence) };
  }

  if (COLUMNS.indexOf(manual) >= COLUMNS.indexOf(derived)) {
    return {
      column: manual,
      derived,
      manual,
      reason: manual === derived
        ? reasonFor(derived, evidence)
        : `Moved here by hand (the record itself only shows "${COLUMN_LABEL[derived]}")`,
    };
  }

  return {
    column: derived,
    derived,
    manual,
    reason: `${reasonFor(derived, evidence)} - this is further on than where it was dragged`,
  };
}

function reasonFor(column: Column, evidence: Evidence): string {
  switch (column) {
    case 'paid':
      return 'Every invoice raised is settled';
    case 'converted':
      return 'Marked as a converted customer';
    case 'po':
      return `Purchase order ${(evidence.purchaseOrders || [])[0]?.poNumber || ''} raised`.trim();
    case 'quoted':
      return `Quotation ${(evidence.quotations || [])[0]?.ReferenceNumber || ''} raised`.trim();
    case 'assigned':
      return 'Assigned to an owner, no quotation yet';
    default:
      return 'Not assigned to anyone yet';
  }
}

/**
 * The same cards, grouped by who owns them instead of what stage they reached.
 *
 * A sales head does not scan a board to find a deal - they scan it to find a
 * person. "Who is sitting on new leads they have not quoted" is the question,
 * and a stage board cannot answer it without counting colours by eye.
 *
 * Unassigned always leads, because an unowned lead is nobody's job until
 * somebody is given it, and that is the one thing only a sales head can fix.
 */
export interface OwnerGroup<T> {
  Eid: string;
  owner: string;
  unassigned: boolean;
  cards: T[];
  counts: Record<Column, number>;
  /** Open means not yet paid or converted - the work still on their plate. */
  open: number;
  /** New leads they have not quoted. The number a sales head actually wants. */
  waiting: number;
}

export function groupByOwner<T extends { Eid?: string; owner?: string; column: Column }>(
  cards: T[],
): Array<OwnerGroup<T>> {
  const buckets = new Map<string, OwnerGroup<T>>();

  for (const card of cards) {
    const key = card.Eid || '';
    if (!buckets.has(key)) {
      buckets.set(key, {
        Eid: key,
        owner: key ? (card.owner || key) : 'Unassigned',
        unassigned: !key,
        cards: [],
        counts: { new: 0, assigned: 0, quoted: 0, po: 0, converted: 0, paid: 0 },
        open: 0,
        waiting: 0,
      });
    }
    const g = buckets.get(key)!;
    g.cards.push(card);
    g.counts[card.column] += 1;
    if (card.column !== 'paid' && card.column !== 'converted') g.open += 1;
    // "Waiting" is work the owner has not quoted yet - that is the backlog a
    // sales head reads for, and an unassigned lead has no owner to chase.
    if (card.column === 'assigned' || card.column === 'new') g.waiting += 1;
  }

  return [...buckets.values()].sort((a, b) => {
    // Unassigned first - it is the only pile a sales head can act on directly.
    if (a.unassigned !== b.unassigned) return a.unassigned ? -1 : 1;
    // Then whoever has the most unquoted leads, because that is the backlog.
    if (b.waiting !== a.waiting) return b.waiting - a.waiting;
    if (b.open !== a.open) return b.open - a.open;
    return a.owner.localeCompare(b.owner);
  });
}

/** What the person who owns this card should do next. */
export function nextAction(column: Column): string {
  switch (column) {
    case 'new': return 'Assign it to someone';
    case 'assigned': return 'Raise a quotation';
    case 'quoted': return 'Chase a response, or record the purchase order';
    case 'po': return 'Raise the proforma invoice';
    case 'converted': return 'Record payment when it arrives';
    case 'paid': return 'Nothing - this one is done';
    default: return '';
  }
}
