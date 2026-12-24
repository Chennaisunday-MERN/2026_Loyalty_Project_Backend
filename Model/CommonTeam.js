const mongoose = require ('mongoose');
const CommonTeam = new mongoose.Schema({
    
    Eid:{
       type:String,
       required:true
    },
    profileimg:{
          type:String,
    },
    JOD:{
        type:Date,
    },
    name:{
       type:String,
       required:true
    },
    email:{
        type:String,
        required:true
    },
    password:{
        type:String,
        required:true
    },
    address:{
        type:String,
        
    },
    Currentsalary:{
        type:Number,
    },
    Fileupload:{
       type:String,
       required:true,
    },
    CompanyResources:[
        {
        Thingsname: {
            type: String,  
          },
        productnumber:{
            type: String, 
        },
        givenStatus:{
            type: String, 
            enum:["provided","handover","bending","nothandover"],
        },
    }
    ],
    Remarks:{
        type:String
    },
    contactnumber:{
         type:String,
        required:true
    },
    role:{
        type:String,
        enum:["sales head","Engineer","Service Engineer","Sales Employee","Inventory Manager","Lead filler","Stock Filler"],
        required:true
    },
    EOD:{
        type:Date,
    },
   
   
},{timestamps:true});

// Removing an employee must not orphan their work. An Eid is referenced by
// enquiries, quotations, purchase orders and sales orders, and a hard delete
// here would break the same way deleting enquiries once broke the funnel.
// So a removed employee is marked cancelled and hidden from every normal
// query by a schema hook - including the assignment engine's roster, which
// therefore stops offering them new work without needing to know about this.
const cancellable = require('./_cancellable');
cancellable(CommonTeam);

module.exports = mongoose.model('Alluserprofile',CommonTeam);

