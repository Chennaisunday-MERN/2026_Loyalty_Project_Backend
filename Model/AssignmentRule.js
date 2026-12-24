const mongoose = require('mongoose');

// Who should own an enquiry. Rules are tried lowest `priority` first and the
// first match wins; when none match, the engine falls back to whichever sales
// employee currently holds the fewest open enquiries.
//
// Every condition present must hold for the rule to fire. An empty `match`
// makes the rule a catch-all.
const AssignmentRuleSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  priority: { type: Number, default: 100 },
  active: { type: Boolean, default: true },
  match: {
    city: [{ type: String, trim: true }],
    state: [{ type: String, trim: true }],
    enquiryType: [{ type: String, trim: true }],
    leadPriority: [{ type: String, trim: true }],
    keyword: [{ type: String, trim: true }],
  },
  assignTo: { type: String, required: true, trim: true },  // an employee Eid
  createdBy: { type: String, trim: true },
}, { timestamps: true });

AssignmentRuleSchema.index({ active: 1, priority: 1 });

module.exports = mongoose.model('AssignmentRule', AssignmentRuleSchema);
