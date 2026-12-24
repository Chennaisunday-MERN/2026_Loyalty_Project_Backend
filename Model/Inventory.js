const mongoose = require('mongoose');
const shortid = require('shortid');


const InventorySchema = new mongoose.Schema({
    productId : {
           type: String,
           unique : true,
    },
        Itemcode: {
            type: String,
            required: true
        },
        Model: {
            type: String,
            required: true
        },
        price: {
            type: Number,
            required: true
        },
        Brand: {
            type: String,
            required: true
        },
        // Needed so a proforma invoice can carry a real HSN code and unit,
        // and so an enquiry line can be matched against the catalogue.
        HSNCode: {
            type: String,
            trim: true
        },
        UOM: {
            type: String,
            trim: true,
            default: 'Nos'
        },
        Category: {
            type: String,
            trim: true
        },
        Inward: {
            type: Number,
            required: true
        },
        Outward: {
            type: Number,
            required: true
        },
        Current: {
            type: Number,
            required: true
        }
    }, { timestamps: true });

module.exports = mongoose.model('Inventory', InventorySchema);
