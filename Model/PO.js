const mongoose = require("mongoose");
const cancellable = require("./_cancellable");

const purchaseOrderSchema = new mongoose.Schema({
  Eid: { type: String, required: true },
  deliveryTerms: { type: String, required: true },
  warrantyTerms: { type: String, required: true },
  paymentTerms: { type: String, required: true },
  rows: [
    {
      hsnCode: { type: String, required: true },
      unitDescription: { type: String, required: true },
      Description:{type:String,},
      uom: { type: String, required: true },
      quantity: { type: Number, required: true },
      unitPrice: { type: Number, required: true },
      amount: { type: Number, required: true },
    },
  ],
  payableAmount: { type: Number, required: true },
  gstAmount: { type: Number },
  totalAmount: { type: Number },
  gst: { type: Number, required: true },
  poNumber: { type: String, required: true, unique: true },
  financialYear: { type: String, required: true },
  Address: { type: String, required: true },
  LP:{type: String,},
  discount:{type: String,},
  SupplierName: { type: String, required: true },
  SuppNO: { type: String, required: true },
  RefQNo: { type: String, required: true },
  QDate: { type: String, required: true },
  GSTIN: { type: String, required: true },
  originalPoNumber: { type: String }, // NEW FIELD: reference to original if it's a revision

  // ---- Who it is for ----------------------------------------------------
  // SupplierName / GSTIN / Address above are the SUPPLIER's - a purchase
  // order is addressed to them. This is the customer the goods are being
  // bought for, carried from the enquiry through the quotation, so the buyer
  // never retypes a delivery address and the PO can be traced to the order it
  // serves. Not required: a PO can legitimately be raised for stock, with no
  // customer behind it.
  EnquiryNo: { type: String, trim: true, index: true },
  customer: {
    companyName: { type: String, trim: true },
    clientName: { type: String, trim: true },
    MobileNumber: { type: String, trim: true },
    PrimaryMail: { type: String, trim: true },
    Address: { type: String, trim: true },
    City: { type: String, trim: true },
    State: { type: String, trim: true },
    PostalCode: { type: String, trim: true },
    GSTIN: { type: String, trim: true },
  },

  // ---- Dispatch ---------------------------------------------------------
  // Each time the order was mailed to the supplier. Appended to, never
  // overwritten: a revised order is sent again and the earlier send still
  // explains what the supplier is holding.
  dispatches: [{
    to: { type: String, trim: true },
    subject: { type: String, trim: true },
    sentAt: { type: Date, default: Date.now },
    sentBy: { type: String, trim: true },
  }],
}, { timestamps: true });

cancellable(purchaseOrderSchema);

module.exports = mongoose.model("PO13", purchaseOrderSchema);