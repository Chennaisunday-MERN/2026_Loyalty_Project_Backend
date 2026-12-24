/**
 * When an invoice is due, how overdue it is, and what should happen next.
 *
 * All pure functions: no database, no model, no clock of its own. Everything
 * takes "now" as an argument so the behaviour is testable on a fixed date
 * rather than only on the day someone runs the tests.
 *
 * The escalation ladder is the standard dunning schedule - a nudge before the
 * due date, a reminder on it, then firmer notices at 7, 14 and 30 days. The
 * point of fixed stages is that a customer never receives two reminders at the
 * same severity, and never skips from "friendly" to "final demand".
 */

export type ReminderStage =
  | 'none'          // nothing to do yet
  | 'upcoming'      // due soon, a courtesy heads-up
  | 'due_today'
  | 'overdue_7'
  | 'overdue_14'
  | 'overdue_30'    // escalate to a person
  | 'paid';

export type PaymentState = 'paid' | 'partial' | 'unpaid';

export interface InvoiceLike {
  referenceNumber?: string;
  name?: string;
  issueDate?: string | Date;
  dueDate?: string | Date | null;
  paymentTermsDays?: number | null;
  totalPayable?: number | string | null;
  amountPaid?: number | string | null;
  remindersSent?: Array<{ stage: ReminderStage; sentAt: string | Date }>;
}

/** Money in this system arrives as both numbers and strings. Normalise once. */
export function amount(value: unknown): number {
  if (value == null || value === '') return 0;
  const n = Number(String(value).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/** Default terms when an invoice does not state its own. */
export const DEFAULT_TERMS_DAYS = 30;

export function dueDateOf(invoice: InvoiceLike): Date | null {
  if (invoice?.dueDate) {
    const d = new Date(invoice.dueDate as any);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (!invoice?.issueDate) return null;

  const issued = new Date(invoice.issueDate as any);
  if (Number.isNaN(issued.getTime())) return null;

  const terms = Number(invoice.paymentTermsDays);
  const days = Number.isFinite(terms) && terms >= 0 ? terms : DEFAULT_TERMS_DAYS;

  const due = new Date(issued);
  due.setDate(due.getDate() + days);
  return due;
}

export function outstandingOf(invoice: InvoiceLike): number {
  const total = amount(invoice?.totalPayable);
  const paid = amount(invoice?.amountPaid);
  // Overpayment is not a debt; clamp so it never reads as a negative balance.
  return Math.max(0, Math.round((total - paid) * 100) / 100);
}

export function paymentStateOf(invoice: InvoiceLike): PaymentState {
  const total = amount(invoice?.totalPayable);
  const paid = amount(invoice?.amountPaid);
  if (total > 0 && paid >= total) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
}

/** Whole days from the due date to `now`. Negative means not yet due. */
export function daysOverdue(invoice: InvoiceLike, now: Date = new Date()): number | null {
  const due = dueDateOf(invoice);
  if (!due) return null;
  // Compare calendar days, not milliseconds - an invoice due today is 0 days
  // overdue whether it is read at 09:00 or 23:00.
  //
  // Both sides are read in UTC deliberately. Due dates are stored as UTC
  // midnight, so reading them in the server's local zone made an invoice turn
  // overdue at 05:30 IST and gave a different answer on a server in another
  // country. UTC on both sides is the same answer everywhere.
  const a = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
  const b = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((b - a) / 86400000);
}

/**
 * The stage this invoice has reached today.
 *
 * Reaching a stage is not the same as being due a reminder - see dueForReminder.
 */
export function stageOf(invoice: InvoiceLike, now: Date = new Date()): ReminderStage {
  if (paymentStateOf(invoice) === 'paid') return 'paid';

  const d = daysOverdue(invoice, now);
  if (d === null) return 'none';

  if (d >= 30) return 'overdue_30';
  if (d >= 14) return 'overdue_14';
  if (d >= 7) return 'overdue_7';
  if (d >= 0) return 'due_today';
  if (d >= -7) return 'upcoming';     // within a week of falling due
  return 'none';
}

const STAGE_ORDER: ReminderStage[] = [
  'none', 'upcoming', 'due_today', 'overdue_7', 'overdue_14', 'overdue_30',
];

/** How firm the wording should be. Never skips a step, never repeats one. */
export const STAGE_TONE: Record<ReminderStage, string> = {
  none: '',
  upcoming: 'friendly courtesy note, no suggestion that anything is wrong',
  due_today: 'friendly reminder that payment falls due today',
  overdue_7: 'polite follow-up noting the invoice is past due',
  overdue_14: 'firm but courteous; ask for a payment date',
  overdue_30: 'formal notice; state the amount and ask for immediate settlement',
  paid: '',
};

/**
 * Should a reminder go out for this invoice today, and at which stage?
 *
 * A reminder is due only when the invoice has reached a stage it has not been
 * reminded at before. That single rule prevents the two failures that make
 * people switch dunning off: the same reminder arriving every day, and a
 * customer jumping straight to a final demand.
 */
export function dueForReminder(
  invoice: InvoiceLike,
  now: Date = new Date(),
): { send: boolean; stage: ReminderStage; reason: string } {
  const state = paymentStateOf(invoice);
  if (state === 'paid') {
    return { send: false, stage: 'paid', reason: 'Invoice is settled' };
  }
  if (outstandingOf(invoice) <= 0) {
    return { send: false, stage: 'paid', reason: 'Nothing outstanding' };
  }

  const stage = stageOf(invoice, now);
  if (stage === 'none') {
    const d = daysOverdue(invoice, now);
    return {
      send: false,
      stage,
      reason: d === null ? 'No due date could be worked out' : `Not due for ${Math.abs(d)} more days`,
    };
  }

  const sent = invoice.remindersSent || [];
  if (sent.some((r) => r.stage === stage)) {
    return { send: false, stage, reason: `Already reminded at the "${stage}" stage` };
  }

  // Skipping stages is normal - an invoice first looked at on day 20 should
  // get one reminder at its current severity, not a backlog of four.
  const highestSent = sent
    .map((r) => STAGE_ORDER.indexOf(r.stage))
    .reduce((a, b) => Math.max(a, b), -1);
  if (STAGE_ORDER.indexOf(stage) < highestSent) {
    return { send: false, stage, reason: 'A firmer reminder has already gone out' };
  }

  return { send: true, stage, reason: `Reached the "${stage}" stage` };
}

/**
 * Reasons a reminder must never be sent automatically, whatever the schedule
 * says. A cheerful reminder to a customer already disputing the invoice does
 * damage a human collector would have avoided.
 */
export function blockers(invoice: InvoiceLike & { disputed?: boolean; remindersPaused?: boolean; email?: string }): string[] {
  const out: string[] = [];
  if (invoice?.disputed) out.push('Invoice is under dispute');
  if (invoice?.remindersPaused) out.push('Reminders are paused on this invoice');
  if (!invoice?.email) out.push('No customer email address on the invoice');
  if (amount(invoice?.totalPayable) <= 0) out.push('Invoice has no payable amount');
  if (!dueDateOf(invoice)) out.push('No issue date or due date, so nothing can be computed');
  return out;
}
