const mongoose = require('mongoose');
const cancellable = require('./_cancellable');

const Quatation = new mongoose.Schema({
  Eid: {
    type: String,
    required: true
  },
  EnquiryNo: {
    type: String,
    required: true
  },
  products: [{
    HSNCode: {
      type: String,
      required: true
    },
    UnitDescription: {
      type: String,
      required: true
    },
    Description: {
      type: String,
      required: true
    },
    UOM: {
      type: String,
      required: true
    },
    Quantity: {
      type: String,
    },
    UnitPrice: {
      type: String,
      required: true
    },
    LP: {
      type: String,
    },
    discount: {
      type: String,
    },
    Total: {
      type: String,
    },
    LP: {
      type: String,
    },
  }],
  Paymentdue: {
    type: String,
  },
  validity: {
    type: String,
  },
  Warranty: {
    type: String,
  },
  Delivery: {
    type: String,
  },
  Discount: {
    type: String,
  },
  Gst: {
    type: String,
  },
  PayableAmount: {
    type: String,
  },
  Status: {
    type: String,
    required: true
  },
  ReferenceNumber: {  // Adding ReferenceNumber field
    type: String,
    required: true,
    unique: true
  },
  financialYear: {   // New field for financial year
    type: String,
    required: true
  },
  isRevision: {    // New field to indicate if it's a revision
    type: Boolean,
    required: true
  },
  referenceToRevise: {  // Optional field to reference the original quotation for revision
    type: String,
    default: null
  },
  LP:{
    type:String,
  },
  discount:{
    type:String
  },
  Freight:{
    type:String
  },

  // ---- Dispatch ---------------------------------------------------------
  // Who the offer actually went to, and when. Sending used to leave no trace
  // on the quotation at all, which made the customer's answer unmatchable:
  // an incoming mail could be recognised as a reply but there was nothing
  // recording which offer it was replying to, or that one had been sent.
  //
  // Appended to rather than overwritten, because a revised offer is sent again
  // and the earlier send is still the reason an earlier reply exists.
  dispatches: [{
    to: { type: String, trim: true },
    subject: { type: String, trim: true },
    sentAt: { type: Date, default: Date.now },
    sentBy: { type: String, trim: true },
  }],
}, { timestamps: true });

// Replies are matched by reference number and by the address the offer went
// to, so both are read on every scan.
Quatation.index({ 'dispatches.to': 1 });
Quatation.index({ EnquiryNo: 1 });

// Cancelled, never destroyed. A quotation's reference number is quoted on
// purchase orders, proforma invoices and in the customer's own mail, and the
// numbering is sequential - deleting one would orphan those references and
// leave a hole in the series that looks like a missing document. Cancelling
// hides it from every list while the number stays spent.
//
// This also keeps the pipeline board honest: a cancelled quotation stops
// counting as evidence that the enquiry was quoted, so the card falls back to
// where the remaining evidence puts it.
cancellable(Quatation);

module.exports = mongoose.model('quots', Quatation);
