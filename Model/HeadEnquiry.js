const mongoose = require ('mongoose');
const cancellable = require('./_cancellable');
const HeadEnquiry = new mongoose.Schema({
EnquiryNo:{
  type:String,
  required:true
},
LeadDetails: {
    clientName: {
        type: String,
        required: true
    },
    Leadcondition:{
        type:String,
            enum:['new','existing'],
            required:true
    },
    companyName: {
        type: String,
        required: true
    },
    Department: {
        type: String,
        required: true
    },
    LeadMedium: {
        type: String,
        required: true
    },
    LeadPriority: {
        type: String,
        required: true
    },
    
    FollowUpOn: {
        type: Date
    },
    LostReason: {
        type: String   
    },
    FollowUpTime: {
        type: String
    },
    
    EnquiryType: { 
        type: String,
        required: true,
        enum: ['Product', 'Project', 'Service'], 
         
    }
},

ContactDetails: {
    MobileNumber: {
        type: String,
        required: true
    },
    AlternateMobileNumber: {
        type: String
    },
    PrimaryMail: {
        type: String,
        required: true
    },
    SecondaryMail: {
        type: String
    },
},

AddressDetails: {
    Address: {
        type: String,
        required: true
    },
    Country: {
        type: String,
        required: true
    },
    City: {
        type: String,
        required: true
    },
    PostalCode: {
        type: String,
        required: true
    },
    State: {
        type: String,
        required: true
    }
},

DescriptionDetails: {
        type: String,    
},


Status:{
    type:String,
    required:true 
},
// Where a person dragged this card on the pipeline board. Kept separate from
// Status so the position derived from the actual quotations, POs and invoices
// stays visible, and so a drag can be undone by clearing this back to null.
boardColumn:{
  type:String,
  // Must list every column in board.ts COLUMNS. 'assigned' was missing, and
  // since it is the column 98 of 117 cards sit in, dragging a card back to it
  // failed validation and the move returned a 500.
  enum:['new','assigned','quoted','po','converted','paid',null],
  default:null,
},
Eid:{
  type:String,
},
// Who has held this enquiry, oldest first.
//
// Eid above is a single field that was overwritten at every hand-off, so the
// chain was destroyed as it was walked - once a sales head passed an enquiry
// to an employee there was no record the head had ever held it. Eid is now the
// current owner for the code that already reads it; this is the record.
//
// Names and roles are snapshotted on purpose: if someone changes role or
// leaves, the history must still say who held it at the time.
assignments:[{
  Eid: { type: String },
  name: { type: String },
  role: { type: String },
  assignedBy: { type: String },
  assignedByRole: { type: String },
  assignedAt: { type: Date, default: Date.now },
  note: { type: String },
}],
createdBy:{
  type:String,
 
}
},{timestamps:true})
cancellable(HeadEnquiry);

module.exports=mongoose.model('Allenquiry',HeadEnquiry)
