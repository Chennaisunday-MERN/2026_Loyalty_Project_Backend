/**
 * Receivables: what is owed, who should be chased, and recording payment.
 *
 * Mounted at /api/payments.
 *
 * The one rule that shapes all of it: nothing is ever sent to a customer
 * without a person approving that exact wording. The schedule decides who is
 * due a reminder, the model drafts it, a human presses send. There is no
 * setting that turns that gate off, because the cost of an automated reminder
 * sent to the wrong person is a customer relationship.
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { mailTransport, mailFrom, mailConfigured } from '../mail/transport.ts';
import PI from '../../../Model/PI.js';
import verifyToken from '../../../VerifyToken.js';
import {
  amount, dueDateOf, outstandingOf, paymentStateOf, daysOverdue,
  stageOf, dueForReminder, blockers,
} from './schedule.ts';
import { draftReminder } from './draft.ts';

const router = express.Router();

/** Receivables are commercial, so this is deliberately not the whole company. */
const MONEY_ROLES = ['md', 'sales head'];

function requireMoneyRole(req: Request, res: Response, next: NextFunction) {
  const role = (req as any).user?.role;
  if (!MONEY_ROLES.includes(role)) {
    return res.status(403).json({ message: 'Only the MD or sales head can work receivables' });
  }
  next();
}

/** One invoice, with everything the receivables view needs worked out. */
function summarise(inv: any, now: Date) {
  const due = dueDateOf(inv);
  const decision = dueForReminder(inv, now);
  return {
    id: String(inv._id),
    invoiceNo: inv.referenceNumber,
    customer: inv.name,
    email: inv.email || '',
    total: amount(inv.totalPayable),
    paid: amount(inv.amountPaid),
    outstanding: outstandingOf(inv),
    state: paymentStateOf(inv),
    issueDate: inv.issueDate,
    dueDate: due,
    daysOverdue: daysOverdue(inv, now),
    stage: stageOf(inv, now),
    reminderDue: decision.send,
    reminderReason: decision.reason,
    blockers: blockers(inv),
    disputed: Boolean(inv.disputed),
    remindersPaused: Boolean(inv.remindersPaused),
    remindersSent: (inv.remindersSent || []).map((r: any) => ({
      stage: r.stage, sentAt: r.sentAt, approvedBy: r.approvedBy,
    })),
  };
}

/**
 * The receivables ledger: everything outstanding, worst first.
 *
 * ?all=true includes settled invoices, which is how someone checks a payment
 * was actually recorded rather than wondering why a customer went quiet.
 */
router.get('/outstanding', verifyToken, requireMoneyRole, async (req: Request, res: Response) => {
  try {
    const now = new Date();
    const invoices = await PI.find({}).lean();

    let rows = invoices.map((inv: any) => summarise(inv, now));
    if (String(req.query.all) !== 'true') rows = rows.filter((r) => r.state !== 'paid');

    rows.sort((a, b) => (b.daysOverdue ?? -9999) - (a.daysOverdue ?? -9999));

    const totals = rows.reduce(
      (acc, r) => {
        acc.outstanding += r.outstanding;
        if ((r.daysOverdue ?? -1) > 0) acc.overdue += r.outstanding;
        return acc;
      },
      { outstanding: 0, overdue: 0 },
    );

    return res.status(200).json({
      count: rows.length,
      totalOutstanding: Math.round(totals.outstanding * 100) / 100,
      totalOverdue: Math.round(totals.overdue * 100) / 100,
      dueForReminder: rows.filter((r) => r.reminderDue && r.blockers.length === 0).length,
      invoices: rows,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read receivables', error: err?.message });
  }
});

/** Record a payment. Everything downstream is derived from this. */
router.post('/:id/payment', verifyToken, requireMoneyRole, async (req: Request, res: Response) => {
  try {
    const paid = amount(req.body?.amount);
    if (paid <= 0) {
      return res.status(400).json({ message: 'A payment amount greater than zero is required' });
    }

    const inv: any = await PI.findById(req.params.id);
    if (!inv) return res.status(404).json({ message: 'No such invoice' });

    inv.payments = inv.payments || [];
    inv.payments.push({
      amount: paid,
      paidOn: req.body?.paidOn ? new Date(req.body.paidOn) : new Date(),
      method: String(req.body?.method || '').trim(),
      reference: String(req.body?.reference || '').trim(),
      recordedBy: (req as any).user?.email || '',
    });
    // Recomputed from the payment list, never incremented, so a correction to
    // the list cannot leave the total disagreeing with it.
    inv.amountPaid = inv.payments.reduce((sum: number, p: any) => sum + amount(p.amount), 0);
    await inv.save();

    const row = summarise(inv.toObject(), new Date());
    return res.status(200).json({
      message: row.state === 'paid'
        ? `Invoice ${row.invoiceNo} is now settled`
        : `Recorded. ${row.outstanding} still outstanding on ${row.invoiceNo}`,
      invoice: row,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not record the payment', error: err?.message });
  }
});

/** Mark a dispute, or pause reminders. Both stop every automatic reminder. */
router.put('/:id/hold', verifyToken, requireMoneyRole, async (req: Request, res: Response) => {
  try {
    const inv: any = await PI.findById(req.params.id);
    if (!inv) return res.status(404).json({ message: 'No such invoice' });

    if (req.body?.disputed !== undefined) {
      inv.disputed = Boolean(req.body.disputed);
      inv.disputeNote = String(req.body?.note || '').trim().slice(0, 500);
    }
    if (req.body?.remindersPaused !== undefined) {
      inv.remindersPaused = Boolean(req.body.remindersPaused);
    }
    await inv.save();

    return res.status(200).json({ message: 'Updated', invoice: summarise(inv.toObject(), new Date()) });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not update the invoice', error: err?.message });
  }
});

/**
 * Draft a reminder for review. Sends nothing.
 *
 * The draft is returned rather than stored, because an unapproved draft is not
 * a fact about the invoice - it is a suggestion that expires the moment
 * somebody records a payment.
 */
router.post('/:id/draft-reminder', verifyToken, requireMoneyRole, async (req: Request, res: Response) => {
  try {
    const inv: any = await PI.findById(req.params.id).lean();
    if (!inv) return res.status(404).json({ message: 'No such invoice' });

    const now = new Date();
    const row = summarise(inv, now);
    const stage = req.body?.stage || row.stage;

    if (row.state === 'paid') {
      return res.status(409).json({ message: 'That invoice is settled - nothing to chase' });
    }
    if (row.blockers.length) {
      return res.status(409).json({ message: 'This invoice must not be chased', blockers: row.blockers });
    }

    const draft = await draftReminder(inv, stage, now);
    return res.status(200).json({ invoice: row, draft });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not draft a reminder', error: err?.message });
  }
});

/**
 * Send a reminder a person has read and approved.
 *
 * The body sent is the one supplied in the request - whatever the reviewer
 * actually saw and possibly edited - never a freshly generated one. Approving
 * a draft and sending a different message is exactly the failure this avoids.
 */
router.post('/:id/send-reminder', verifyToken, requireMoneyRole, async (req: Request, res: Response) => {
  try {
    const subject = String(req.body?.subject || '').trim();
    const body = String(req.body?.body || '').trim();
    if (!subject || !body) {
      return res.status(400).json({ message: 'The approved subject and body are required' });
    }
    if (req.body?.approved !== true) {
      return res.status(400).json({ message: 'A reminder can only be sent once it has been approved' });
    }

    const inv: any = await PI.findById(req.params.id);
    if (!inv) return res.status(404).json({ message: 'No such invoice' });

    const now = new Date();
    const row = summarise(inv.toObject(), now);
    if (row.state === 'paid') {
      return res.status(409).json({ message: 'That invoice is settled - nothing to chase' });
    }
    if (row.blockers.length) {
      return res.status(409).json({ message: 'This invoice must not be chased', blockers: row.blockers });
    }

    if (!mailConfigured()) {
      return res.status(503).json({
        message: 'Outbound mail is not configured - set REQUESTEMAIL and a real REQUESTPASSWORD',
      });
    }

    const stage = String(req.body?.stage || row.stage);
    const transport = mailTransport();

    await transport.sendMail({
      from: mailFrom(),
      to: row.email,
      subject,
      text: body,
    });

    // Recorded only after the send succeeded, so a failed send does not burn
    // the stage and leave the customer never chased at that severity.
    inv.remindersSent = inv.remindersSent || [];
    inv.remindersSent.push({
      stage, sentAt: now, to: row.email, subject, body,
      approvedBy: (req as any).user?.email || '',
    });
    await inv.save();

    return res.status(200).json({
      message: `Reminder sent to ${row.email}`,
      stage,
      invoice: summarise(inv.toObject(), now),
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not send the reminder', error: err?.message });
  }
});

export default router;
