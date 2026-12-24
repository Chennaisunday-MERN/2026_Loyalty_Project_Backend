const express = require('express');
const multer = require('multer');
const verifyToken = require('../VerifyToken');
const Quotation = require('../Model/Quatation');
const { mailTransport, mailFrom, mailConfigured } = require('../src/modules/mail/transport.ts');

const router = express.Router();

// This route sends mail from the company address with a caller-supplied
// recipient, subject, body and a 15MB attachment. Unauthenticated, that is an
// open mail relay on your own domain to anyone who learns the URL.
const QUOTE_SENDERS = ['Sales Employee', 'sales head', 'md'];

function requireQuoteSender(req, res, next) {
  if (!QUOTE_SENDERS.includes(req.user?.role)) {
    return res.status(403).json({ message: 'You are not allowed to send quotations' });
  }
  next();
}

// Keep the uploaded PDF in memory so we can attach it directly without
// touching the filesystem. Cap the size to a sane 15MB.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Built per request from the shared configuration, so moving the company
// mailbox is one .env change rather than four edits across four files.

const isValidEmail = (value) =>
  typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

// POST /api-quotation/send-pdf
// Body (multipart/form-data):
//   pdf       -> the generated commercial offer PDF (file)
//   email     -> recipient email address
//   subject   -> optional custom subject
//   message   -> optional custom body text
//   referenceNumber / enquiryNo -> optional, used to enrich the email copy
router.post('/send-pdf', verifyToken, requireQuoteSender, upload.single('pdf'), async (req, res) => {
  try {
    const { email, subject, message, referenceNumber, enquiryNo } = req.body;

    if (!isValidEmail(email)) {
      return res.status(400).json({ message: 'A valid recipient email is required.' });
    }

    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return res.status(400).json({ message: 'The PDF attachment is missing.' });
    }

    if (!mailConfigured()) {
      console.error('Email credentials are not configured (REQUESTEMAIL / REQUESTPASSWORD).');
      return res.status(500).json({
        message:
          'Email service is not configured on the server. Please set REQUESTEMAIL and REQUESTPASSWORD in the backend .env file.',
      });
    }

    const ref = referenceNumber || enquiryNo || '';
    const filename = req.file.originalname || `commercial_offer_${ref || 'quotation'}.pdf`;

    const mailInformation = {
      from: mailFrom(),
      to: email.trim(),
      subject:
        subject ||
        `Commercial Offer${ref ? ` - ${ref}` : ''} | Loyalty Automation Pvt. Ltd.`,
      text:
        message ||
        `Dear Customer,\n\nPlease find attached our commercial offer${
          ref ? ` (Reference: ${ref})` : ''
        }.\n\nWe look forward to the pleasure of receiving your valued order.\n\nWarm regards,\nLoyalty Automation Pvt. Ltd.\nNo. 27/1, Vaigai Colony 2nd Street, 12th Avenue, Ashok Nagar, Chennai-83.\nPh: 044 43838063, 9551687011\nMail: loyaltyautomation@gmail.com`,
      attachments: [
        {
          filename,
          content: req.file.buffer,
          contentType: 'application/pdf',
        },
      ],
    };

    await mailTransport().sendMail(mailInformation);

    // Record the send on the quotation itself. Reply detection matches the
    // customer's answer against this: without it there is no record of who was
    // asked, so an incoming "yes, go ahead" cannot be tied to an offer.
    //
    // Recorded after a successful send and never allowed to fail the request -
    // the offer has already left, and reporting failure now would have the
    // employee send it a second time.
    if (referenceNumber) {
      try {
        await Quotation.updateOne(
          { ReferenceNumber: referenceNumber },
          {
            $push: {
              dispatches: {
                to: email.trim().toLowerCase(),
                subject: mailInformation.subject,
                sentAt: new Date(),
                sentBy: req.user?.email || req.user?.Eid || '',
              },
            },
          },
        );
      } catch (recordErr) {
        console.error('Offer sent but the dispatch could not be recorded:', recordErr);
      }
    }

    return res.status(200).json({ message: `Commercial offer sent successfully to ${email.trim()}.` });
  } catch (err) {
    console.error('Error sending quotation PDF email:', err);
    return res.status(500).json({ message: 'Failed to send the commercial offer email. Please try again.' });
  }
});

module.exports = router;
