/**
 * Purchase order prefill.
 *
 * Mounted at /api-purchaseorder.
 *
 * Given a quotation reference, work out what actually has to be bought to
 * honour it, and hand that to the PO screen. Saves nothing - the buyer edits
 * supplier, prices and terms, then saves through the existing PO route.
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import Quotation from '../../../Model/Quatation.js';
import Inventory from '../../../Model/Inventory.js';
import PO from '../../../Model/PO.js';
import HeadEnquiry from '../../../Model/HeadEnquiry.js';
import CustomerConvert from '../../../Model/Customerconvertion.js';
import verifyToken from '../../../VerifyToken.js';
import { prefillPurchaseOrder } from './prefill.ts';

const router = express.Router();

const BUY_ROLES = ['Sales Employee', 'sales head', 'md', 'Inventory Manager'];

function requireBuyRole(req: Request, res: Response, next: NextFunction) {
  if (!BUY_ROLES.includes((req as any).user?.role)) {
    return res.status(403).json({ message: 'You are not allowed to raise purchase orders' });
  }
  next();
}

/**
 * GET /api-purchaseorder/prefill/:ReferenceNumber
 *
 * ?all=true orders every quoted line regardless of stock, for the case where
 * a customer order is being bought in specially rather than served from shelf.
 */
router.get('/prefill/:ReferenceNumber', verifyToken, requireBuyRole, async (req: Request, res: Response) => {
  try {
    const quotation: any = await Quotation
      .findOne({ ReferenceNumber: req.params.ReferenceNumber })
      .lean();

    if (!quotation) {
      return res.status(404).json({ message: 'No quotation with that reference' });
    }

    /* Who the goods are for.
     *
     * A purchase order is addressed to a supplier, so the supplier's name,
     * GSTIN and address are the PO's own fields. But the buyer still needs to
     * know which customer order it serves and where it ships, and that lives
     * on the enquiry - the quotation only carries a link to it. Re-typing it
     * from the enquiry screen is where the wrong delivery address comes from,
     * so it is carried through: enquiry -> quotation -> purchase order.
     *
     * GSTIN is not captured on an enquiry at all; it is recorded when the
     * customer is converted. Read from there when it exists and left blank
     * otherwise, rather than invented.
     */
    const [catalogue, openPOs, enquiry, converted] = await Promise.all([
      Inventory.find({}).lean(),
      // Only orders that could still cover a shortfall. A PO already received
      // has become stock, and counting it twice would under-order.
      PO.find({}).select('poNumber rows').lean(),
      quotation.EnquiryNo
        ? HeadEnquiry.findOne({ EnquiryNo: quotation.EnquiryNo })
            .select('EnquiryNo LeadDetails ContactDetails AddressDetails').lean()
        : null,
      quotation.EnquiryNo
        ? CustomerConvert.findOne({ 'customerconvert.EnquiryNo': quotation.EnquiryNo })
            .select('GSTNnumber PANnumber companyName customerconvert.EnquiryNo').lean()
        : null,
    ]);

    const lines = (quotation.products || []) as any[];
    // ?include=all puts every quoted line on the order, including those stock
    // covers and those the catalogue does not recognise, for the buyer to trim.
    const includeAll = String(req.query.include) === 'all';
    const prefill = prefillPurchaseOrder(
      lines,
      catalogue as any,
      String(req.query.all) === 'true' ? [] : (openPOs as any),
      { includeAll },
    );

    // Asked to buy everything, so stock is ignored and the quoted quantity stands.
    if (String(req.query.all) === 'true') {
      for (const row of prefill.rows) row.quantity = row.quoted;
      prefill.subtotal = Math.round(
        prefill.rows.reduce((sum, r) => sum + r.unitPrice * r.quantity, 0) * 100,
      ) / 100;
      for (const row of prefill.rows) {
        row.amount = Math.round(row.unitPrice * row.quantity * 100) / 100;
      }
    }

    const e: any = enquiry || {};
    const customer = {
      EnquiryNo: quotation.EnquiryNo || '',
      companyName: e?.LeadDetails?.companyName || '',
      clientName: e?.LeadDetails?.clientName || '',
      MobileNumber: e?.ContactDetails?.MobileNumber || '',
      PrimaryMail: e?.ContactDetails?.PrimaryMail || '',
      Address: e?.AddressDetails?.Address || '',
      City: e?.AddressDetails?.City || '',
      State: e?.AddressDetails?.State || '',
      PostalCode: e?.AddressDetails?.PostalCode || '',
      // Blank unless the customer has actually been converted - an invented
      // GSTIN on a tax document is worse than an empty field.
      GSTIN: (converted as any)?.GSTNnumber || '',
      PAN: (converted as any)?.PANnumber || '',
    };

    return res.status(200).json({
      ReferenceNumber: quotation.ReferenceNumber,
      EnquiryNo: quotation.EnquiryNo,
      // Carried from the enquiry so the buyer never retypes a delivery address.
      customer,
      includeAll,
      QDate: quotation.createdAt,
      // Terms the quotation already committed to, so the PO starts consistent
      // with what the customer was promised.
      deliveryTerms: quotation.Delivery || '',
      warrantyTerms: quotation.Warranty || '',
      paymentTerms: quotation.Paymentdue || '',
      rows: prefill.rows,
      subtotal: prefill.subtotal,
      skipped: prefill.skipped,
      needsReview: prefill.needsReview,
      // "Nothing to buy" and "nothing recognised" look identical on screen and
      // mean opposite things, so they are never reported with the same words.
      note: prefill.rows.length
        ? 'Quantities are the shortfall against stock and open orders. Prices are from the inventory - replace them with the supplier quote.'
        : prefill.skipped.some((x) => /no catalogue match/i.test(x.reason))
          ? 'No quoted line matched the catalogue, so nothing could be worked out. Add what needs buying by hand.'
          : 'Nothing needs buying: every quoted line is covered by stock or an existing order.',
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not prefill the purchase order', error: err?.message });
  }
});

export default router;
