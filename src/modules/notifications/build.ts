/**
 * Turns the state of the database into the short list of things a particular
 * person needs to act on.
 *
 * Only actionable items belong here. A notification nobody can do anything
 * about is noise, and noise is why people stop reading notifications.
 *
 * Pure: takes already-fetched data, returns items. Tested without a database.
 */

export type Severity = 'action' | 'info';

export interface NotificationItem {
  id: string;
  kind: string;
  severity: Severity;
  title: string;
  detail: string;
  href: string;
  at: string | null;
}

export interface SourceData {
  /** Quotations whose Status is awaiting a decision. */
  pendingQuotations?: Array<{
    _id?: any; EnquiryNo?: string; ReferenceNumber?: string; Eid?: string;
    Status?: string; PayableAmount?: any; updatedAt?: any; createdAt?: any;
  }>;
  /** Email drafts a lead filler has not turned into enquiries yet. */
  pendingDrafts?: Array<{
    _id?: any; subject?: string; from?: string; createdAt?: any; missingFields?: string[];
  }>;
  /** Enquiries assigned to this person that have no quotation yet. */
  awaitingQuote?: Array<{
    _id?: any; EnquiryNo?: string; LeadDetails?: any; createdAt?: any;
  }>;
  /** Catalogue products with nothing on the shelf. */
  outOfStock?: Array<{ Itemcode?: string; Model?: string }>;
  /** Enquiries nobody owns. */
  unassigned?: Array<{ EnquiryNo?: string; createdAt?: any }>;
  /** Customer answers to offers that nobody has dealt with yet. */
  customerReplies?: Array<{
    _id?: any; ReferenceNumber?: string; EnquiryNo?: string; Eid?: string;
    verdict?: string; verdictReason?: string; from?: string;
    ambiguous?: boolean; matchHow?: string; receivedAt?: any;
  }>;
}

const iso = (d: any): string | null => {
  if (!d) return null;
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};

const money = (v: any): string => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? '₹' + n.toLocaleString('en-IN') : '';
};

/** Days since a date, or null when there is no usable date. */
export function ageInDays(d: any, now = Date.now()): number | null {
  const t = iso(d);
  if (!t) return null;
  return Math.floor((now - new Date(t).getTime()) / 86400000);
}

const QUOTATION_LABEL: Record<string, string> = {
  quotsreq: 'Quotation needs approval',
  Editreq: 'Quotation revision needs approval',
};

export function buildNotifications(
  role: string,
  data: SourceData,
  now = Date.now(),
): NotificationItem[] {
  const items: NotificationItem[] = [];
  const isManager = role === 'md' || role === 'sales head';
  /* Approving a quotation happens on /admin/Quotation, and the admin area is
     open to md alone. A sales head was being told a quotation needed approval
     and then refused at the door - an item they cannot act on, which is the
     one thing this list is meant never to contain. */
  const isAdmin = role === 'md';
  // A sales employee's own work. The route stops fetching these for anyone
  // else; this stops them being emitted even if some future caller does.
  const isEmployee = role === 'Sales Employee';

  /* Both managers are told a quotation is waiting, but only the MD can act:
     approval lives on /admin/Quotation and the admin area is md-only. A sales
     head used to get it as a red badge linking there, and was refused at the
     door. They still see it - as information, on a board they can open. */
  if (isManager) {
    for (const q of data.pendingQuotations || []) {
      const age = ageInDays(q.updatedAt || q.createdAt, now);
      const amount = money(q.PayableAmount);
      items.push({
        id: `quotation:${q._id ?? q.ReferenceNumber ?? q.EnquiryNo}`,
        kind: 'quotation-approval',
        severity: isAdmin ? 'action' : 'info',
        title: QUOTATION_LABEL[String(q.Status)] || 'Quotation needs a decision',
        detail: [q.ReferenceNumber || q.EnquiryNo, amount, age != null && age > 0 ? `waiting ${age}d` : null]
          .filter(Boolean)
          .join(' · '),
        href: isAdmin
          ? `/admin/Quotation?EnquiryNo=${encodeURIComponent(q.EnquiryNo || '')}`
          : '/SaleteamDasboard/Pipeline',
        at: iso(q.updatedAt || q.createdAt),
      });
    }

  }

  /* Assigning an unowned enquiry is the sales head's job as much as the MD's -
     /assignedto is what their own dashboard calls - so both are told, but each
     is sent somewhere their role can actually open. */
  if (isManager) {
    for (const e of data.unassigned || []) {
      items.push({
        id: `unassigned:${e.EnquiryNo}`,
        kind: 'unassigned-enquiry',
        severity: 'action',
        title: 'Enquiry has no owner',
        detail: String(e.EnquiryNo || ''),
        href: isAdmin ? '/admin/AllLeadEnquiry' : '/SaleteamDasboard/Leadenquiryview',
        at: iso(e.createdAt),
      });
    }
  }

  if (role === 'Lead filler') {
    const drafts = data.pendingDrafts || [];
    if (drafts.length) {
      const incomplete = drafts.filter((d) => (d.missingFields || []).length > 0).length;
      items.push({
        id: 'drafts:pending',
        kind: 'email-drafts',
        severity: 'action',
        title: `${drafts.length} email ${drafts.length === 1 ? 'draft' : 'drafts'} to review`,
        detail: incomplete
          ? `${incomplete} missing required fields`
          : 'All fields extracted; confirm and create',
        href: '/SaleteamDasboard/EmailLeads',
        at: iso(drafts[0]?.createdAt),
      });
    }
  }

  /* A customer's answer is the most time-sensitive thing in the list: an
     accepted offer is revenue waiting on a purchase order, and a rejected one
     stops anybody wasting more time on it. Both are worth interrupting for;
     an acknowledgement is not, which is why the verdict decides the severity
     rather than the fact that a reply arrived. */
  for (const r of isEmployee ? data.customerReplies || [] : []) {
    const verdict = String(r.verdict || 'unclear');
    if (verdict === 'acknowledgement') continue;

    const headline: Record<string, string> = {
      accepted: 'Customer accepted the offer',
      rejected: 'Customer declined the offer',
      changes: 'Customer wants the offer changed',
      question: 'Customer asked a question',
      unclear: 'Customer replied - needs reading',
    };

    items.push({
      id: `reply:${r._id ?? r.ReferenceNumber}`,
      kind: 'quotation-reply',
      // Only a real decision or a question interrupts; an unreadable reply is
      // still worth seeing, but it is not news until a person has read it.
      severity: verdict === 'unclear' ? 'info' : 'action',
      title: headline[verdict] || 'Customer replied',
      detail: [
        r.ReferenceNumber,
        // The customer's own words, so the item is actionable from the list
        // without opening it - and labelled uncertain when the match was.
        r.verdictReason ? `"${String(r.verdictReason).slice(0, 90)}"` : null,
        r.ambiguous || r.matchHow === 'recipient' ? 'which offer this answers is not certain' : null,
      ].filter(Boolean).join(' · '),
      href: '/SaleteamDasboard/Replies',
      at: iso(r.receivedAt),
    });
  }

  for (const e of isEmployee ? data.awaitingQuote || [] : []) {
    const age = ageInDays(e.createdAt, now);
    // Only chase once it has actually been sitting.
    if (age != null && age < 1) continue;
    items.push({
      id: `awaiting:${e.EnquiryNo}`,
      kind: 'awaiting-quotation',
      severity: age != null && age >= 3 ? 'action' : 'info',
      title: 'Enquiry waiting for a quotation',
      detail: [e.EnquiryNo, e.LeadDetails?.companyName, age != null ? `${age}d old` : null]
        .filter(Boolean)
        .join(' · '),
      href: `/SaleteamDasboard/Quotation?EnquiryNo=${encodeURIComponent(e.EnquiryNo || '')}`,
      at: iso(e.createdAt),
    });
  }

  const oos = data.outOfStock || [];
  if (oos.length && (isManager || role === 'Stock Filler')) {
    items.push({
      id: 'stock:out',
      kind: 'out-of-stock',
      severity: 'info',
      title: `${oos.length} ${oos.length === 1 ? 'product is' : 'products are'} out of stock`,
      detail: oos.slice(0, 3).map((p) => p.Itemcode || p.Model).filter(Boolean).join(', ') +
        (oos.length > 3 ? ` and ${oos.length - 3} more` : ''),
      href: '/SaleteamDasboard/Inventory',
      at: null,
    });
  }

  // Things to act on first, then newest first.
  return items.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'action' ? -1 : 1;
    return String(b.at || '').localeCompare(String(a.at || ''));
  });
}

export const countActionable = (items: NotificationItem[]): number =>
  items.filter((i) => i.severity === 'action').length;
