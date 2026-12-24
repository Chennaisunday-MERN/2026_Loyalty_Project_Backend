/**
 * Availability API. Mounted at /api/availability.
 *
 *   POST /check              analyse an arbitrary list of requested lines
 *   GET  /draft/:id          analyse an email lead draft
 *   GET  /enquiry/:EnquiryNo analyse an enquiry via its latest quotation
 */

import express from 'express';
import type { Request, Response } from 'express';
import { analyseEnquiry, type RequestedLine } from './availability.ts';
import type { CatalogueProduct } from './match.ts';

import Inventory from '../../../Model/Inventory.js';
import PO from '../../../Model/PO.js';
import EmailLeadDraft from '../../../Model/EmailLeadDraft.js';
import Quatation from '../../../Model/Quatation.js';
import verifyToken from '../../../VerifyToken.js';

const router = express.Router();

/** The catalogue and open orders are small; read them once per request. */
async function loadContext(): Promise<{ catalogue: CatalogueProduct[]; purchaseOrders: any[] }> {
  const [catalogue, purchaseOrders] = await Promise.all([
    (Inventory as any).find({}).lean(),
    (PO as any).find({}, 'poNumber SupplierName deliveryTerms rows createdAt').lean(),
  ]);
  return { catalogue, purchaseOrders };
}

function readLines(body: any): RequestedLine[] {
  if (!Array.isArray(body?.items)) return [];
  return body.items
    .map((i: any) => ({
      text: String(i?.text ?? i ?? '').trim(),
      quantity: i?.quantity == null ? null : Number(i.quantity),
      source: String(i?.source ?? ''),
    }))
    .filter((i: RequestedLine) => i.text);
}

router.post('/check', verifyToken, async (req: Request, res: Response) => {
  try {
    const items = readLines(req.body);
    if (!items.length) {
      return res.status(400).json({ message: 'Provide items: [{ text, quantity }]' });
    }
    const { catalogue, purchaseOrders } = await loadContext();
    if (!catalogue.length) {
      return res.status(200).json({
        message: 'The product catalogue is empty, so availability cannot be determined.',
        catalogueEmpty: true,
        analysis: analyseEnquiry(items, [], []),
      });
    }
    return res.status(200).json({ analysis: analyseEnquiry(items, catalogue, purchaseOrders) });
  } catch (err: any) {
    console.error('availability/check failed:', err);
    return res.status(500).json({ message: 'Could not run the availability check', error: err?.message });
  }
});

router.get('/draft/:id', verifyToken, async (req: Request, res: Response) => {
  try {
    const draft = await (EmailLeadDraft as any).findById(req.params.id).lean();
    if (!draft) return res.status(404).json({ message: 'Draft not found' });

    const items: RequestedLine[] = (draft.requestedItems || []).map((i: any) => ({
      text: String(i.text || ''),
      quantity: i.quantity ?? null,
      source: String(i.source || ''),
    }));

    const { catalogue, purchaseOrders } = await loadContext();
    return res.status(200).json({
      draftId: draft._id,
      subject: draft.subject,
      from: draft.from,
      catalogueEmpty: catalogue.length === 0,
      analysis: analyseEnquiry(items, catalogue, purchaseOrders),
    });
  } catch (err: any) {
    console.error('availability/draft failed:', err);
    return res.status(500).json({ message: 'Could not analyse the draft', error: err?.message });
  }
});

router.get('/enquiry/:EnquiryNo', verifyToken, async (req: Request, res: Response) => {
  try {
    const quote = await (Quatation as any)
      .findOne({ EnquiryNo: req.params.EnquiryNo })
      .sort({ updatedAt: -1 })
      .lean();

    if (!quote) {
      return res.status(200).json({
        EnquiryNo: req.params.EnquiryNo,
        message: 'No quotation exists for this enquiry yet, so there are no line items to check.',
        analysis: analyseEnquiry([], [], []),
      });
    }

    const items: RequestedLine[] = (quote.products || []).map((p: any) => ({
      text: [p.UnitDescription, p.Description].filter(Boolean).join(' ').trim(),
      quantity: Number(p.Quantity) || null,
      source: 'quotation',
    }));

    const { catalogue, purchaseOrders } = await loadContext();
    return res.status(200).json({
      EnquiryNo: req.params.EnquiryNo,
      referenceNumber: quote.ReferenceNumber,
      catalogueEmpty: catalogue.length === 0,
      analysis: analyseEnquiry(items, catalogue, purchaseOrders),
    });
  } catch (err: any) {
    console.error('availability/enquiry failed:', err);
    return res.status(500).json({ message: 'Could not analyse the enquiry', error: err?.message });
  }
});

export default router;
