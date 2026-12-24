/**
 * GET /api/notifications
 *
 * The short list of things the signed-in person needs to act on. Scoped by
 * role, so a sales employee never sees another employee's queue - and nobody
 * else sees a sales employee's. An employee's chases and customer replies are
 * theirs alone; a manager gets the manager's queue instead.
 */

import express from 'express';
import type { Request, Response } from 'express';
import { buildNotifications, countActionable, type SourceData } from './build.ts';

import Quatation from '../../../Model/Quatation.js';
import HeadEnquiry from '../../../Model/HeadEnquiry.js';
import EmailLeadDraft from '../../../Model/EmailLeadDraft.js';
import Inventory from '../../../Model/Inventory.js';
import verifyToken from '../../../VerifyToken.js';
import CommonTeam from '../../../Model/CommonTeam.js';
import QuotationReply from '../../../Model/QuotationReply.js';

const router = express.Router();

/** Statuses that mean "somebody must decide". */
const AWAITING_DECISION = ['quotsreq', 'Editreq'];

router.get('/', verifyToken, async (req: Request, res: Response) => {
  const user = (req as any).user || {};
  const role = String(user.role || '');
  const isManager = role === 'md' || role === 'sales head';

  try {
    const data: SourceData = {};

    if (isManager) {
      const [pendingQuotations, unassigned] = await Promise.all([
        (Quatation as any)
          .find({ Status: { $in: AWAITING_DECISION } },
                'EnquiryNo ReferenceNumber Eid Status PayableAmount createdAt updatedAt')
          .sort({ updatedAt: -1 }).limit(25).lean(),
        (HeadEnquiry as any)
          .find({ $or: [{ Eid: null }, { Eid: '' }, { Eid: { $exists: false } }] }, 'EnquiryNo createdAt')
          .sort({ createdAt: -1 }).limit(10).lean(),
      ]);
      data.pendingQuotations = pendingQuotations;
      data.unassigned = unassigned;
    }

    if (role === 'Lead filler') {
      data.pendingDrafts = await (EmailLeadDraft as any)
        .find({ status: 'draft' }, 'subject from createdAt missingFields')
        .sort({ createdAt: -1 }).limit(25).lean();
    }

    // A sales employee is chased about their own enquiries, and only they are.
    if (role === 'Sales Employee') {
      const own = await (CommonTeam as any).findOne({ email: user.email }, 'Eid').lean();
      const eid = own?.Eid;
      if (eid) {
        const mine = await (HeadEnquiry as any)
          .find({ Eid: eid, Status: 'Enquiry-2stage' }, 'EnquiryNo LeadDetails createdAt')
          .sort({ createdAt: 1 }).limit(25).lean();
        const quoted = new Set(
          (await (Quatation as any)
            .find({ EnquiryNo: { $in: mine.map((m: any) => m.EnquiryNo) } }, 'EnquiryNo')
            .lean()).map((q: any) => q.EnquiryNo),
        );
        data.awaitingQuote = mine.filter((m: any) => !quoted.has(m.EnquiryNo));
      }
    }

    /* Customer answers to offers, told only to the employee whose offer it was.

       A manager used to see every open reply here, on the reasoning that a deal
       nobody has picked up is one they cannot chase if they cannot see it. That
       put one employee's customer conversations in another person's bell, so it
       is gone: the Replies screen still lists them all for a manager who goes
       looking, but it no longer arrives unasked.

       Scoped from the token's Eid, with the directory as a fallback. */
    if (role === 'Sales Employee') {
      const eid = String(user.Eid || '').trim()
        || (await (CommonTeam as any).findOne({ email: user.email }, 'Eid').lean())?.Eid;
      // Without an Eid there is no "mine" to scope to. Showing everyone's
      // replies would be worse than showing none, so none it is.
      const filter: Record<string, any> = { handled: false, Eid: eid || '__no-such-employee__' };
      data.customerReplies = await (QuotationReply as any)
        .find(filter, 'ReferenceNumber EnquiryNo Eid verdict verdictReason from ambiguous matchHow receivedAt')
        .sort({ receivedAt: -1 }).limit(25).lean();
    }

    if (isManager || role === 'Stock Filler') {
      const products = await (Inventory as any).find({}, 'Itemcode Model Inward Outward Current').lean();
      data.outOfStock = products.filter((p: any) => {
        const inward = Number(p.Inward);
        const outward = Number(p.Outward);
        const free = Number.isFinite(inward) && Number.isFinite(outward)
          ? inward - outward
          : Number(p.Current);
        return Number.isFinite(free) && free <= 0;
      });
    }

    const items = buildNotifications(role, data);
    return res.status(200).json({ count: countActionable(items), items });
  } catch (err: any) {
    console.error('notifications failed:', err);
    return res.status(500).json({ message: 'Could not load notifications', error: err?.message });
  }
});

export default router;
