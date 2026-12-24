/**
 * The pipeline board.
 *
 * Mounted at /api/pipeline.
 *
 * One query assembles every enquiry with the quotations, purchase orders and
 * invoices raised against it, then board.ts decides which column each belongs
 * in. Everything is fetched in five queries rather than per-card, because a
 * board that issues 114 round trips to render is a board nobody leaves open.
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import HeadEnquiry from '../../../Model/HeadEnquiry.js';
import Quotation from '../../../Model/Quatation.js';
import PO from '../../../Model/PO.js';
import PI from '../../../Model/PI.js';
import CustomerConvert from '../../../Model/Customerconvertion.js';
import CommonTeam from '../../../Model/CommonTeam.js';
import verifyToken from '../../../VerifyToken.js';
import { columnFor, nextAction, groupByOwner, COLUMNS, COLUMN_LABEL, STATUS_FOR_COLUMN } from './board.ts';
import { viewOf } from '../assignment/history.ts';
import type { Column, Evidence } from './board.ts';

const router = express.Router();

const BOARD_ROLES = ['Sales Employee', 'sales head', 'md'];

function requireBoardRole(req: Request, res: Response, next: NextFunction) {
  if (!BOARD_ROLES.includes((req as any).user?.role)) {
    return res.status(403).json({ message: 'You are not allowed to view the pipeline' });
  }
  next();
}

const group = <T>(rows: T[], key: (r: T) => string): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(r);
  }
  return m;
};

/**
 * GET /api/pipeline/board
 *
 * A sales employee sees their own enquiries; a sales head or MD sees everyone's
 * unless they ask for one person with ?eid=.
 */
router.get('/board', verifyToken, requireBoardRole, async (req: Request, res: Response) => {
  try {
    const role = (req as any).user?.role;
    // An employee's scope comes from the token. It used to fall back to
    // ?eid= when the token had none, which it always did - so "show me my
    // enquiries" was decided by the browser, and changing the query parameter
    // showed another employee's board. Managers may still pass ?eid= because
    // seeing one person's board is their job.
    const ownEid = String((req as any).user?.Eid || '').trim();
    if (role === 'Sales Employee' && !ownEid) {
      return res.status(409).json({
        message: 'This sign-in does not identify which employee you are. Please sign out and sign in again.',
      });
    }
    const scopeEid = role === 'Sales Employee' ? ownEid : String(req.query.eid || '');

    const filter: any = {};
    if (scopeEid) filter.Eid = scopeEid;

    const [enquiries, quotations, pos, invoices, conversions, people] = await Promise.all([
      HeadEnquiry.find(filter).select('-DescriptionDetails -__v').lean(),
      Quotation.find({}).select('EnquiryNo ReferenceNumber Status createdAt').lean(),
      PO.find({}).select('poNumber RefQNo createdAt').lean(),
      PI.find({}).select('EnquiryNo referenceNumber totalPayable amountPaid').lean(),
      // A conversion record holds its enquiry numbers in a nested array - one
      // customer document carries every enquiry converted for that customer.
      // Selecting a top-level 'EnquiryNo' returned documents with none, so the
      // converted set was always empty: ~50 genuinely converted enquiries sat
      // in Assigned or Quotation Sent, and the only cards reaching Customer
      // Conversion were the few whose Status happened to say so.
      CustomerConvert.find({}).select('customerconvert.EnquiryNo').lean(),
      CommonTeam.find({}).select('Eid name role -_id').lean(),
    ]);

    const byEnquiryQ = group(quotations as any[], (q: any) => String(q.EnquiryNo || ''));
    const byEnquiryI = group(invoices as any[], (i: any) => String(i.EnquiryNo || ''));
    const convertedSet = new Set(
      (conversions as any[]).flatMap((c: any) =>
        (c.customerconvert || []).map((row: any) => String(row?.EnquiryNo || '')).filter(Boolean),
      ),
    );
    const names = new Map((people as any[]).map((p: any) => [p.Eid, p.name]));
    const roles = new Map((people as any[]).map((p: any) => [p.Eid, p.role]));

    // A purchase order points at a quotation reference, so it reaches the
    // enquiry through the quotation that produced it.
    const posByQuoteRef = group(pos as any[], (p: any) => String(p.RefQNo || ''));

    const cards = (enquiries as any[]).map((e: any) => {
      const qs = byEnquiryQ.get(String(e.EnquiryNo)) || [];
      const purchaseOrders = qs.flatMap((q: any) => posByQuoteRef.get(String(q.ReferenceNumber)) || []);

      const evidence: Evidence = {
        quotations: qs,
        purchaseOrders,
        invoices: byEnquiryI.get(String(e.EnquiryNo)) || [],
        converted: convertedSet.has(String(e.EnquiryNo)),
      };

      const placed = columnFor(e, evidence);
      const touched = e.updatedAt || e.createdAt;

      return {
        EnquiryNo: e.EnquiryNo,
        company: e?.LeadDetails?.companyName || '',
        contact: e?.LeadDetails?.clientName || '',
        mobile: e?.ContactDetails?.MobileNumber || '',
        city: e?.AddressDetails?.City || '',
        priority: e?.LeadDetails?.LeadPriority || 'Low',
        type: e?.LeadDetails?.EnquiryType || '',
        Eid: e.Eid || '',
        owner: names.get(e.Eid) || e.Eid || '',
        // Who holds it and the one-line trail. The full hop-by-hop chain is
        // deliberately not sent: it is only ever read on a single lead's own
        // page, and carrying it on 117 cards doubled the size of this response.
        assignment: (() => {
          const v = viewOf(e, names as any, roles as any);
          return {
            currentEid: v.currentEid,
            currentName: v.currentName,
            currentRole: v.currentRole,
            trail: v.trail,
            inferred: v.inferred,
          };
        })(),
        createdAt: e.createdAt,
        updatedAt: touched,
        column: placed.column,
        derivedColumn: placed.derived,
        movedByHand: placed.manual !== null && placed.manual === placed.column,
        reason: placed.reason,
        nextAction: nextAction(placed.column),
        quotationRefs: qs.map((q: any) => q.ReferenceNumber).filter(Boolean),
        poNumbers: purchaseOrders.map((p: any) => p.poNumber).filter(Boolean),
        invoiceRefs: evidence.invoices!.map((i: any) => i.referenceNumber).filter(Boolean),
      };
    });

    const columns = COLUMNS.map((c) => ({
      key: c,
      label: COLUMN_LABEL[c],
      cards: cards
        .filter((card) => card.column === c)
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
    }));

    // New leads lead, within every grouping. An enquiry nobody has quoted is
     // the one losing value while it sits there.
    const NEW_FIRST = (a: any, b: any) => {
      if ((a.column === 'new') !== (b.column === 'new')) return a.column === 'new' ? -1 : 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    };

    return res.status(200).json({
      scope: scopeEid || 'everyone',
      total: cards.length,
      columns,
      // The same cards seen as workload rather than as a pipeline. A sales
      // head scans for a person, not for a stage.
      byOwner: groupByOwner(cards).map((g) => ({
        ...g,
        cards: [...g.cards].sort(NEW_FIRST),
      })),
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not build the board', error: err?.message });
  }
});

/**
 * PUT /api/pipeline/:EnquiryNo/column
 *
 * Record that a person moved a card. Stored separately from Status so the
 * derived position stays visible, and so a drag can be undone by clearing it.
 */
router.put('/:EnquiryNo/column', verifyToken, requireBoardRole, async (req: Request, res: Response) => {
  try {
    const column = req.body?.column as Column | null;
    if (column !== null && !COLUMNS.includes(column as Column)) {
      return res.status(400).json({ message: `column must be null or one of: ${COLUMNS.join(', ')}` });
    }

    const enquiry: any = await HeadEnquiry.findOne({ EnquiryNo: req.params.EnquiryNo });
    if (!enquiry) return res.status(404).json({ message: 'No enquiry with that number' });

    enquiry.boardColumn = column;

    // Status is what the rest of the system reads - other screens turn
    // 'Enquiry-3stage' into the word "Quotation" - so it has to follow the
    // card. Clearing a manual move used to leave Status wherever the move had
    // put it, so an undone drag left a lead reading as "Quotation" on every
    // other screen with no quotation behind it.
    //
    // So on undo, recompute Status from the evidence rather than leaving it.
    //
    // Only a conversion record - never Status itself - says an enquiry really
    // reached the final stage. Guarding on `Status !== 'Enquiry-4thstage'`
    // looked like it protected a converted deal from being downgraded, but a
    // drag to Customer Conversion or Payment Paid writes that very Status, so
    // the guard then matched the enquiry's own drag and refused to undo it:
    // the card returned to its derived position while Status stayed at the
    // final stage, which made the board derive 'converted' from then on. One
    // drag and back left a quoted lead permanently reading as converted.
    const genuinelyConverted = await CustomerConvert.countDocuments({
      'customerconvert.EnquiryNo': enquiry.EnquiryNo,
    });

    if (genuinelyConverted) {
      // A real conversion outranks the board either way: a card dragged off it
      // is put back by the evidence anyway, so Status must not follow.
      enquiry.Status = STATUS_FOR_COLUMN.converted;
    } else if (column) {
      enquiry.Status = STATUS_FOR_COLUMN[column];
    } else {
      const quoted = await Quotation.countDocuments({ EnquiryNo: enquiry.EnquiryNo });
      enquiry.Status = quoted
        ? STATUS_FOR_COLUMN.quoted
        : (enquiry.Eid ? STATUS_FOR_COLUMN.assigned : STATUS_FOR_COLUMN.new);
    }
    await enquiry.save();

    return res.status(200).json({
      message: column
        ? `${req.params.EnquiryNo} moved to ${COLUMN_LABEL[column]}`
        : `${req.params.EnquiryNo} returned to its derived position`,
      EnquiryNo: enquiry.EnquiryNo,
      boardColumn: enquiry.boardColumn || null,
      Status: enquiry.Status,
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not move the card', error: err?.message });
  }
});

export default router;
