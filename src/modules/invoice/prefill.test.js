const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildPrefill, describeProduct, isValidHsn, mapQuotationRows, resolveCustomer,
} = require('./prefill');

const QUOTE = {
  EnquiryNo: 'ENQ-481120',
  ReferenceNumber: 'LAP/OFF/26-27/07',
  Status: 'quotsaccess',
  Gst: 18,
  Freight: 0,
  financialYear: '26-27',
  products: [
    { HSNCode: '8537', UnitDescription: 'Delta DOP-107CV HMI 7"', Description: '', UOM: 'Nos', Quantity: '2', UnitPrice: '12500', Total: '25000' },
    { HSNCode: '8504', UnitDescription: 'Schneider ATV320 VFD', Description: '15kW 400V', UOM: 'Nos', Quantity: '1', UnitPrice: '113000', Total: '113000' },
  ],
};

const ENQUIRY = {
  LeadDetails: { companyName: 'Sakthi Engineering Works', clientName: 'Ramesh Kumar' },
  AddressDetails: { Address: '12 GV Road', City: 'Coimbatore', State: 'Tamil Nadu', PostalCode: '641004' },
};

const CONVERSION = {
  companyName: 'Sakthi Engineering Works Pvt Ltd',
  GSTNnumber: '33ABCDE1234F1Z5',
  customerconvert: [{
    EnquiryNo: 'ENQ-481120',
    BillingAddressDetails: {
      BillingAddress: '12 GV Road, Peelamedu', BillingCity: 'Coimbatore',
      BillingState: 'Tamil Nadu', BillingPostalCode: '641004',
    },
  }],
};

/* ---------- HSN ---------- */

test('accepts 4, 6 and 8 digit HSN codes only', () => {
  assert.ok(isValidHsn('8537'));
  assert.ok(isValidHsn('853710'));
  assert.ok(isValidHsn('85371000'));
  assert.ok(!isValidHsn('HSN123'));
  assert.ok(!isValidHsn('123'));
  assert.ok(!isValidHsn('12345'));
  assert.ok(!isValidHsn(''));
});

/* ---------- descriptions ---------- */

test('joins the two description fields without repeating', () => {
  assert.equal(describeProduct({ UnitDescription: 'ATV320 VFD', Description: '15kW' }), 'ATV320 VFD - 15kW');
  assert.equal(describeProduct({ UnitDescription: 'Delta HMI', Description: '' }), 'Delta HMI');
  assert.equal(describeProduct({ UnitDescription: '', Description: 'Only this' }), 'Only this');
  assert.equal(describeProduct({ UnitDescription: 'Delta HMI 7 inch', Description: 'Delta HMI' }), 'Delta HMI 7 inch');
});

/* ---------- rows ---------- */

test('carries HSN and UOM through, which the old flow discarded', () => {
  const { rows } = mapQuotationRows(QUOTE.products);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].hsnCode, '8537');
  assert.equal(rows[0].uom, 'Nos');
  assert.equal(rows[1].hsnCode, '8504');
});

test('numbers arrive as numbers, not strings', () => {
  const { rows } = mapQuotationRows(QUOTE.products);
  assert.equal(rows[0].quantity, 2);
  assert.equal(rows[0].unitPrice, 12500);
  assert.equal(rows[0].total, 25000);
});

test('recomputes the line total and warns when the quotation disagreed', () => {
  const { rows, warnings } = mapQuotationRows([
    { UnitDescription: 'Widget', UOM: 'Nos', Quantity: '3', UnitPrice: '100', Total: '250', HSNCode: '8536' },
  ]);
  assert.equal(rows[0].total, 300);
  assert.ok(warnings.some((w) => w.includes('does not match')));
});

test('warns about a missing or malformed HSN but still carries the value', () => {
  const { rows, warnings } = mapQuotationRows([
    { UnitDescription: 'No code here', UOM: 'Nos', Quantity: '1', UnitPrice: '10' },
    { UnitDescription: 'Bad code', HSNCode: 'HSN123', UOM: 'Nos', Quantity: '1', UnitPrice: '10' },
  ]);
  assert.ok(warnings.some((w) => w.includes('no HSN code')));
  assert.ok(warnings.some((w) => w.includes('not 4, 6 or 8 digits')));
  assert.equal(rows[1].hsnCode, 'HSN123'); // shown to the reviewer, not hidden
});

test('skips a line with no description rather than inventing one', () => {
  const { rows, warnings } = mapQuotationRows([
    { UnitDescription: '', Description: '', UOM: 'Nos', Quantity: '1', UnitPrice: '10' },
    { UnitDescription: 'Real item', UOM: 'Nos', Quantity: '1', UnitPrice: '10', HSNCode: '8536' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sno, 1);
  assert.ok(warnings.some((w) => w.includes('no description')));
});

test('defaults a blank unit to Nos', () => {
  const { rows } = mapQuotationRows([{ UnitDescription: 'Thing', Quantity: '1', UnitPrice: '5', HSNCode: '8536' }]);
  assert.equal(rows[0].uom, 'Nos');
});

/* ---------- customer ---------- */

test('prefers the converted customer over the raw enquiry', () => {
  const c = resolveCustomer(ENQUIRY, CONVERSION, 'ENQ-481120');
  assert.equal(c.name, 'Sakthi Engineering Works Pvt Ltd');
  assert.equal(c.gstField, '33ABCDE1234F1Z5');
  assert.ok(c.address.includes('Peelamedu'));
  assert.equal(c.warnings.length, 0);
});

test('falls back to the enquiry and warns when not yet converted', () => {
  const c = resolveCustomer(ENQUIRY, null, 'ENQ-481120');
  assert.equal(c.name, 'Sakthi Engineering Works');
  assert.equal(c.gstField, '');
  assert.ok(c.address.includes('Coimbatore'));
  assert.ok(c.warnings.some((w) => w.includes('not been converted')));
});

test('uses the client name when no company name exists', () => {
  const c = resolveCustomer({ LeadDetails: { clientName: 'Ramesh Kumar' } }, null, 'X');
  assert.equal(c.name, 'Ramesh Kumar');
});

/* ---------- whole prefill ---------- */

test('builds a complete proforma from a quotation', () => {
  const p = buildPrefill({
    enquiryNo: 'ENQ-481120', quotation: QUOTE, enquiry: ENQUIRY, conversion: CONVERSION,
  });
  assert.equal(p.rows.length, 2);
  assert.equal(p.yourRef, 'LAP/OFF/26-27/07');
  assert.equal(p.gstPercentage, '18');
  assert.equal(p.financialYear, '26-27');
  assert.equal(p.name, 'Sakthi Engineering Works Pvt Ltd');
  assert.equal(p.gstField, '33ABCDE1234F1Z5');
  assert.equal(p.warnings.length, 0);
});

test('says plainly when there is no quotation to carry forward', () => {
  const p = buildPrefill({ enquiryNo: 'ENQ-1', quotation: null, enquiry: ENQUIRY, conversion: null });
  assert.equal(p.rows.length, 0);
  assert.ok(p.warnings[0].includes('No quotation found'));
});
