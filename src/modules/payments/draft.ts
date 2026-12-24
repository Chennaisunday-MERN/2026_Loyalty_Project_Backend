/**
 * Writing the reminder.
 *
 * The model writes the wording and nothing else. Every figure in the message -
 * the amount, the invoice number, the dates - is substituted by code from the
 * database after the model has finished, so a reminder cannot quote a number
 * the model invented. Getting an amount wrong in a letter chasing money is the
 * one mistake that is never recoverable with an apology.
 *
 * Nothing here sends anything. It returns a draft for a person to approve.
 */

import { generateJson, providerChain } from '../intake/llm.ts';
import { Type } from '@google/genai';
import {
  amount, dueDateOf, outstandingOf, daysOverdue, STAGE_TONE,
} from './schedule.ts';
import type { InvoiceLike, ReminderStage } from './schedule.ts';

export interface ReminderDraft {
  subject: string;
  body: string;
  stage: ReminderStage;
  provider?: string;
  model?: string;
  generated: boolean;      // false when the fallback template was used
  note?: string;
}

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    subject: { type: Type.STRING },
    body: { type: Type.STRING },
  },
  required: ['subject', 'body'],
};

const inr = (n: number) =>
  'Rs ' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

const dmy = (d: Date | null) =>
  d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

/**
 * The facts a reminder is allowed to contain. Built from the invoice, never
 * from the model, and substituted into the wording afterwards.
 */
export function factsFor(invoice: InvoiceLike & { email?: string }, now = new Date()) {
  const due = dueDateOf(invoice);
  const overdue = daysOverdue(invoice, now);
  return {
    invoiceNo: String(invoice.referenceNumber || '').trim(),
    customer: String(invoice.name || '').trim(),
    total: amount(invoice.totalPayable),
    paid: amount(invoice.amountPaid),
    outstanding: outstandingOf(invoice),
    dueDate: due,
    daysOverdue: overdue ?? 0,
  };
}

/** The template used when no model is available, or when one misbehaves. */
export function fallbackBody(
  invoice: InvoiceLike & { email?: string },
  stage: ReminderStage,
  now = new Date(),
): { subject: string; body: string } {
  const f = factsFor(invoice, now);
  const partly = f.paid > 0
    ? `\nWe have received ${inr(f.paid)} against a total of ${inr(f.total)}.`
    : '';

  const opening = f.daysOverdue < 0
    ? `This is a courtesy note that invoice ${f.invoiceNo} falls due on ${dmy(f.dueDate)}.`
    : f.daysOverdue === 0
      ? `This is a reminder that invoice ${f.invoiceNo} falls due today, ${dmy(f.dueDate)}.`
      : `Our records show invoice ${f.invoiceNo}, due on ${dmy(f.dueDate)}, remains unpaid ${f.daysOverdue} days later.`;

  const closing = stage === 'overdue_30'
    ? 'We would appreciate immediate settlement, or a call to let us know when payment can be expected.'
    : stage === 'overdue_14'
      ? 'Could you let us know the date on which payment can be expected?'
      : 'If payment has already been sent, please disregard this note.';

  return {
    subject: `Invoice ${f.invoiceNo} - ${inr(f.outstanding)} outstanding`,
    body: [
      `Dear ${f.customer || 'Sir/Madam'},`,
      '',
      opening + partly,
      '',
      `Amount outstanding: ${inr(f.outstanding)}`,
      '',
      closing,
      '',
      'Thank you for your business.',
    ].join('\n'),
  };
}

const RULES = `You write short payment reminder emails for an industrial automation company
in Chennai that sells PLCs, HMIs, VFDs and control panels to other businesses.

Write only the wording. Do NOT state any amount, invoice number, date or number of days
yourself - use these placeholders exactly as written and they will be filled in afterwards:
  {{INVOICE_NO}}  {{CUSTOMER}}  {{OUTSTANDING}}  {{DUE_DATE}}  {{DAYS_OVERDUE}}

Rules:
- Business correspondence between companies. Courteous, brief, no chasing language,
  no threats, no late-payment fees, no legal wording.
- Six sentences at most in the body.
- Never apologise for writing, and never grovel.
- Always allow that payment may have crossed in the post.
- No emoji, no exclamation marks, no marketing.
- End with "Thank you for your business." and nothing after it.`;

/**
 * Draft a reminder for one invoice at one stage.
 *
 * Always returns something usable: if no provider is configured, or the model
 * fails, or it ignores the placeholder rule, the fixed template is used
 * instead. Chasing money must not depend on a model being up.
 */
export async function draftReminder(
  invoice: InvoiceLike & { email?: string },
  stage: ReminderStage,
  now = new Date(),
): Promise<ReminderDraft> {
  const f = factsFor(invoice, now);

  // Substitution happens here, after the model, so every figure is ours.
  const fill = (text: string) =>
    String(text || '')
      .replace(/\{\{INVOICE_NO\}\}/g, f.invoiceNo)
      .replace(/\{\{CUSTOMER\}\}/g, f.customer || 'Sir/Madam')
      .replace(/\{\{OUTSTANDING\}\}/g, inr(f.outstanding))
      .replace(/\{\{DUE_DATE\}\}/g, dmy(f.dueDate))
      .replace(/\{\{DAYS_OVERDUE\}\}/g, String(Math.abs(f.daysOverdue)));

  const template = fallbackBody(invoice, stage, now);

  if (!providerChain().length) {
    return { ...template, stage, generated: false, note: 'No model configured - fixed template used' };
  }

  try {
    const prompt = `${RULES}

Tone for this reminder: ${STAGE_TONE[stage]}
This is reminder stage: ${stage}

Write the subject and body.`;

    const { json, provider, model } = await generateJson(prompt, RESPONSE_SCHEMA);

    const subject = fill(String(json?.subject || ''));
    const body = fill(String(json?.body || ''));

    // A model that invented its own figures rather than using the placeholders
    // is not usable here, however well it reads.
    const invented = /\b(?:rs\.?|inr|₹)\s?[\d,]+/i.test(String(json?.body || ''));
    if (!subject || !body || invented) {
      return {
        ...template,
        stage,
        generated: false,
        note: invented
          ? 'Model wrote its own figures instead of the placeholders - template used'
          : 'Model returned an empty draft - template used',
      };
    }

    return { subject, body, stage, provider, model, generated: true };
  } catch (err: any) {
    return {
      ...template,
      stage,
      generated: false,
      note: `Drafting failed (${err?.message || String(err)}) - template used`,
    };
  }
}
