const express = require("express");
const verifytoken = require('../VerifyToken');
const Purchase = require('../Model/PO');
const router = express.Router();
const mongoose = require('mongoose');
const { requireRole, PURCHASING } = require('./_requireRole');
const multer = require('multer');
const { mailTransport, mailFrom, mailConfigured } = require('../src/modules/mail/transport.ts');

// The PDF is held in memory and attached directly - a purchase order does not
// need to exist on the server's filesystem to be sent, and a file written
// there is one more thing to lose on a redeploy.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

const isValidEmail = (value) =>
  typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

// Next PO number for a financial year, derived from the highest number already
// issued rather than from the document count (which goes backwards on delete).
async function nextPoNumber(financialYear) {
  // Includes cancelled orders: their numbers are spent and must not be reissued.
  const existing = await Purchase.find({ financialYear }, 'poNumber')
    .setOptions({ includeCancelled: true }).lean();
  let highest = 0;
  for (const { poNumber } of existing) {
    const issued = parseInt(String(poNumber || '').split('/').pop(), 10);
    if (!Number.isNaN(issued)) highest = Math.max(highest, issued);
  }
  return `LAP/PO/${financialYear}/${(highest + 1).toString().padStart(3, '0')}`;
}

// One supplier number per supplier. Reuse the existing SuppNO when this
// supplier has been ordered from before, so the supplier list stays unique.
async function resolveSupplierNumber(SupplierName, GSTIN) {
  const existing = await Purchase.findOne({ SupplierName, GSTIN }, 'SuppNO').lean();
  if (existing && existing.SuppNO) return existing.SuppNO;
  const randomId = Math.floor(Math.random() * 1000000);
  return `SUP-${randomId.toString().padStart(5, '0')}`;
}

router.post('/create-PO', verifytoken, async (req, res) => {
  try {
    const {
      Eid,
      deliveryTerms,
      LP,
      discount,
      warrantyTerms,
      paymentTerms,
      rows,
      payableAmount,
      totalAmount,
      gst,
      gstAmount,
      financialYear,
      Address,
      SupplierName,
      RefQNo,
      QDate,
      GSTIN,
    } = req.body;

    console.log("➡️ Incoming PO data:", req.body);

    if ( !Eid || !deliveryTerms || !warrantyTerms || !paymentTerms || !rows || !payableAmount || !financialYear) {
      return res.status(400).json({ error: 'Missing required purchase order details.' });
    }

    for (let i = 0; i < rows.length; i++) {
      const { hsnCode, unitDescription, uom, quantity, unitPrice, amount } = rows[i];
      if (!hsnCode || !unitDescription || !uom || quantity <= 0 || unitPrice <= 0 || amount <= 0) {
        return res.status(400).json({ error: `Invalid or missing product details in row ${i + 1}` });
      }
    }

    if (gst < 0 || totalAmount <= 0 || gstAmount < 0) {
      return res.status(400).json({ error: 'Invalid GST or amount details.' });
    }

    const poNumber = await nextPoNumber(financialYear);
    const suppno = await resolveSupplierNumber(SupplierName, GSTIN);

    const newPO = new Purchase({
      poNumber,
      Eid,
      LP,
      discount,
      deliveryTerms,
      warrantyTerms,
      paymentTerms,
      rows,
      payableAmount,
      totalAmount,
      gst,
      gstAmount,
      financialYear,
      Address,
      SupplierName,
      SuppNO:suppno,
      RefQNo,
      QDate,
      GSTIN,
    });

    await newPO.save();

    return res.status(201).json({
      message: 'Purchase order created successfully.',
      poNumber,
    });

  } catch (error) {
    console.error("Error creating PO:", error);
    return res.status(500).json({ error: 'Server error while creating the purchase order.' });
  }
});

router.get('/POGetOne/:Eid', verifytoken, async (req, res) => {
  try {
    const { Eid } = req.params;
    console.log("🔍 Fetching latest PO for Eid:", Eid);

    const purchaseOrder = await Purchase.findOne({ Eid })
      .sort({ createdAt: -1 }); // Get the latest one

    if (!purchaseOrder) {
      return res.status(404).json({ error: 'Purchase Order not found for the provided Eid.' });
    }

    return res.status(200).json(purchaseOrder);
  } catch (error) {
    console.error("❌ Error fetching PO:", error);
    return res.status(500).json({ error: 'Server error while fetching the purchase order.' });
  }
});


router.get('/getPO', verifytoken, async (req, res) => {
  try {
    console.log("Fetching all POs");

    const purchaseOrders = await Purchase.find().sort({ createdAt: -1 }); // Ensure createdAt exists in schema

    return res.status(200).json(purchaseOrders);
  } catch (error) {
    console.error("Error fetching all POs:", error);
    return res.status(500).json({ error: 'Server error while retrieving purchase orders.' });
  }
});
router.get('/POGetAllSuppier', verifytoken, async (req, res) => {
  try {
    const suppliers = await Purchase.aggregate([
      {
        $group: {
          _id: "$SuppNO", // group by SuppNO
          SupplierName: { $first: "$SupplierName" },
          GSTIN: { $first: "$GSTIN" },
          SuppNO: { $first: "$SuppNO" } // ensure it's returned explicitly
        }
      },
      {
        $project: {
          _id: 0, // remove MongoDB’s internal _id
          SupplierName: 1,
          GSTIN: 1,
          SuppNO: 1
        }
      }
    ]);

    if (!suppliers.length) {
      return res.status(200).json([]);
    }

    return res.status(200).json(suppliers);
  } catch (error) {
    console.error("❌ Error fetching unique suppliers:", error);
    return res.status(500).json({ error: 'Server error while fetching suppliers.' });
  }
});


router.get('/POGetAllSuppPO/:SuppNO', verifytoken, async (req, res) => {
  const { SuppNO } = req.params;
  try {
    const purchaseOrders = await Purchase.find({ SuppNO }, 'poNumber createdAt');

    if (!purchaseOrders.length) {
      return res.status(200).json([]);
    }

    return res.status(200).json(purchaseOrders);
  } catch (error) {
    console.error("❌ Error fetching PO:", error);
    return res.status(500).json({ error: 'Server error while fetching purchase orders.' });
  }
});

router.get('/POGetAllPOfull', verifytoken, async (req, res) => {
  const { poNumber } = req.query;
  try {
    const purchaseOrder = await Purchase.findOne({ poNumber });
    if (!purchaseOrder) {
      return res.status(404).json({ error: 'Purchase Order not found.' });
    }
    return res.status(200).json(purchaseOrder);
  } catch (error) {
    console.error("❌ Error fetching PO:", error);
    return res.status(500).json({ error: 'Server error while fetching the purchase order.' });
  }
});




router.put('/updatePO', verifytoken, async (req, res) => {
  try {
    const { poNumber } = req.query;

    if (!poNumber) {
      return res.status(400).json({ message: "poNumber is required in query params" });
    }

    const existingPO = await Purchase.findOne({ poNumber });

    if (!existingPO) {
      return res.status(404).json({ message: "Purchase Order not found" });
    }

    const updateFields = req.body;

    if (updateFields.rows && !Array.isArray(updateFields.rows)) {
      return res.status(400).json({ error: "Rows must be an array." });
    }

    const editedPoNumber = updateFields.poNumber;

    if (!editedPoNumber) {
      return res.status(400).json({ message: "Updated poNumber is required in request body" });
    }

    // Clone and assign a new ID
    const clonedPO = {
      ...existingPO.toObject(),
      ...updateFields,
      _id: new mongoose.Types.ObjectId(), // Assign new unique _id
      poNumber: editedPoNumber,
      originalPoNumber: poNumber
    };
    delete clonedPO.createdAt;
    delete clonedPO.updatedAt;

    const newPO = new Purchase(clonedPO);
    const savedPO = await newPO.save();

    return res.status(201).json({
      message: "New PO created with updated poNumber",
      newPoNumber: editedPoNumber,
      data: savedPO
    });

  } catch (error) {
    console.error("❌ Error updating PO:", error);
    return res.status(500).json({ error: 'Server error while updating purchase order.' });
  }
});

router.get('/PONumberbased', verifytoken, async (req, res) => {
  try {
    const { poNumber } = req.query;
    console.log("🔍 Fetching latest PO for poNumber:", poNumber);

    const purchaseOrder = await Purchase.findOne({ poNumber })
      .sort({ createdAt: -1 }); // Get the latest one

    if (!purchaseOrder) {
      return res.status(404).json({ error: 'Purchase Order not found for the provided poNumber.' });
    }

    return res.status(200).json(purchaseOrder);
  } catch (error) {
    console.error("❌ Error fetching PO:", error);
    return res.status(500).json({ error: 'Server error while fetching the purchase order.' });
  }
});

/**
 * POST /api-purchaseorder/send-pdf
 *
 * Mail a purchase order to the supplier.
 *
 * Body (multipart/form-data):
 *   pdf       the rendered purchase order (file)
 *   email     the supplier's address
 *   poNumber  which order this is, so the send can be recorded against it
 *   subject / message  optional overrides
 *
 * Role-guarded for the same reason the quotation sender is: this sends mail
 * from the company address to a caller-supplied recipient with a 15MB
 * attachment. Unauthenticated, that is an open mail relay on your own domain.
 *
 * A PO commits the company to spending money, so unlike the quotation mail the
 * supplier's address is not taken on trust from the form alone - when the order
 * records a supplier email, a different recipient has to be deliberate, and the
 * response says which address it actually went to.
 */
router.post('/send-pdf', verifytoken, requireRole(PURCHASING), upload.single('pdf'), async (req, res) => {
  try {
    const { email, subject, message, poNumber } = req.body;

    if (!isValidEmail(email)) {
      return res.status(400).json({ message: 'A valid supplier email is required.' });
    }
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return res.status(400).json({ message: 'The purchase order PDF is missing.' });
    }
    if (!mailConfigured()) {
      return res.status(503).json({
        message: 'Outbound mail is not configured on the server (REQUESTEMAIL / REQUESTPASSWORD).',
      });
    }

    // Read the order so the mail can name it and the send can be recorded.
    // A PO number that does not exist is refused rather than sent blind: an
    // order the system cannot find is one nobody can chase afterwards.
    const po = poNumber ? await Purchase.findOne({ poNumber }) : null;
    if (poNumber && !po) {
      return res.status(404).json({ message: `No purchase order numbered ${poNumber}.` });
    }

    const filename = req.file.originalname || `purchase_order_${poNumber || 'PO'}.pdf`;
    const mail = {
      from: mailFrom(),
      to: email.trim(),
      subject: subject || `Purchase Order${poNumber ? ` - ${poNumber}` : ''} | Loyalty Automation Pvt. Ltd.`,
      text: message || [
        'Dear Sir/Madam,',
        '',
        `Please find attached our purchase order${poNumber ? ` ${poNumber}` : ''}.`,
        po && po.deliveryTerms ? `Delivery: ${po.deliveryTerms}` : '',
        po && po.paymentTerms ? `Payment terms: ${po.paymentTerms}` : '',
        '',
        'Kindly acknowledge receipt and confirm the delivery schedule.',
        '',
        'Regards,',
        'Loyalty Automation Pvt. Ltd.',
        'No. 27/1, Vaigai Colony 2nd Street, 12th Avenue, Ashok Nagar, Chennai-83.',
        'Ph: 044 43838063, 9551687011',
      ].filter(Boolean).join('\n'),
      attachments: [{ filename, content: req.file.buffer, contentType: 'application/pdf' }],
    };

    await mailTransport().sendMail(mail);

    // Recorded after the send and never allowed to fail the request: the order
    // has already left, and reporting failure here would have the buyer send a
    // second copy to the same supplier.
    if (po) {
      try {
        po.dispatches = po.dispatches || [];
        po.dispatches.push({
          to: email.trim().toLowerCase(),
          subject: mail.subject,
          sentAt: new Date(),
          sentBy: req.user?.email || req.user?.Eid || '',
        });
        await po.save();
      } catch (recordErr) {
        console.error('PO sent but the dispatch could not be recorded:', recordErr);
      }
    }

    return res.status(200).json({
      message: `Purchase order sent to ${email.trim()}.`,
      poNumber: poNumber || '',
      sentTo: email.trim(),
      sentAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Error sending purchase order email:', error);
    return res.status(500).json({ message: 'Failed to send the purchase order email.' });
  }
});

router.delete('/deletePO', verifytoken, requireRole(PURCHASING), async (req, res) => {
  try {
    const { poNumber } = req.query;

    if (!poNumber) {
      return res.status(400).json({ message: "poNumber is required in query params" });
    }

    // Cancelled rather than removed, so the number stays spent and the
    // supplier record keeps its history.
    const cancelled = await Purchase.cancelWhere(
      { poNumber },
      { by: req.user?.email || '', reason: req.body?.reason || '' },
    );

    if (!cancelled) {
      return res.status(404).json({ message: "Purchase Order not found, or already cancelled" });
    }

    return res.status(200).json({ message: "Purchase Order cancelled", poNumber });
  } catch (error) {
    console.error("❌ Error deleting PO:", error);
    return res.status(500).json({ error: "Server error while deleting purchase order." });
  }
});


module.exports = router;