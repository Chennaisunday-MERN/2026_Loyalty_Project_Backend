/**
 * Finding the customers' answers to offers we have sent.
 *
 * Reads the same mailbox the lead intake reads, but asks a different question
 * of each message: not "is this a new enquiry" but "is this somebody answering
 * an offer, and what did they say".
 *
 * Deliberately separate from lead intake rather than bolted onto it. The two
 * have different failure modes and different audiences - a missed enquiry is a
 * lost lead for the lead filler, a missed reply is a stalled deal for the
 * employee who owns it - and bundling them would mean one scan that fails for
 * both reasons at once and tells nobody which.
 *
 * Read-only on the mailbox, and safe to run repeatedly: replies already stored
 * are recognised by Message-ID and cost no model call on a rescan.
 */

import Quotation from '../../../Model/Quatation.js';
import QuotationReply from '../../../Model/QuotationReply.js';
import { readRecent } from '../intake/imap.ts';
import type { ScanOptions } from '../intake/imap.ts';
import { matchReply } from './match.ts';
import { classifyReply } from './classify.ts';
import type { ReplyMatch } from './match.ts';

export interface StoredReply {
  messageId: string;
  ReferenceNumber: string;
  EnquiryNo: string;
  Eid: string;
  from: string;
  subject: string;
  receivedAt: string;
  matchHow: string;
  matchConfidence: number;
  ambiguous: boolean;
  verdict: string;
  verdictReason: string;
  verdictConfidence: number;
  requestedChanges: Array<{ text: string; source: string }>;
  readError?: string;
}

export interface UnmatchedMessage {
  subject: string;
  from: string;
  reason: string;
}

export interface ReplyScanResult {
  ok: boolean;
  error?: string;
  mailbox: string;
  user: string;
  /** How many offers had been sent and were therefore answerable. */
  offersWatched: number;
  examined: number;
  replies: StoredReply[];
  duplicates: number;
  unmatched: UnmatchedMessage[];
  ms: number;
}

/**
 * Scan the mailbox for replies to sent offers.
 *
 * `max` and `sinceDays` are passed through to the mailbox reader, so a scan
 * can be widened when chasing a reply somebody insists they sent.
 */
export async function scanForReplies(opts: ScanOptions = {}): Promise<ReplyScanResult> {
  const started = Date.now();

  // Only offers that were actually sent can be replied to. An offer with no
  // recorded dispatch is not evidence of nothing happening - it may predate
  // dispatch recording - but it cannot be matched on anything except its
  // reference number, which matchReply still handles.
  const quotations: any[] = await Quotation
    .find({})
    .select('ReferenceNumber EnquiryNo Eid PayableAmount dispatches')
    .lean();

  const read = await readRecent(opts);

  const base: ReplyScanResult = {
    ok: read.ok,
    error: read.error,
    mailbox: read.mailbox,
    user: read.user,
    offersWatched: quotations.filter((q) => (q.dispatches || []).length).length,
    examined: read.examined,
    replies: [],
    duplicates: 0,
    unmatched: [],
    ms: Date.now() - started,
  };

  if (!read.ok) return base;

  const self = String(read.user || '').toLowerCase();
  const replies: StoredReply[] = [];
  const unmatched: UnmatchedMessage[] = [];
  let duplicates = 0;

  for (const m of read.messages) {
    // Our own sent mail is in the same mailbox and quotes the reference in its
    // subject, so without this every offer would match itself.
    if (m.fromAddress && m.fromAddress === self) continue;

    if (!m.messageId) {
      unmatched.push({ subject: m.subject, from: m.from, reason: 'No Message-ID header, cannot deduplicate safely' });
      continue;
    }

    // Checked before the model is called, so a rescan is free.
    if (await QuotationReply.exists({ messageId: m.messageId })) {
      duplicates++;
      continue;
    }

    const match: ReplyMatch | null = matchReply(
      {
        from: m.from,
        subject: m.subject,
        body: m.body,
        receivedAt: m.receivedAt,
        // Carried through so a weak match can tell a genuine reply from a new
        // enquiry sent by someone we happen to have quoted before.
        inReplyTo: m.inReplyTo,
        references: m.references,
      },
      quotations,
    );

    if (!match) {
      // Not an error: most mail in the box is not a reply to an offer. Listed
      // so a person chasing a specific reply can see it was read and rejected,
      // rather than wondering whether the scan saw it at all.
      unmatched.push({ subject: m.subject, from: m.from, reason: 'Does not answer any offer we have sent' });
      continue;
    }

    const q = match.quotation;
    const verdict = await classifyReply({
      from: m.from,
      subject: m.subject,
      body: m.body,
      receivedAt: m.receivedAt,
      referenceNumber: q.ReferenceNumber,
      payableAmount: q.PayableAmount,
    });

    const row: StoredReply = {
      messageId: m.messageId,
      ReferenceNumber: String(q.ReferenceNumber || ''),
      EnquiryNo: String(q.EnquiryNo || ''),
      Eid: String(q.Eid || ''),
      from: m.from,
      subject: m.subject,
      receivedAt: m.receivedAt,
      matchHow: match.how,
      matchConfidence: match.confidence,
      ambiguous: match.ambiguous,
      verdict: verdict.verdict,
      verdictReason: verdict.reason,
      verdictConfidence: verdict.confidence,
      requestedChanges: verdict.requestedChanges,
      readError: verdict.error,
    };

    try {
      await QuotationReply.create({
        ...row,
        // Enough of the message to recognise it without opening the mailbox.
        bodyPreview: String(m.body || '').slice(0, 2000),
        matchReason: match.reason,
        aiProvider: verdict.provider,
        aiModel: verdict.model,
      });
      replies.push(row);
    } catch (err: any) {
      // A duplicate key here means a concurrent scan stored it first, which is
      // not a failure - the reply is captured either way.
      if (String(err?.code) === '11000') {
        duplicates++;
      } else {
        unmatched.push({ subject: m.subject, from: m.from, reason: 'Could not store: ' + (err?.message || String(err)) });
      }
    }
  }

  return { ...base, replies, duplicates, unmatched, ms: Date.now() - started };
}
