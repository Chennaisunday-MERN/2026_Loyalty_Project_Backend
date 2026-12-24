const mongoose = require('mongoose');

// A customer's answer to a commercial offer, tied to the offer it answers.
//
// Stored rather than recomputed because a reply is an event: it arrived once,
// somebody has to act on it once, and that act has to be recorded. Rebuilding
// it from the mailbox on every page load would also mean re-reading every
// message through the model, which costs a call per view and would still lose
// the fact that an employee had already dealt with it.
//
// Deduplicated on the RFC 5322 Message-ID, so a rescan of the same mailbox is
// free and harmless - the same rule the lead intake uses.
const QuotationReplySchema = new mongoose.Schema({
  messageId: { type: String, required: true, unique: true, trim: true },

  // ---- What it answers --------------------------------------------------
  ReferenceNumber: { type: String, required: true, trim: true, index: true },
  EnquiryNo: { type: String, trim: true, index: true },
  // The employee who owns the enquiry - this is whose queue it lands in.
  Eid: { type: String, trim: true, index: true },

  // ---- The message ------------------------------------------------------
  from: { type: String, trim: true },
  subject: { type: String, trim: true },
  bodyPreview: { type: String },
  receivedAt: { type: Date },

  // ---- How it was tied to the offer -------------------------------------
  // Kept so a reviewer can see *why* this reply was attached to this offer. A
  // match on the reference number is a fact; a match on the sender's address
  // alone is a guess, and the two must not look the same on screen.
  matchHow: {
    type: String,
    enum: ['reference', 'subject+recipient', 'subject', 'recipient'],
  },
  matchConfidence: { type: Number, default: 0 },
  ambiguous: { type: Boolean, default: false },
  matchReason: { type: String, trim: true },

  // ---- What it says -----------------------------------------------------
  verdict: {
    type: String,
    enum: ['accepted', 'rejected', 'changes', 'question', 'acknowledgement', 'unclear'],
    default: 'unclear',
  },
  // The customer's own sentence that decided the verdict, verified against the
  // email before being stored.
  verdictReason: { type: String, trim: true },
  verdictConfidence: { type: Number, default: 0 },
  requestedChanges: [{
    text: { type: String, trim: true },
    source: { type: String, trim: true },
  }],
  readError: { type: String, trim: true },
  aiProvider: { type: String, trim: true },
  aiModel: { type: String, trim: true },

  // ---- Follow-up --------------------------------------------------------
  // The verdict never moves the deal by itself, so "somebody has dealt with
  // this" is a separate, human act and is recorded as one.
  handled: { type: Boolean, default: false },
  handledBy: { type: String, trim: true },
  handledAt: { type: Date },
  handledNote: { type: String, trim: true },
}, { timestamps: true });

// The queue view: everything unhandled, newest first.
QuotationReplySchema.index({ handled: 1, receivedAt: -1 });

module.exports = mongoose.model('QuotationReply', QuotationReplySchema);
