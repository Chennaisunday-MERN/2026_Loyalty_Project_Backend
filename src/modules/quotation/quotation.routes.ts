/**
 * Quotation prefill.
 *
 * Mounted at /api-quotation (alongside the existing send-pdf route).
 *
 * One endpoint, one job: given an enquiry number, return the quotation rows
 * already priced from the inventory, plus the list of things a person still
 * has to decide. It saves nothing - the employee edits and saves through the
 * existing quotation screen, because this is a head start, not a decision.
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import HeadEnquiry from '../../../Model/HeadEnquiry.js';
import Inventory from '../../../Model/Inventory.js';
import EmailLeadDraft from '../../../Model/EmailLeadDraft.js';
import verifyToken from '../../../VerifyToken.js';
import { prefillQuotation } from './prefill.ts';
import type { RequestedItem } from './prefill.ts';

const router = express.Router();

const QUOTE_ROLES = ['Sales Employee', 'sales head', 'md'];

function requireQuoteRole(req: Request, res: Response, next: NextFunction) {
  const role = (req as any).user?.role;
  if (!QUOTE_ROLES.includes(role)) {
    return res.status(403).json({ message: 'You are not allowed to raise quotations' });
  }
  next();
}

/**
 * What the customer asked for.
 *
 * An enquiry that came in by email already has structured line items on its
 * draft, each quoting the text it was read from. One typed in by hand has only
 * the free-text description, so that becomes a single line for the employee to
 * split - better than returning nothing and sending them back to the email.
 */
async function requestedItemsFor(enquiry: any): Promise<{ items: RequestedItem[]; from: string }> {
  const draft: any = await EmailLeadDraft
    .findOne({ createdEnquiryNo: enquiry.EnquiryNo })
    .select('requestedItems')
    .lean();

  if (draft?.requestedItems?.length) {
    return {
      items: draft.requestedItems.map((i: any) => ({
        text: String(i.text || ''),
        quantity: i.quantity ?? null,
        source: String(i.source || ''),
      })),
      from: 'the original email',
    };
  }

  const description = String(enquiry?.DescriptionDetails || '').trim();
  if (description) {
    return { items: [{ text: description, quantity: null }], from: 'the enquiry description' };
  }
  return { items: [], from: 'nothing - the enquiry lists no items' };
}

/**
 * GET /api-quotation/prefill/:EnquiryNo
 *
 * Everything the quotation screen needs to open filled in.
 */
router.get('/prefill/:EnquiryNo', verifyToken, requireQuoteRole, async (req: Request, res: Response) => {
  try {
    const enquiry: any = await HeadEnquiry.findOne({ EnquiryNo: req.params.EnquiryNo }).lean();
    if (!enquiry) {
      return res.status(404).json({ message: 'No enquiry with that number' });
    }

    const [{ items, from }, catalogue] = await Promise.all([
      requestedItemsFor(enquiry),
      Inventory.find({}).lean(),
    ]);

    const prefill = prefillQuotation(items, catalogue as any);

    return res.status(200).json({
      EnquiryNo: enquiry.EnquiryNo,
      itemsReadFrom: from,
      // The customer block, so the employee retypes none of it.
      customer: {
        companyName: enquiry?.LeadDetails?.companyName || '',
        clientName: enquiry?.LeadDetails?.clientName || '',
        Department: enquiry?.LeadDetails?.Department || '',
        MobileNumber: enquiry?.ContactDetails?.MobileNumber || '',
        PrimaryMail: enquiry?.ContactDetails?.PrimaryMail || '',
        Address: enquiry?.AddressDetails?.Address || '',
        City: enquiry?.AddressDetails?.City || '',
        State: enquiry?.AddressDetails?.State || '',
        PostalCode: enquiry?.AddressDetails?.PostalCode || '',
      },
      assignedTo: enquiry.Eid || '',
      rows: prefill.rows,
      subtotal: prefill.subtotal,
      unmatched: prefill.unmatched,
      // Shown to the employee before they send anything priced.
      needsReview: prefill.needsReview,
      note: 'Prices come from the inventory. Discount, freight and GST are yours to set.',
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not prefill the quotation', error: err?.message });
  }
});

export default router;
