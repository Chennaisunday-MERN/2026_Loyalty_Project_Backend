/**
 * GET /api/notifications
 *
 * The short list of things the signed-in person needs to act on. Scoped by
 * role, so a sales employee never sees another employee's queue - and nobody
 * else sees a sales employee's. An employee's chases and customer replies are
 * theirs alone; a manager gets the manager's queue instead.
 */

const express = require('express');

const { buildNotifications, countActionable, } = require('./build');

const Quatation = require('../../../Model/Quatation.js');
const HeadEnquiry = require('../../../Model/HeadEnquiry.js');
const EmailLeadDraft = require('../../../Model/EmailLeadDraft.js');
const Inventory = require('../../../Model/Inventory.js');
const verifyToken = require('../../../VerifyToken.js');
const CommonTeam = require('../../../Model/CommonTeam.js');
const QuotationReply = require('../../../Model/QuotationReply.js');

const router = express.Router();

/** Statuses that mean "somebody must decide". */
const AWAITING_DECISION = ['quotsreq', 'Editreq'];

router.get('/', verifyToken, async (req, res) => {
  const user = (req ).user || {};
  const role = String(user.role || '');
  const isManager = role === 'md' || role === 'sales head';

  try {
    const data = {};

    if (isManager) {
      const [pendingQuotations, unassigned] = await Promise.all([
        (Quatation )
          .find({ Status: { $in: AWAITING_DECISION } },
                'EnquiryNo ReferenceNumber Eid Status PayableAmount createdAt updatedAt')
          .sort({ updatedAt: -1 }).limit(25).lean(),
        (HeadEnquiry )
          .find({ $or: [{ Eid: null }, { Eid: '' }, { Eid: { $exists: false } }] }, 'EnquiryNo createdAt')
          .sort({ createdAt: -1 }).limit(10).lean(),
      ]);
      data.pendingQuotations = pendingQuotations;
      data.unassigned = unassigned;
    }

    if (role === 'Lead filler') {
      data.pendingDrafts = await (EmailLeadDraft )
        .find({ status: 'draft' }, 'subject from createdAt missingFields')
        .sort({ createdAt: -1 }).limit(25).lean();
    }

    // A sales employee is chased about their own enquiries, and only they are.
    if (role === 'Sales Employee') {
      const own = await (CommonTeam ).findOne({ email: user.email }, 'Eid').lean();
      const eid = own?.Eid;
      if (eid) {
        const mine = await (HeadEnquiry )
          .find({ Eid: eid, Status: 'Enquiry-2stage' }, 'EnquiryNo LeadDetails createdAt')
          .sort({ createdAt: 1 }).limit(25).lean();
        const quoted = new Set(
          (await (Quatation )
            .find({ EnquiryNo: { $in: mine.map((m) => m.EnquiryNo) } }, 'EnquiryNo')
            .lean()).map((q) => q.EnquiryNo),
        );
        data.awaitingQuote = mine.filter((m) => !quoted.has(m.EnquiryNo));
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
        || (await (CommonTeam ).findOne({ email: user.email }, 'Eid').lean())?.Eid;
      // Without an Eid there is no "mine" to scope to. Showing everyone's
      // replies would be worse than showing none, so none it is.
      const filter = { handled: false, Eid: eid || '__no-such-employee__' };
      data.customerReplies = await (QuotationReply )
        .find(filter, 'ReferenceNumber EnquiryNo Eid verdict verdictReason from ambiguous matchHow receivedAt')
        .sort({ receivedAt: -1 }).limit(25).lean();
    }

    if (isManager || role === 'Stock Filler') {
      const products = await (Inventory ).find({}, 'Itemcode Model Inward Outward Current').lean();
      data.outOfStock = products.filter((p) => {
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
  } catch (err) {
    console.error('notifications failed:', err);
    return res.status(500).json({ message: 'Could not load notifications', error: err?.message });
  }
});

module.exports = router;
