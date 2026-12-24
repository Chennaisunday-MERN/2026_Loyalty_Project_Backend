// Cancellation behaviour, exercised against a scratch database.
// Proves: hidden from queries, still present, dependants survive, numbers
// stay spent, and cancelling twice is a no-op.
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const line = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8')
  .split(/\r?\n/).find((l) => l.trim().startsWith('MONGODB'));
let uri = line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '');
const q = uri.indexOf('?');
const scratch = uri.slice(0, q) + 'loyalty_canceltest' + uri.slice(q);
if (!/\/loyalty_canceltest\?/.test(scratch)) throw new Error('safety check failed');

const HeadEnquiry = require('../Model/HeadEnquiry');
const Quatation = require('../Model/Quatation');
const PO = require('../Model/PO');

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  cond ? pass++ : fail++;
};

const enquiry = (no) => ({
  EnquiryNo: no, Status: 'Enquiry-1stage', Eid: 'LOY-1', createdBy: 'test',
  LeadDetails: { clientName: 'A', Leadcondition: 'new', companyName: 'B',
    Department: 'C', LeadMedium: 'Email', LeadPriority: 'High', EnquiryType: 'Product' },
  ContactDetails: { MobileNumber: '9000000000', PrimaryMail: 'a@b.com' },
  AddressDetails: { Address: 'x', Country: 'India', City: 'Chennai', PostalCode: '600001', State: 'TN' },
});

(async () => {
  await mongoose.connect(scratch);
  if (mongoose.connection.name !== 'loyalty_canceltest') throw new Error('wrong database');
  await mongoose.connection.db.dropDatabase();

  // ---- enquiries ----
  await HeadEnquiry.create([enquiry('ENQ-A'), enquiry('ENQ-B'), enquiry('ENQ-C')]);
  await Quatation.create({
    Eid: 'LOY-1', EnquiryNo: 'ENQ-A', ReferenceNumber: 'LAP/OFF/26-27/01',
    Status: 'quotsreq', financialYear: '26-27', isRevision: false,
    products: [{ HSNCode: '8537', UnitDescription: 'Delta HMI', Description: '7 inch',
      UOM: 'Nos', Quantity: '2', UnitPrice: '12500', Total: '25000' }],
  });

  check('three enquiries visible before cancelling', await HeadEnquiry.countDocuments() === 3);

  const n = await HeadEnquiry.cancelWhere({ EnquiryNo: 'ENQ-A' }, { by: 'tester', reason: 'duplicate' });
  check('cancelWhere reports one record affected', n === 1);

  check('cancelled enquiry is hidden from find()', await HeadEnquiry.countDocuments() === 2);
  check('cancelled enquiry is hidden from findOne()',
    (await HeadEnquiry.findOne({ EnquiryNo: 'ENQ-A' })) === null);

  const kept = await HeadEnquiry.findOne({ EnquiryNo: 'ENQ-A' }).setOptions({ includeCancelled: true });
  check('the record still exists when asked for', Boolean(kept));
  check('cancellation is attributed', kept?.cancelledBy === 'tester' && kept?.cancelReason === 'duplicate');
  check('cancellation is timestamped', Boolean(kept?.cancelledAt));

  const quote = await Quatation.findOne({ EnquiryNo: 'ENQ-A' });
  check('its quotation is untouched — nothing is orphaned', Boolean(quote),
    quote ? quote.ReferenceNumber : 'quotation disappeared');

  const agg = await HeadEnquiry.aggregate([{ $group: { _id: null, n: { $sum: 1 } } }]);
  check('aggregate() also hides cancelled records', (agg[0]?.n ?? 0) === 2);

  check('cancelling again changes nothing',
    (await HeadEnquiry.cancelWhere({ EnquiryNo: 'ENQ-A' })) === 0);

  check('restoring brings it back', (await HeadEnquiry.restoreWhere({ EnquiryNo: 'ENQ-A' })) === 1
    && (await HeadEnquiry.countDocuments()) === 3);

  // ---- purchase order numbering must not reuse a cancelled number ----
  const mkPO = (poNumber) => ({
    poNumber, Eid: 'LOY-1', deliveryTerms: '30d', warrantyTerms: '1y', paymentTerms: '30d',
    rows: [{ hsnCode: '8537', unitDescription: 'x', uom: 'Nos', quantity: 1, unitPrice: 1, amount: 1 }],
    payableAmount: 1, gst: 18, financialYear: '26-27', Address: 'a',
    SupplierName: 's', SuppNO: 'SUP-1', RefQNo: 'r', QDate: 'd', GSTIN: 'g',
  });
  await PO.create([mkPO('LAP/PO/26-27/001'), mkPO('LAP/PO/26-27/002')]);
  await PO.cancelWhere({ poNumber: 'LAP/PO/26-27/002' }, { by: 'tester' });

  check('cancelled PO is hidden from the list', await PO.countDocuments() === 1);

  // mirrors nextPoNumber() in PUO.js
  const existing = await PO.find({ financialYear: '26-27' }, 'poNumber')
    .setOptions({ includeCancelled: true }).lean();
  let highest = 0;
  for (const { poNumber } of existing) {
    const issued = parseInt(String(poNumber || '').split('/').pop(), 10);
    if (!Number.isNaN(issued)) highest = Math.max(highest, issued);
  }
  check('the next PO number skips the cancelled one', highest + 1 === 3,
    `next would be ${String(highest + 1).padStart(3, '0')}`);

  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  console.log(`\n==== ${pass} passed, ${fail} failed ====`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
