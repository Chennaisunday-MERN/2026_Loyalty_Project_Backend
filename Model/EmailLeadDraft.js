const mongoose = require('mongoose');

const EmailLeadDraftSchema = new mongoose.Schema({
  // The message's own unique id, used for deduplication. Named for Gmail
  // because that was the only channel at first; it now holds whatever id the
  // source channel provides - Gmail's message id, or the RFC 5322 Message-ID
  // for IMAP. Renaming it would mean migrating a unique index on live data.
  gmailMessageId: {
    type: String,
    required: true,
    unique: true,
  },
  // Which channel this came in through. Without it the queue cannot tell an
  // emailed enquiry from a website form or a WhatsApp message.
  source: {
    type: String,
    enum: ['gmail', 'imap', 'website', 'whatsapp'],
    default: 'gmail',
  },
  threadId: {
    type: String,
  },
  from: {
    type: String,
  },
  to: {
    type: String,
  },
  subject: {
    type: String,
  },
  receivedAt: {
    type: Date,
  },
  snippet: {
    type: String,
  },
  bodyPreview: {
    type: String,
  },
  aiPriority: {
    type: String,
    enum: ['High', 'Medium', 'Low'],
    default: 'Low',
  },
  aiReason: {
    type: String,
  },
  aiConfidence: {
    type: Number,
    default: 0,
  },
  // Which model actually read this email. Two providers are configured, so
  // without this there is no way to tell whose reading a reviewer is looking at.
  aiProvider: {
    type: String,
  },
  aiModel: {
    type: String,
  },
  extractedLead: {
    LeadDetails: {
      clientName: String,
      Leadcondition: String,
      companyName: String,
      Department: String,
      LeadMedium: String,
      LeadPriority: String,
      EnquiryType: String,
    },
    ContactDetails: {
      MobileNumber: String,
      AlternateMobileNumber: String,
      PrimaryMail: String,
      SecondaryMail: String,
    },
    AddressDetails: {
      Address: String,
      Country: String,
      City: String,
      PostalCode: String,
      State: String,
    },
    DescriptionDetails: String,
  },
  // What the sender is asking for, each quoting the email text it came from.
  // Kept structured so the availability engine can price and stock-check it.
  requestedItems: [{
    text: { type: String },
    quantity: { type: Number, default: null },
    source: { type: String },
  }],
  missingFields: [{
    type: String,
  }],
  // Outbound acknowledgement, recorded so it can never be sent twice.
  acknowledgedAt: { type: Date },
  acknowledgementNote: { type: String },
  status: {
    type: String,
    // 'dismissed' is how a draft leaves the queue without becoming an enquiry -
    // spam, a supplier circular, a reply that is not a new requirement. The row
    // is kept rather than deleted, because deduplication keys on it: delete it
    // and the next scan captures the same junk again.
    enum: ['draft', 'created', 'error', 'dismissed'],
    default: 'draft',
  },
  dismissedReason: {
    type: String,
  },
  dismissedBy: {
    type: String,
  },
  dismissedAt: {
    type: Date,
  },
  createdEnquiryNo: {
    type: String,
  },
  createdBy: {
    type: String,
  },
  errorMessage: {
    type: String,
  },
}, { timestamps: true });

module.exports = mongoose.model('EmailLeadDraft', EmailLeadDraftSchema);
