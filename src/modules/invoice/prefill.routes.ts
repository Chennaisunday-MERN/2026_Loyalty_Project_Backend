/**
 * GET /api-invoice/prefill/:EnquiryNo
 *
 * Everything the proforma invoice screen needs, taken from the quotation that
 * preceded it. Mounted alongside the existing /api-invoice router.
 */

import express from 'express';
import type { Request, Response } from 'express';
import { buildPrefill } from './prefill.ts';

import Quatation from '../../../Model/Quatation.js';
import HeadEnquiry from '../../../Model/HeadEnquiry.js';
import Customerconvertion from '../../../Model/Customerconvertion.js';
import verifyToken from '../../../VerifyToken.js';

const router = express.Router();

router.get('/prefill/:EnquiryNo', verifyToken, async (req: Request, res: Response) => {
  const enquiryNo = String(req.params.EnquiryNo || '').trim();
  if (!enquiryNo) return res.status(400).json({ message: 'EnquiryNo is required' });

  try {
    // Prefer an approved quotation; fall back to the most recent of any status
    // so a proforma can still be started from a draft.
    const [approved, latest, enquiry, conversion] = await Promise.all([
      (Quatation as any)
        .findOne({ EnquiryNo: enquiryNo, Status: { $in: ['quotsaccess', 'Editaccess'] } })
        .sort({ updatedAt: -1 })
        .lean(),
      (Quatation as any).findOne({ EnquiryNo: enquiryNo }).sort({ updatedAt: -1 }).lean(),
      (HeadEnquiry as any).findOne({ EnquiryNo: enquiryNo }).lean(),
      (Customerconvertion as any).findOne({ 'customerconvert.EnquiryNo': enquiryNo }).lean(),
    ]);

    const quotation = approved || latest;
    const prefill = buildPrefill({ enquiryNo, quotation, enquiry, conversion });

    if (quotation && !approved) {
      prefill.warnings.unshift(
        `Using quotation ${quotation.ReferenceNumber || ''} with status "${quotation.Status}" — it has not been approved yet`,
      );
    }

    return res.status(200).json({ prefill });
  } catch (err: any) {
    console.error('invoice prefill failed:', err);
    return res
      .status(500)
      .json({ message: 'Could not build the proforma from the quotation', error: err?.message });
  }
});

export default router;
