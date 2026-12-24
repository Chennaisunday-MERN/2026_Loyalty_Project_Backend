/**
 * The assistant that edits a quotation from a typed instruction.
 *
 * Mounted at /api/assistant.
 *
 * Two steps, always, and they are separate calls on purpose:
 *
 *   POST /quotation/:ReferenceNumber/ask     propose - saves nothing
 *   POST /quotation/:ReferenceNumber/apply   commit  - requires approved:true
 *
 * The apply step re-applies the approved changes to the document as it is on
 * disk right now and recomputes the totals itself. It never accepts a finished
 * document from the client: that would let anything that can reach the API
 * write a quotation with whatever totals it liked, with the assistant as cover.
 *
 * Same shape as the payment reminders - draft, a person reads it, then send -
 * because it is the same problem: a machine proposing something with money in
 * it, and a person carrying the responsibility for it.
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import Quotation from '../../../Model/Quatation.js';
import verifyToken from '../../../VerifyToken.js';
import { interpret } from './interpret.ts';
import { applyChanges, describe } from './changes.ts';
import type { Change } from './changes.ts';

const router = express.Router();

const EDIT_ROLES = ['Sales Employee', 'sales head', 'md'];

function requireEditRole(req: Request, res: Response, next: NextFunction) {
  if (!EDIT_ROLES.includes((req as any).user?.role)) {
    return res.status(403).json({ message: 'You are not allowed to edit quotations' });
  }
  next();
}

/** The quotation, if this person is allowed to touch it. */
async function load(req: Request, res: Response): Promise<any | null> {
  const quotation: any = await Quotation.findOne({ ReferenceNumber: req.params.ReferenceNumber });
  if (!quotation) {
    res.status(404).json({ message: 'No quotation with that reference' });
    return null;
  }
  // An employee edits their own offers; a manager edits anyone's.
  //
  // The Eid comes from the token. A session issued before the login payload
  // carried it cannot say who the employee is, and comparing against an empty
  // string would refuse every quotation as "another employee's" - so that
  // case is reported as a stale sign-in rather than as a permission problem
  // the employee cannot do anything about.
  if ((req as any).user?.role === 'Sales Employee') {
    const ownEid = String((req as any).user?.Eid || '').trim();
    if (!ownEid) {
      res.status(409).json({
        message: 'This sign-in does not identify which employee you are. Please sign out and sign in again.',
      });
      return null;
    }
    if (String(quotation.Eid || '') !== ownEid) {
      res.status(403).json({ message: 'That quotation belongs to another employee' });
      return null;
    }
  }
  return quotation;
}

/**
 * A quotation already sent to the customer can still be edited - a revision is
 * a normal thing - but the employee has to be told, because the customer is
 * holding a PDF that no longer matches and only a re-send fixes that.
 */
const dispatchWarning = (q: any): string | null => {
  const sent = (q.dispatches || []).filter((d: any) => d?.sentAt);
  if (!sent.length) return null;
  const last = sent.map((d: any) => new Date(d.sentAt).getTime()).sort((a: number, b: number) => b - a)[0];
  return `This offer was already sent to the customer on ${new Date(last).toLocaleDateString('en-IN')}`
    + ' - they are holding the old figures until you send it again.';
};

/**
 * POST /quotation/:ReferenceNumber/ask   { message }
 *
 * Returns what would change, and nothing else. Safe to call repeatedly.
 */
router.post('/quotation/:ReferenceNumber/ask', verifyToken, requireEditRole, async (req: Request, res: Response) => {
  try {
    const quotation = await load(req, res);
    if (!quotation) return undefined;

    const plain = quotation.toObject();
    const understood = await interpret({ message: String(req.body?.message || ''), quotation: plain });

    if (understood.error) {
      return res.status(understood.error.startsWith('Say what') ? 400 : 503)
        .json({ message: understood.error });
    }

    // Validate and apply against a copy, so the employee sees the real effect
    // - including anything the assistant asked for that is not permitted.
    const proposal = applyChanges(plain, understood.changes);

    return res.status(200).json({
      ReferenceNumber: quotation.ReferenceNumber,
      reply: understood.reply,
      // Echoed so the apply step can be given back exactly what was shown.
      changes: understood.changes,
      applied: proposal.applied,
      rejected: proposal.rejected,
      totals: proposal.totals,
      summary: describe(proposal),
      // The proposal is against this version; apply refuses if it has moved.
      basedOn: quotation.updatedAt,
      warning: dispatchWarning(quotation),
      nothingToDo: proposal.applied.length === 0,
      provider: understood.provider,
      model: understood.model,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read the request', error: err?.message });
  }
});

/**
 * POST /quotation/:ReferenceNumber/apply   { changes, approved, basedOn }
 *
 * Commit the changes the employee approved.
 */
router.post('/quotation/:ReferenceNumber/apply', verifyToken, requireEditRole, async (req: Request, res: Response) => {
  try {
    if (req.body?.approved !== true) {
      return res.status(400).json({ message: 'Changes can only be applied once they have been approved' });
    }

    const changes: Change[] = Array.isArray(req.body?.changes) ? req.body.changes : [];
    if (!changes.length) {
      return res.status(400).json({ message: 'No changes were given to apply' });
    }

    const quotation = await load(req, res);
    if (!quotation) return undefined;

    // Someone else may have edited it between the proposal and the approval.
    // Writing anyway would silently undo their work, and the employee would be
    // approving a before-and-after that is no longer true.
    if (req.body?.basedOn && new Date(req.body.basedOn).getTime() !== new Date(quotation.updatedAt).getTime()) {
      return res.status(409).json({
        message: 'This quotation changed after the proposal was made - ask again so you are approving the current figures',
        basedOn: req.body.basedOn,
        current: quotation.updatedAt,
      });
    }

    // Re-applied server-side rather than trusting a document from the client.
    const proposal = applyChanges(quotation.toObject(), changes);

    if (!proposal.applied.length) {
      return res.status(400).json({
        message: 'None of those changes could be applied',
        rejected: proposal.rejected,
      });
    }

    // Only the fields the whitelist allows are written back. Assigning the
    // whole proposed document would let an unexpected key through whatever
    // changes.ts decided, which is the one thing the whitelist is for.
    for (const field of ['Paymentdue', 'validity', 'Warranty', 'Delivery', 'Gst', 'Freight', 'Discount', 'discount']) {
      if (proposal.next[field] !== undefined) quotation[field] = proposal.next[field];
    }
    quotation.products = proposal.next.products;
    quotation.PayableAmount = proposal.next.PayableAmount;

    await quotation.save();

    return res.status(200).json({
      message: `${proposal.applied.length} change${proposal.applied.length === 1 ? '' : 's'} applied to ${quotation.ReferenceNumber}`,
      ReferenceNumber: quotation.ReferenceNumber,
      applied: proposal.applied,
      rejected: proposal.rejected,
      totals: proposal.totals,
      summary: describe(proposal),
      PayableAmount: quotation.PayableAmount,
      updatedAt: quotation.updatedAt,
      warning: dispatchWarning(quotation),
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not apply the changes', error: err?.message });
  }
});

export default router;
