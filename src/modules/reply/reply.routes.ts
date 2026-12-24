/**
 * Customer replies to quotations.
 *
 * Mounted at /api/replies.
 *
 * A sales employee sees replies to their own offers; a sales head or MD sees
 * everyone's. Lead fillers do not appear here at all - they hand leads over
 * before an offer exists, so a reply to one is not theirs to act on.
 *
 * Nothing in here advances a deal. Scanning records what the customer said and
 * who needs to know; moving the enquiry to PO stays a human act on the board.
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import QuotationReply from '../../../Model/QuotationReply.js';
import CommonTeam from '../../../Model/CommonTeam.js';
import verifyToken from '../../../VerifyToken.js';
import { scanForReplies } from './scan.ts';
import { NEXT_ACTION, SEVERITY, VERDICTS } from './classify.ts';
import type { Verdict } from './classify.ts';

const router = express.Router();

const REPLY_ROLES = ['Sales Employee', 'sales head', 'md'];

function requireReplyRole(req: Request, res: Response, next: NextFunction) {
  if (!REPLY_ROLES.includes((req as any).user?.role)) {
    return res.status(403).json({ message: 'You are not allowed to view quotation replies' });
  }
  next();
}

/**
 * An employee only ever sees their own; a manager sees everything.
 *
 * Scoped from the token, never from a query parameter - otherwise "mine" is
 * whatever the browser claims it is.
 *
 * Returns null when an employee's token carries no Eid. The caller turns that
 * into a visible error rather than an empty list: the login payload did not
 * always include the Eid, and scoping to a sentinel rendered a convincing
 * empty queue - which reads as "nobody has replied" when it means "this
 * session cannot tell who you are".
 */
function scopeFor(req: Request): Record<string, any> | null {
  const role = (req as any).user?.role;
  if (role === 'Sales Employee') {
    const eid = String((req as any).user?.Eid || '').trim();
    return eid ? { Eid: eid } : null;
  }
  const eid = String(req.query.eid || '').trim();
  return eid ? { Eid: eid } : {};
}

/** Shown when a session predates the Eid being carried in the token. */
const STALE_TOKEN = 'This sign-in does not identify which employee you are, so your replies cannot be '
  + 'listed. Please sign out and sign in again.';

const decorate = (r: any, names: Map<string, string>) => ({
  id: String(r._id),
  ReferenceNumber: r.ReferenceNumber,
  EnquiryNo: r.EnquiryNo,
  Eid: r.Eid || '',
  owner: names.get(r.Eid) || r.Eid || '',
  from: r.from,
  subject: r.subject,
  receivedAt: r.receivedAt,
  preview: String(r.bodyPreview || '').slice(0, 400),
  verdict: r.verdict,
  verdictReason: r.verdictReason || '',
  verdictConfidence: r.verdictConfidence ?? 0,
  requestedChanges: (r.requestedChanges || []).map((c: any) => ({ text: c.text, source: c.source })),
  // What to do about it, and how loudly to say so.
  nextAction: NEXT_ACTION[(r.verdict as Verdict)] || '',
  severity: SEVERITY[(r.verdict as Verdict)] || 'info',
  // How the reply was tied to the offer, so a guess never reads as a fact.
  matchHow: r.matchHow || '',
  matchConfidence: r.matchConfidence ?? 0,
  ambiguous: !!r.ambiguous,
  matchReason: r.matchReason || '',
  readError: r.readError || '',
  handled: !!r.handled,
  handledBy: r.handledBy || '',
  handledAt: r.handledAt || null,
  handledNote: r.handledNote || '',
});

/**
 * GET /api/replies
 *
 * ?all=true includes replies someone has already dealt with, which is how you
 * check a reply was acted on rather than wondering why a deal went quiet.
 */
router.get('/', verifyToken, requireReplyRole, async (req: Request, res: Response) => {
  try {
    const scope = scopeFor(req);
    if (!scope) return res.status(409).json({ message: STALE_TOKEN });

    const filter: Record<string, any> = { ...scope };
    if (String(req.query.all) !== 'true') filter.handled = false;
    if (VERDICTS.includes(String(req.query.verdict) as Verdict)) filter.verdict = req.query.verdict;

    const [rows, people] = await Promise.all([
      QuotationReply.find(filter).sort({ receivedAt: -1 }).limit(200).lean(),
      CommonTeam.find({}).select('Eid name -_id').lean(),
    ]);

    const names = new Map((people as any[]).map((p: any) => [p.Eid, p.name]));
    const replies = (rows as any[]).map((r) => decorate(r, names));

    // Counts by verdict, so the screen can show "2 accepted, 1 wants changes"
    // without the client re-deriving it from the list it was handed.
    const counts: Record<string, number> = {};
    for (const v of VERDICTS) counts[v] = 0;
    for (const r of replies) counts[r.verdict] = (counts[r.verdict] || 0) + 1;

    return res.status(200).json({
      scope: filter.Eid || 'everyone',
      total: replies.length,
      needsAction: replies.filter((r) => r.severity === 'action' && !r.handled).length,
      counts,
      replies,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read replies', error: err?.message });
  }
});

/**
 * GET /api/replies/for/:ReferenceNumber
 *
 * The answers to one offer, for the quotation's own page.
 *
 * Separate from the queue above because it answers a different question. The
 * queue asks "what needs me today" and hides what has been dealt with; this
 * asks "what has this customer said about this offer", where a reply already
 * acted on is still part of the story and must stay visible.
 */
router.get('/for/:ReferenceNumber', verifyToken, requireReplyRole, async (req: Request, res: Response) => {
  try {
    const scope = scopeFor(req);
    if (!scope) return res.status(409).json({ message: STALE_TOKEN });

    const [rows, people] = await Promise.all([
      QuotationReply.find({ ...scope, ReferenceNumber: req.params.ReferenceNumber })
        .sort({ receivedAt: -1 }).lean(),
      CommonTeam.find({}).select('Eid name -_id').lean(),
    ]);

    const names = new Map((people as any[]).map((p: any) => [p.Eid, p.name]));
    const replies = (rows as any[]).map((r) => decorate(r, names));

    // The latest decision is what the page acts on - an older acknowledgement
    // beneath a later acceptance must not be what the button reads from.
    const decisive = replies.find((r) => r.verdict !== 'acknowledgement' && r.verdict !== 'unclear') || null;

    return res.status(200).json({
      ReferenceNumber: req.params.ReferenceNumber,
      total: replies.length,
      // What the offer's page should offer to do next, if anything.
      verdict: decisive?.verdict || (replies[0]?.verdict ?? null),
      nextAction: decisive?.nextAction || (replies[0]?.nextAction ?? ''),
      replies,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read replies for this offer', error: err?.message });
  }
});

/**
 * POST /api/replies/scan
 *
 * Read the mailbox and record any new answers to offers. Safe to press twice.
 */
router.post('/scan', verifyToken, requireReplyRole, async (req: Request, res: Response) => {
  try {
    const sinceDays = Number(req.body?.sinceDays) || undefined;
    const max = Number(req.body?.max) || undefined;
    const result = await scanForReplies({ sinceDays, max });

    if (!result.ok) {
      // A mailbox problem is a configuration problem, not a server fault - say
      // what is wrong rather than returning a bare 500.
      return res.status(503).json({ message: result.error || 'Could not read the mailbox', ...result });
    }

    // A sales employee scanning should only be told about their own offers.
    const role = (req as any).user?.role;
    const ownEid = String((req as any).user?.Eid || '').trim();
    if (role === 'Sales Employee' && !ownEid) {
      return res.status(409).json({ message: STALE_TOKEN });
    }
    const mine = role === 'Sales Employee'
      ? result.replies.filter((r) => r.Eid === ownEid)
      : result.replies;

    return res.status(200).json({
      message: mine.length
        ? `${mine.length} new ${mine.length === 1 ? 'reply' : 'replies'} found`
        : 'No new replies',
      ...result,
      replies: mine,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Reply scan failed', error: err?.message });
  }
});

/**
 * PUT /api/replies/:id/handled
 *
 * Mark that a person has dealt with this reply. Reversible with handled:false,
 * because marking the wrong row is the easiest mistake to make on a queue and
 * an irreversible one would mean losing the reply entirely.
 */
router.put('/:id/handled', verifyToken, requireReplyRole, async (req: Request, res: Response) => {
  try {
    const handled = req.body?.handled !== false;

    const reply: any = await QuotationReply.findById(req.params.id);
    if (!reply) return res.status(404).json({ message: 'No such reply' });

    // An employee must not close someone else's reply.
    if ((req as any).user?.role === 'Sales Employee') {
      const ownEid = String((req as any).user?.Eid || '').trim();
      if (!ownEid) return res.status(409).json({ message: STALE_TOKEN });
      if (String(reply.Eid || '') !== ownEid) {
        return res.status(403).json({ message: 'That reply belongs to another employee' });
      }
    }

    reply.handled = handled;
    reply.handledBy = handled ? String((req as any).user?.email || (req as any).user?.Eid || '') : '';
    reply.handledAt = handled ? new Date() : null;
    reply.handledNote = String(req.body?.note || '').slice(0, 500);
    await reply.save();

    return res.status(200).json({
      message: handled
        ? `Reply to ${reply.ReferenceNumber} marked as dealt with`
        : `Reply to ${reply.ReferenceNumber} reopened`,
      id: String(reply._id),
      handled: reply.handled,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not update the reply', error: err?.message });
  }
});

export default router;
