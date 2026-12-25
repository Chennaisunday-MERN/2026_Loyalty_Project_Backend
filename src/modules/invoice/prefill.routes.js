/**
 * GET /api-invoice/prefill/:EnquiryNo
 *
 * Everything the proforma invoice screen needs, taken from the quotation that
 * preceded it. Mounted alongside the existing /api-invoice router.
 */

const express = require('express');

const { buildPrefill } = require('./prefill');

const Quatation = require('../../../Model/Quatation.js');
const HeadEnquiry = require('../../../Model/HeadEnquiry.js');
const Customerconvertion = require('../../../Model/Customerconvertion.js');
const verifyToken = require('../../../VerifyToken.js');

const router = express.Router();

router.get('/prefill/:EnquiryNo', verifyToken, async (req, res) => {
  const enquiryNo = String(req.params.EnquiryNo || '').trim();
  if (!enquiryNo) return res.status(400).json({ message: 'EnquiryNo is required' });

  try {
    // Prefer an approved quotation; fall back to the most recent of any status
    // so a proforma can still be started from a draft.
    const [approved, latest, enquiry, conversion] = await Promise.all([
      (Quatation )
        .findOne({ EnquiryNo: enquiryNo, Status: { $in: ['quotsaccess', 'Editaccess'] } })
        .sort({ updatedAt: -1 })
        .lean(),
      (Quatation ).findOne({ EnquiryNo: enquiryNo }).sort({ updatedAt: -1 }).lean(),
      (HeadEnquiry ).findOne({ EnquiryNo: enquiryNo }).lean(),
      (Customerconvertion ).findOne({ 'customerconvert.EnquiryNo': enquiryNo }).lean(),
    ]);

    const quotation = approved || latest;
    const prefill = buildPrefill({ enquiryNo, quotation, enquiry, conversion });

    if (quotation && !approved) {
      prefill.warnings.unshift(
        `Using quotation ${quotation.ReferenceNumber || ''} with status "${quotation.Status}" — it has not been approved yet`,
      );
    }

    return res.status(200).json({ prefill });
  } catch (err) {
    console.error('invoice prefill failed:', err);
    return res
      .status(500)
      .json({ message: 'Could not build the proforma from the quotation', error: err?.message });
  }
});

module.exports = router;
