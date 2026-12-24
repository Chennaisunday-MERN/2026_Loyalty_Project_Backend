/**
 * End-to-end demonstration, for showing a client how an enquiry is handled.
 *
 *   node scripts/demo-pipeline.js
 *
 * Sends a realistic customer email through the live pipeline and prints what
 * happens at each step: what the model read, what was rejected as unsupported,
 * what we hold in stock, and who the enquiry goes to.
 *
 * Add --keep to leave the draft in the review queue afterwards.
 */
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:5005';
const KEEP = process.argv.includes('--keep');

const env = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
const envVal = (k) => {
  const l = env.split(/\r?\n/).find((x) => x.trim().startsWith(k));
  return l ? l.slice(l.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '') : '';
};
const SECRET = envVal('INTAKE_SECRET');

// Signing key comes from the environment, same as the server's.
const { JWT_SECRET } = require('../config/secrets.js');

const jwt = require('jsonwebtoken');
const TOKEN = jwt.sign(
  { email: 'demo@loyaltyautomation.com', role: 'md' },
  JWT_SECRET,
  { expiresIn: '1h' },
);

const line = (c = '─') => console.log(c.repeat(78));
const head = (n, t) => { console.log(); line(); console.log(`  STEP ${n}  ${t}`); line(); };

// A realistic enquiry: some part numbers exact, one vague, one not ours.
const EMAIL = {
  messageId: 'demo-' + Date.now(),
  threadId: 'demo-thread',
  from: 'Ramesh Kumar <ramesh.kumar@sakthiengg.co.in>',
  to: 'enquiry@loyaltyautomation.com',
  subject: 'Requirement - control panel components for Coimbatore unit',
  receivedAt: new Date().toISOString(),
  body: [
    'Dear Sir,',
    '',
    'We are setting up a new control panel at our Coimbatore unit and need the',
    'following items. Please send your best price and delivery schedule.',
    '',
    '  2 nos  DOP-107CV Delta HMI 7 inch',
    '  3 nos  DVP14SS211R PLC',
    '  4 nos  Delta AC Servo Motor 750W',
    '  1 no   ATV320D15N4C Schneider drive 15kW',
    '  1 lot  panel wiring and testing work',
    '',
    'This is urgent, we need delivery within 3 weeks.',
    '',
    'Regards,',
    'Ramesh Kumar',
    'Purchase Manager',
    'Sakthi Engineering Works',
    'Coimbatore 641004, Tamil Nadu',
    'Mob: 9842212345',
  ].join('\n'),
};

const api = async (method, url, body, extraHeaders = {}) => {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; }
  catch { return { status: res.status, data: text }; }
};

const show = (label, value) =>
  console.log('  ' + String(label).padEnd(22) + (value === '' || value == null ? '—' : value));

(async () => {
  console.log();
  console.log('  LOYALTY AUTOMATION — enquiry handling, end to end');

  /* ---------------- 1. the email ---------------- */
  head(1, 'An enquiry arrives by email');
  show('From', EMAIL.from);
  show('Subject', EMAIL.subject);
  console.log();
  EMAIL.body.split('\n').slice(0, 12).forEach((l) => console.log('    ' + l));
  console.log('    …');

  /* ---------------- 2. capture + extraction ---------------- */
  head(2, 'The system reads it');
  const intake = await api('POST', '/api/intake/email', EMAIL, { 'X-Intake-Secret': SECRET });
  if (intake.status !== 201) {
    console.log('  intake failed:', intake.status, JSON.stringify(intake.data).slice(0, 200));
    process.exit(1);
  }
  const draftId = intake.data.draftId;
  // Two providers are configured and tried in order, so say which one answered.
  const ping = await api('GET', '/api/intake/ping', null, { 'X-Intake-Secret': SECRET });
  const chain = (ping.data?.providers || []).map((p) => p.provider).join(' -> ');
  show('Providers configured', chain || 'none');
  show('Read by', intake.data.provider
    ? `${intake.data.provider} (${intake.data.model}) in ${intake.data.latencyMs}ms`
    : 'no model — captured for manual entry');
  show('Classified as', intake.data.classification);
  show('Confidence', Math.round((intake.data.confidence || 0) * 100) + '%');
  show('Stored as draft', draftId);
  show('Acknowledgement', intake.data.acknowledgement);

  console.log();
  console.log('  Items it found in the text:');
  for (const it of intake.data.requestedItems || []) {
    console.log(`    ${String(it.quantity ?? '?').padStart(3)} x ${it.text}`);
    console.log(`        quoted from: "${(it.source || '').slice(0, 58)}"`);
  }

  if ((intake.data.droppedFields || []).length) {
    console.log();
    console.log('  Rejected as unsupported by the email:');
    intake.data.droppedFields.forEach((d) => console.log('    - ' + d));
  }
  if ((intake.data.missingFields || []).length) {
    console.log();
    console.log('  Still missing, so a person must confirm: ' + intake.data.missingFields.join(', '));
  }

  /* ---------------- 3. what it understood ---------------- */
  head(3, 'The lead it drafted');
  // The drafts queue belongs to the Lead filler, so read it as one.
  const LEAD_TOKEN = jwt.sign(
    { email: 'demo@loyaltyautomation.com', role: 'Lead filler' },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
  const drafts = await api('GET', '/api/email-leads/drafts', null, { Authorization: 'Bearer ' + LEAD_TOKEN });
  const draft = (drafts.data?.drafts || []).find((d) => String(d._id) === String(draftId));
  const lead = draft?.extractedLead || {};
  show('Company', lead.LeadDetails?.companyName);
  show('Contact', lead.LeadDetails?.clientName);
  show('Mobile', lead.ContactDetails?.MobileNumber);
  show('Email', lead.ContactDetails?.PrimaryMail);
  show('City', lead.AddressDetails?.City);
  show('State', lead.AddressDetails?.State);
  show('Postal code', lead.AddressDetails?.PostalCode);
  show('Enquiry type', lead.LeadDetails?.EnquiryType);
  show('Priority', lead.LeadDetails?.LeadPriority);
  console.log();
  console.log('  Every value above had to appear in the email. Anything the model');
  console.log('  produced that the text did not support was blanked by code.');

  /* ---------------- 4. availability ---------------- */
  head(4, 'What we can supply');
  const av = await api('GET', `/api/availability/draft/${draftId}`, null, {
    Authorization: 'Bearer ' + TOKEN,
  });
  const a = av.data?.analysis;
  if (!a) {
    console.log('  availability unavailable:', JSON.stringify(av.data).slice(0, 200));
  } else {
    const MARK = { IN_STOCK: 'OK ', PARTIAL: '~  ', ON_ORDER: '>> ', OUT_OF_STOCK: 'X  ', NOT_MATCHED: '?  ' };
    for (const l of a.lines) {
      const qty = l.quantity ?? 1;
      const name = l.match ? l.match.itemcode : '(no catalogue match)';
      let state;
      if (l.verdict === 'IN_STOCK') state = `in stock (${l.availableNow})`;
      else if (l.verdict === 'PARTIAL') state = `only ${l.availableNow} of ${qty}`;
      else if (l.verdict === 'ON_ORDER') state = `on ${l.openOrders[0].poNumber}, ${l.openOrders[0].deliveryTerms}`;
      else if (l.verdict === 'OUT_OF_STOCK') state = 'none held, none on order';
      else state = l.alternatives?.length ? `closest: ${l.alternatives[0].itemcode}` : 'not recognised';
      console.log(`  ${MARK[l.verdict]}${String(qty).padStart(2)} x ${name.padEnd(20)} ${state.padEnd(32)} ${l.action}`);
    }
    console.log();
    show('Recommended', a.recommendedAction);
    if (a.summary.quotableValue != null) {
      show('Matched value', 'Rs ' + a.summary.quotableValue.toLocaleString('en-IN'));
    }
    a.blockers.forEach((b) => console.log('  ! ' + b));
  }

  /* ---------------- 5. assignment ---------------- */
  head(5, 'Who it goes to');
  const assign = await api('GET', `/api/assignment/suggest/${draftId}`, null, {
    Authorization: 'Bearer ' + TOKEN,
  });
  const dec = assign.data?.assignment;
  if (dec) {
    show('Owner', `${dec.Eid || '—'} ${dec.name ? '(' + dec.name + ')' : ''}`);
    show('Because', dec.reason);
    show('Rule applied', dec.rule || 'none — fell back to least loaded');
  }

  /* ---------------- 6. the human step ---------------- */
  head(6, 'What a person still does');
  console.log('  The draft now waits in Email Leads. A Lead filler opens it, sees the');
  console.log('  fields above already filled, the stock position, and the suggested');
  console.log('  owner — then presses Create Enquiry.');
  console.log();
  console.log('  Everything after that is the existing pipeline: quotation, approval,');
  console.log('  conversion, proforma invoice.');
  console.log();
  console.log('  The model never sends mail, never sets a price, and never creates');
  console.log('  the enquiry itself.');

  /* ---------------- tidy ---------------- */
  if (!KEEP) {
    const mongoose = require('mongoose');
    const l = env.split(/\r?\n/).find((x) => x.trim().startsWith('MONGODB'));
    const uri = l.slice(l.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '');
    await mongoose.connect(uri);
    await mongoose.connection.db.collection('emailleaddrafts').deleteOne({ gmailMessageId: EMAIL.messageId });
    await mongoose.disconnect();
    console.log();
    console.log('  (demo draft removed — run with --keep to leave it in the queue)');
  }
  console.log();
})().catch((e) => { console.error('demo failed:', e.message); process.exit(1); });
