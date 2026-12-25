const express = require('express');
const Product = require('../Model/Inventory');
const shortid = require('shortid');
const verifyToken = require('../VerifyToken')
const { requireRole, STOCK } = require('./_requireRole');
const router = express.Router();


router.post('/add-product', verifyToken ,async (req, res) => {
    const { Itemcode, Model, price, Brand, Inward, Outward, Current } = req.body;

    try {
        if (req.user.role !== 'Stock Filler') {
            return res.status(403).json({ message: 'Access denied. You do not have permission to access this page.' });
        }
        const missing = [['Itemcode', Itemcode], ['Model', Model], ['price', price], ['Brand', Brand],
            ['Inward', Inward], ['Outward', Outward], ['Current', Current]]
            .filter(([, v]) => v === undefined || v === null || v === '');
        if (missing.length) {
            return res.status(400).json({
                message: `Inventory field is required: ${missing.map(([k]) => k).join(', ')}`
            });
        }

        const randomNum = Math.floor(100 + Math.random() * 900);
        const ProductId = `PROD-${randomNum}`;

        const newProduct = new Product({
            productId: ProductId,
            Itemcode,
            Model,
            price,
            Brand,
            Inward,
            Outward,
            Current
        });

        const savedProduct = await newProduct.save();
        return res.status(200).json({
            message: 'Product added successfully',
            product: savedProduct
        });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ message: 'Server error' });
    }
});

 
 
 router.get('/get-product', verifyToken, async (req,res) => {
     try {
        
         const stocks = await Product.find();
         res.status(200).json(stocks)
     } catch (error) {
         res.status(500).json({
             error : error.message
         });
     }
 });
 
 
 router.put('/update/:id', verifyToken, async (req,res) => {
     try {
        if(!['Stock Filler','md'].includes(req.user.role)){
            return res.status(403).json({ message: 'Access denied. You do not have permission to access this page.' });
        }
         const updatedstock = await Product.findByIdAndUpdate(req.params.id , req.body, { new: true, runValidators: true })
         res.status(200).json(updatedstock)
     } catch (error) {
         res.status(500).json({
             error : error.message
         });
     }
 });
 
 
 // Removing a catalogue product belongs to the people who own stock.
 router.delete('/delete/:id', verifyToken, requireRole(STOCK), async (req,res) => {
     try {
        if(!['Stock Filler','md'].includes(req.user.role)){
            return res.status(403).json({ message: 'Access denied. You do not have permission to access this page.' });
        }
         const deleteproduct = await Product.findByIdAndDelete(req.params.id)
         res.status(200).json(deleteproduct)
     } catch (error) {
       res.status(500).json({
         error : error.message
       }) ; 
     }
 });
 

 
module.exports = router;