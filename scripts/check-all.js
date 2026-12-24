/**
 * One command that checks every feature end to end.
 *
 *   node scripts/check-all.js
 *
 * Read-only: it creates nothing, sends nothing and changes nothing. Anything
 * it cannot verify without a side effect is reported as "check by hand" rather
 * than skipped silently, so the output is never falsely green.
 *
 * Run it before a demo. A feature that works on your machine at 11pm and is
 * broken at 10am is usually a stopped backend or an expired tunnel, and this
 * tells you which in about fifteen seconds.
 */
require('dotenv').config();

const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config/secrets.js');
/* Where to check. Defaults to the local backend; point it at the hosted one
   to verify a deployment from your own machine:

     set CHECK_BASE=https://back.loyaltyautomation.com
     set CHECK_FRONTEND=https://company.loyaltyautomation.com
     node scripts/check-all.js

   The token is signed with this machine's JWT_SECRET, so checking a remote
   backend only works while both share the same secret. */
const BASE = (process.env.CHECK_BASE || 'http://127.0.0.1:5005').replace(/\/+$/, '');
const FRONTEND = (process.env.CHECK_FRONTEND || 'http://localhost:3000').replace(/\/+$/, '');

const token = (role, extra = {}) =>
  jwt.sign({ email: 'healthcheck@loyaltyautomation.com', role, ...extra }, JWT_SECRET, { expiresIn: '10m' });

const auth = (role) => ({ Authorization: 'Bearer ' + token(role), 'Content-Type': 'application/json' });

let pass = 0;
let fail = 0;
let manual = 0;

const line = (c = '─') => console.log('  ' + c.repeat(74));
const head = (t) => { console.log(); line(); console.log('  ' + t); line(); };

function ok(what, detail = '') {
  pass++;
  console.log('  [OK]   ' + what.padEnd(44) + detail);
}
function bad(what, detail = '') {
  fail++;
  console.log('  [FAIL] ' + what.padEnd(44) + detail);
}
function byHand(what, detail = '') {
  manual++;
  console.log('  [ -- ] ' + what.padEnd(44) + detail);
}

const get = async (path, role) => {
  const r = await fetch(BASE + path, { headers: auth(role) });
  let body = null;
  try { body = await r.json(); } catch { /* not json */ }
  return { status: r.status, body };
};

(async () => {
  console.log();
  console.log('  CRM HEALTH CHECK');

  /* ---------------- 1. is anything running ---------------- */
  head('1  SERVICES');
  try {
    const r = await fetch(BASE + '/');
    r.ok ? ok('Backend ' + BASE) : bad('Backend ' + BASE, 'HTTP ' + r.status);
  } catch {
    bad('Backend ' + BASE, 'not running — start it with: node app.js');
    console.log('\n  Nothing else can be checked while the backend is down.\n');
    process.exit(1);
  }

  try {
    const r = await fetch(FRONTEND + '/');
    r.ok ? ok('Frontend ' + FRONTEND, '') : bad('Frontend ' + FRONTEND, 'HTTP ' + r.status);
  } catch {
    bad('Frontend ' + FRONTEND, 'not reachable — npm run dev in Loyaldup, or set CHECK_FRONTEND');
  }

  /* ---------------- 2. the AI ---------------- */
  head('2  AI EXTRACTION');
  const ping = await get('/api/intake/ping', 'md');
  // ping uses the shared secret, not a role, so call it properly.
  const pr = await fetch(BASE + '/api/intake/ping', {
    headers: { 'X-Intake-Secret': process.env.INTAKE_SECRET || '' },
  });
  if (pr.ok) {
    const j = await pr.json();
    const chain = (j.providers || []).map((p) => p.provider + ' (' + p.model + ')').join('  ->  ');
    ok('Model chain configured', chain || 'none');
    j.providers?.length > 1
      ? ok('Failover provider present', j.providers[1].provider)
      : bad('Failover provider present', 'only one provider — an outage stops extraction');
  } else {
    bad('Model chain configured', 'HTTP ' + pr.status);
  }

  /* ---------------- 3. mail ---------------- */
  head('3  MAIL');
  try {
    const { testConnection } = require('../src/modules/intake/imap.ts');
    const inb = await testConnection();
    inb.ok
      ? ok('Inbound  IMAP 993', inb.user + ' · ' + inb.total + ' messages')
      : bad('Inbound  IMAP 993', inb.error);
  } catch (e) {
    bad('Inbound  IMAP 993', e.message);
  }

  try {
    const { verifyMail, mailFrom } = require('../src/modules/mail/transport.ts');
    const out = await verifyMail();
    out.ok
      ? ok('Outbound SMTP', mailFrom() + ' via ' + out.via)
      : bad('Outbound SMTP', out.error);
  } catch (e) {
    bad('Outbound SMTP', e.message);
  }

  /* ---------------- 4. the queue ---------------- */
  head('4  EMAIL LEADS');
  const drafts = await get('/api/email-leads/drafts', 'Lead filler');
  if (drafts.status === 200) {
    const n = (drafts.body.drafts || []).length;
    ok('Draft queue readable', n + ' draft(s)');
  } else {
    bad('Draft queue readable', 'HTTP ' + drafts.status);
  }

  const denied = await get('/api/email-leads/drafts', 'Sales Employee');
  denied.status === 403
    ? ok('Queue closed to Sales Employee', '403 as intended')
    : bad('Queue closed to Sales Employee', 'HTTP ' + denied.status + ' — should be 403');

  const mailbox = await get('/api/intake/mailbox', 'Lead filler');
  mailbox.body?.ok
    ? ok('Scan Email ready', mailbox.body.user + ' · ' + mailbox.body.total + ' messages')
    : bad('Scan Email ready', mailbox.body?.error || 'HTTP ' + mailbox.status);

  /* ---------------- 5. pipeline ---------------- */
  head('5  PIPELINE BOARD');
  const board = await get('/api/pipeline/board', 'sales head');
  if (board.status === 200) {
    ok('Board builds', board.body.total + ' enquiries');
    (board.body.columns || []).forEach((c) =>
      console.log('           ' + c.label.padEnd(24) + String(c.cards.length).padStart(4)));
  } else {
    bad('Board builds', 'HTTP ' + board.status);
  }
  byHand('Drag to move a card', 'press and drag in the UI');

  /* ---------------- 6. quotation ---------------- */
  head('6  QUOTATION PREFILL');
  const inv = await get('/api/pipeline/board', 'sales head');
  const anyEnquiry = inv.body?.columns?.flatMap((c) => c.cards)[0];
  if (anyEnquiry) {
    const pre = await get('/api-quotation/prefill/' + anyEnquiry.EnquiryNo, 'Sales Employee');
    if (pre.status === 200) {
      const priced = (pre.body.rows || []).filter((r) => r.UnitPrice).length;
      ok('Prefill works', anyEnquiry.EnquiryNo + ' · ' + (pre.body.rows || []).length +
        ' row(s), ' + priced + ' priced, subtotal Rs ' + (pre.body.subtotal || 0).toLocaleString('en-IN'));
    } else {
      bad('Prefill works', 'HTTP ' + pre.status + ' ' + (pre.body?.message || ''));
    }
  } else {
    byHand('Prefill works', 'no enquiries to try it on');
  }

  const relay = await fetch(BASE + '/api-quotation/send-pdf', { method: 'POST' });
  relay.status === 403
    ? ok('send-pdf requires a login', '403 as intended')
    : bad('send-pdf requires a login', 'HTTP ' + relay.status + ' — OPEN MAIL RELAY');

  /* ---------------- 7. purchase order ---------------- */
  head('7  PURCHASE ORDER PREFILL');

  // The first few quotations are tried rather than only the first: a quotation
  // with no quoted lines prefills to "nothing to buy", which looks the same as
  // a broken prefill and proves nothing either way.
  const poRefs = ((await get('/api/pipeline/board', 'sales head')).body?.columns || [])
    .flatMap((c) => c.cards)
    .flatMap((c) => c.quotationRefs || [])
    .slice(0, 5);

  let poRef = '';
  let po = null;
  let poErr = null;
  for (const ref of poRefs) {
    const r = await get('/api-purchaseorder/prefill/' + encodeURIComponent(ref), 'Sales Employee');
    if (r.status !== 200) { poErr = r; continue; }
    poRef = ref;
    po = r.body;
    if ((po.rows || []).length || (po.skipped || []).length) break;
  }

  if (po) {
    ok('Prefill works', poRef + ' · ' + (po.rows || []).length + ' line(s) to buy, ' +
      (po.skipped || []).length + ' covered or unmatched, subtotal Rs ' +
      (po.subtotal || 0).toLocaleString('en-IN'));
  } else if (poErr) {
    bad('Prefill works', 'HTTP ' + poErr.status + ' ' + (poErr.body?.message || ''));
  } else {
    byHand('Prefill works', 'no quotations to try it on');
  }

  if (po) {
    // The whole point of the module: a PO is the shortfall, not a copy of the
    // quotation. Every row must buy at most what was quoted, and the amount
    // must follow the quantity actually being bought.
    const wrong = (po.rows || []).filter((r) =>
      !(r.quantity > 0) ||
      r.quantity > r.quoted ||
      Math.abs(r.amount - Math.round(r.unitPrice * r.quantity * 100) / 100) > 0.001);

    if (wrong.length) {
      bad('Shortfall arithmetic holds', wrong[0].unitDescription + ': ' + wrong[0].quoted +
        ' quoted, buying ' + wrong[0].quantity + ' at Rs ' + wrong[0].unitPrice +
        ' = Rs ' + wrong[0].amount);
    } else if ((po.rows || []).length) {
      ok('Shortfall arithmetic holds', (po.rows || [])
        .map((r) => r.unitDescription + ' buy ' + r.quantity + '/' + r.quoted).slice(0, 3).join(', '));
    } else {
      byHand('Shortfall arithmetic holds', 'nothing to buy on this quotation');
    }

    // ?include=all is the same calculation with the stock filter off, so the
    // difference between the two is exactly what stock held back. Comparing
    // them is how we know the filter ran at all, rather than finding nothing.
    const all = await get('/api-purchaseorder/prefill/' + encodeURIComponent(poRef) + '?include=all', 'Sales Employee');
    const held = (all.body?.rows || []).length - (po.rows || []).length;
    if (all.status !== 200) {
      bad('Stock-covered lines held back', 'HTTP ' + all.status);
    } else if (held > 0) {
      ok('Stock-covered lines held back', held + ' quoted line(s) kept off the PO · ' +
        '?include=all lists all ' + all.body.rows.length);
    } else {
      byHand('Stock-covered lines held back',
        'nothing on this quotation is stock-covered — the demo email\'s CONT-9A-230V line is the one that tests it');
    }

    const unmatched = (po.needsReview || []).filter((t) => /no catalogue match/i.test(t));
    unmatched.length
      ? ok('Unmatched lines flagged, not dropped', unmatched.length + ' line(s) marked add-by-hand')
      : byHand('Unmatched lines flagged, not dropped', 'every quoted line matched the catalogue, so nothing exercised it');

    const noPrice = (po.needsReview || []).filter((t) => /no price/i.test(t));
    if (noPrice.length) byHand('Prices to type by hand', noPrice.length + ' row(s) have no inventory price');
  }

  const poDenied = await get('/api-purchaseorder/prefill/' + encodeURIComponent(poRef || 'X'), 'Lead filler');
  poDenied.status === 403
    ? ok('PO prefill closed to Lead filler', '403 as intended')
    : bad('PO prefill closed to Lead filler', 'HTTP ' + poDenied.status + ' — should be 403');

  byHand('Saving the PO', 'raise one in the UI — this check writes nothing');

  /* ---------------- 8. receivables ---------------- */
  head('8  RECEIVABLES');
  const money = await get('/api/payments/outstanding', 'md');
  if (money.status === 200) {
    ok('Ledger builds', money.body.count + ' unpaid · Rs ' +
      (money.body.totalOutstanding || 0).toLocaleString('en-IN') + ' outstanding');
    const blocked = (money.body.invoices || []).filter((i) => i.blockers.length).length;
    if (blocked) {
      byHand('Reminders sendable', blocked + ' invoice(s) blocked — usually a missing customer email');
    } else {
      ok('Reminders sendable', money.body.dueForReminder + ' due today');
    }
  } else {
    bad('Ledger builds', 'HTTP ' + money.status);
  }

  const moneyDenied = await get('/api/payments/outstanding', 'Sales Employee');
  moneyDenied.status === 403
    ? ok('Receivables closed to Sales Employee', '403 as intended')
    : bad('Receivables closed to Sales Employee', 'HTTP ' + moneyDenied.status);

  /* ---------------- 9. employees ---------------- */
  head('9  EMPLOYEES');
  const dir = await get('/api/employee-directory', 'Sales Employee');
  dir.status === 200
    ? ok('Directory readable', (dir.body.directory || []).length + ' people')
    : bad('Directory readable', 'HTTP ' + dir.status);

  const leak = await get('/api/getsalesemployeeEid', 'Sales Employee');
  const first = leak.body?.getallEid?.[0] || {};
  'password' in first
    ? bad('No password hashes exposed', 'STILL LEAKING')
    : ok('No password hashes exposed', 'fields: ' + Object.keys(first).join(','));

  /* ---------------- 10. reply detection ---------------- */
  head('10 QUOTATION REPLIES');
  const queue = await get('/api/replies', 'sales head');
  if (queue.status === 200) {
    ok('Reply queue readable', queue.body.total + ' open · ' + queue.body.needsAction + ' needing action');
  } else {
    bad('Reply queue readable', 'HTTP ' + queue.status);
  }

  const replyDenied = await get('/api/replies', 'Lead filler');
  replyDenied.status === 403
    ? ok('Replies closed to Lead filler', '403 as intended')
    : bad('Replies closed to Lead filler', 'HTTP ' + replyDenied.status + ' — should be 403');

  // Counts the offers a reply could actually be matched against. Zero is not a
  // fault - dispatch recording starts with the next offer sent - but it does
  // mean a scan has nothing to match, and saying so beats a silent green tick.
  const watched = await fetch(BASE + '/api/replies/scan', {
    method: 'POST', headers: auth('sales head'), body: JSON.stringify({ sinceDays: 1, max: 1 }),
  });
  if (watched.ok) {
    const j = await watched.json();
    j.offersWatched
      ? ok('Offers being watched for replies', j.offersWatched + ' sent offer(s)')
      : byHand('Offers being watched for replies', 'none sent yet — send one offer, then rescan');
  } else {
    bad('Reply scan reachable', 'HTTP ' + watched.status);
  }

  /* ---------------- 11. the assistant ---------------- */
  head('11 QUOTATION ASSISTANT');
  const anyQuote = (await get('/api/pipeline/board', 'sales head')).body?.columns
    ?.flatMap((c) => c.cards).flatMap((c) => c.quotationRefs || [])[0];

  if (anyQuote) {
    const path = '/api/assistant/quotation/' + encodeURIComponent(anyQuote);
    const askRes = await fetch(BASE + path + '/ask', {
      method: 'POST', headers: auth('md'),
      body: JSON.stringify({ message: 'set the delivery terms to 2 weeks from PO' }),
    });
    if (askRes.ok) {
      const j = await askRes.json();
      j.applied?.length || j.nothingToDo
        ? ok('Assistant proposes an edit', anyQuote + ' · ' + (j.summary?.[0] || 'nothing to change'))
        : bad('Assistant proposes an edit', 'no proposal and no reason given');
    } else {
      const j = await askRes.json().catch(() => ({}));
      bad('Assistant proposes an edit', 'HTTP ' + askRes.status + ' ' + (j.message || ''));
    }

    // The guard that matters most: nothing may be written without approval.
    const unapproved = await fetch(BASE + path + '/apply', {
      method: 'POST', headers: auth('md'),
      body: JSON.stringify({ changes: [{ op: 'set_term', field: 'Delivery', value: 'x' }] }),
    });
    unapproved.status === 400
      ? ok('Assistant cannot write unapproved', '400 as intended')
      : bad('Assistant cannot write unapproved', 'HTTP ' + unapproved.status + ' — WRITES WITHOUT APPROVAL');
  } else {
    byHand('Assistant proposes an edit', 'no quotations to try it on');
  }

  const assistDenied = await fetch(BASE + '/api/assistant/quotation/X/ask', {
    method: 'POST', headers: auth('Lead filler'), body: JSON.stringify({ message: 'hi' }),
  });
  assistDenied.status === 403
    ? ok('Assistant closed to Lead filler', '403 as intended')
    : bad('Assistant closed to Lead filler', 'HTTP ' + assistDenied.status + ' — should be 403');

  /* ---------------- summary ---------------- */
  console.log();
  line('═');
  console.log('  ' + pass + ' passing, ' + fail + ' failing, ' + manual + ' to check by hand');
  line('═');
  if (fail) {
    console.log('  Something above is broken. Fix it before demoing.');
  } else {
    console.log('  Everything automatic is working.');
  }
  console.log();
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('\n  health check crashed:', e.message, '\n');
  process.exit(1);
});
