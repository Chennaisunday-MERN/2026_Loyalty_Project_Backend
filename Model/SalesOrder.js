const mongoose = require("mongoose");
const shortid = require ('shortid');
const cancellable = require('./_cancellable');

const SalesOrderSchema = new mongoose.Schema({
  Eid:{
    type: String, 
  },
  salesOrderId: { 
    type: String, 
    unique: true 
  },
  salesOrderDetails: {
    customerName:{ 
      type: String,
      required: true 
    },
    quoteNumber: { 
      type: String, 
      required: true 
    },
    subject: { 
      type: String 
    },
    salesOrderDate: { 
      type: Date, 
      required: true 
    },
    status: { 
      type: String, 
      // Deliberately not an enum: the Sales Order form offers "Other" and
      // sends a user-supplied status, which a fixed list would reject.
      required: true 
    },
    assignedTo: { 
      type: String 
    },
    poNumber: { 
      type: String 
    },
    poDate: { 
      type: Date 
    },
    paymentTerms: { 
        type: String 
    },
  },
  termsAndConditions: { 
    text: { 
        type: String 
    } },
  items: [
    {
      itemName: { 
        type: String,
         required: true 
        },
      quantity: { 
        type: Number, 
        required: true 
    },
      listPrice: { 
        type: Number, 
        required: true 
    },
      discount: { 
        type: Number, 
        default: 0 
    },
      tax: { 
        type: Number, 
        default: 0 
    },
      totalPrice: { 
        type: Number, 
        required: true 
    },
    },
  ],
  summary: {
    itemsTotal: { 
        type: Number, 
        required: true 
    },
    discountTotal: { 
        type: Number, 
        default: 0 
    },
    shippingHandling: { 
        type: Number, 
        default: 0 
    },
    preTaxTotal: { 
        type: Number, 
        required: true 
    },
    taxesForShipping: { 
        type: Number, 
        default: 0 
    },
    transitInsurance: { 
        type: Number, 
        default: 0 
    },
    installationCharges: { 
        type: Number, 
        default: 0 
    },
    taxForInstallation: { 
        type: Number, 
        default: 0 
    },
    adjustments: { 
        type: Number, 
        default: 0 
    },
    grandTotal: { 
        type: Number, 
        required: true 
    }
  }
  
},{timestamps:true});

// Cancelled rather than destroyed: a sales order is the customer's
// commitment and the document the invoice is raised against, so the
// record has to survive being withdrawn.
cancellable(SalesOrderSchema);

module.exports = mongoose.model("SalesOrder", SalesOrderSchema);
