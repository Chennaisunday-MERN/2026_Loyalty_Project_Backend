const mongoose = require('mongoose');
const cancellable = require('./_cancellable');

const invoiceSchema = new mongoose.Schema({
  goodsReturn: { type: Boolean, required: true },
  interestRate: { type: Number, required: true },
  jurisdiction: { type: String, required: true, trim: true },
  certification: { type: String, required: true, trim: true },
  Eid: { type: String, required: true, trim: true },

  
  rows: [{
    itemName: { type: String, required: true, trim: true },
    // Carried from the quotation. HSN is mandatory on a B2B invoice, and
    // without these two the PDF had to invent them.
    hsnCode: { type: String, trim: true },
    uom: { type: String, trim: true, default: 'Nos' },
    quantity: { type: Number, required: true },
    unitPrice: { type: Number, required: true },
    total: { type: Number, required: true }
  }],

  freight: { type: Number, required: true },
  gst: { type: Number, required: true },
  subtotal: { type: Number, required: true },
  roundOff: { type: Number, required: true },
  totalPayable: { type: Number, required: true },

  Status: { type: String, default: "POreq", trim: true },

  // ---- Payment tracking -------------------------------------------------
  // Status above is a workflow state ("POreq"), not a payment state. Without
  // these, there is no way to tell a settled invoice from an unpaid one, and
  // a reminder system built on that would chase customers who have paid.
  email: { type: String, trim: true },          // where a reminder would go
  paymentTermsDays: { type: Number, default: 30 },
  dueDate: { type: Date },                      // overrides the terms when set
  amountPaid: { type: Number, default: 0 },
  payments: [{
    amount: { type: Number, required: true },
    paidOn: { type: Date, default: Date.now },
    method: { type: String, trim: true },
    reference: { type: String, trim: true },
    recordedBy: { type: String, trim: true },
  }],

  // ---- Dunning ----------------------------------------------------------
  // A reminder is only ever sent once per stage, so the stages already sent
  // are the memory that stops a customer being chased daily.
  remindersSent: [{
    stage: { type: String },
    sentAt: { type: Date, default: Date.now },
    to: { type: String, trim: true },
    subject: { type: String, trim: true },
    body: { type: String },
    approvedBy: { type: String, trim: true },
  }],
  // Both stop every automatic reminder, whatever the schedule says.
  disputed: { type: Boolean, default: false },
  disputeNote: { type: String, trim: true },
  remindersPaused: { type: Boolean, default: false },
  // ---- What this invoice is for -----------------------------------------
  // None of these were declared, so Mongoose's strict mode dropped them on
  // every save: the proforma screen sent EnquiryNo and the model threw it
  // away. The effect reached a long way - the pipeline board groups invoices
  // by EnquiryNo to work out whether a deal is paid, so with no EnquiryNo on
  // any invoice the "Payment Paid" column could never fill, however much money
  // had arrived.
  //
  // RefQNo and poNumber complete the trail, so one enquiry can be followed
  // from quotation to purchase order to invoice without matching on free text.
  EnquiryNo: { type: String, trim: true, index: true },
  RefQNo: { type: String, trim: true },
  poNumber: { type: String, trim: true },

  financialYear: { type: String, required: true, trim: true },
  referenceNumber: { type: String, required: true, unique: true, trim: true },
  
  name: { type: String, required: true, trim: true },
  address: { type: String, required: true, trim: true },
  gstField: { type: String, required: true, trim: true },
  yourRef: { type: String, required: true, trim: true },

  issueDate: { type: Date, required: true },
  piId: { type: String, required: true, unique: true, trim: true }
}, {
  timestamps: true // adds createdAt and updatedAt fields automatically
});

// Optional: Useful indexes for faster querying
invoiceSchema.index({ financialYear: 1 });
invoiceSchema.index({ Eid: 1 });
invoiceSchema.index({ Status: 1 });

cancellable(invoiceSchema);

module.exports = mongoose.model('PINew', invoiceSchema);    