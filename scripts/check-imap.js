/**
 * Checks the company mailbox the CRM reads over IMAP.
 *
 *   node scripts/check-imap.js           connect, list what a scan would see
 *   node scripts/check-imap.js --scan    actually capture anything new
 *
 * Connecting is read-only. Without --scan nothing is written to the database
 * and no model is called, so this is safe to run against a live mailbox.
 *
 * Run this before blaming the UI: it separates "the mailbox is unreachable"
 * from "the mailbox is fine but there is nothing new in it".
 */
require('dotenv').config();

const DO_SCAN = process.argv.includes('--scan');

const line = (c = '-') => console.log('  ' + c.repeat(72));
const show = (k, v) => console.log('  ' + String(k).padEnd(22) + (v === '' || v == null ? '—' : v));

(async () => {
  const { imapSettings, testConnection, scanMailbox } = require('../src/modules/intake/imap.ts');

  console.log();
  console.log('  COMPANY MAILBOX — IMAP check');
  line('=');

  const s = imapSettings();
  if (!s) {
    console.log();
    console.log('  IMAP is not configured.');
    console.log('  Set IMAP_HOST, IMAP_USER and IMAP_PASSWORD in .env, then run this again.');
    console.log('  The settings are in cPanel -> Email Accounts -> Connect Devices.');
    console.log();
    process.exit(1);
  }

  show('host', `${s.host}:${s.port}`);
  show('user', s.user);
  show('mailbox', s.mailbox);
  show('TLS', s.secure ? 'implicit (SSL)' : 'STARTTLS');
  show('verify certificate', s.rejectUnauthorized ? 'yes' : 'NO — verification disabled');

  console.log();
  console.log('  Connecting…');
  const conn = await testConnection();

  if (!conn.ok) {
    console.log();
    console.log('  FAILED');
    line();
    console.log('  ' + conn.error);
    console.log();
    process.exit(1);
  }

  console.log('  OK — mailbox opened, ' + conn.total + ' message(s) in it.');
  console.log();

  if (!DO_SCAN) {
    console.log('  Connection works. Re-run with --scan to capture new enquiries,');
    console.log('  or press Scan Email in the CRM.');
    console.log();
    process.exit(0);
  }

  // Capturing needs the database, because dedup and drafts both live there.
  const mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGODB);

  console.log('  Scanning…');
  const r = await scanMailbox();
  console.log();
  line('=');

  if (!r.ok) {
    console.log('  SCAN FAILED: ' + r.error);
    await mongoose.disconnect();
    process.exit(1);
  }

  show('examined', r.examined);
  show('newly captured', r.captured.length);
  show('already captured', r.duplicates);
  show('skipped', r.skipped.length);
  show('took', r.ms + 'ms');

  for (const c of r.captured) {
    console.log();
    line();
    console.log('  ' + c.subject);
    console.log('  from ' + c.from);
    show('read by', c.provider ? `${c.provider} (${c.model})` : 'no model — captured blank');
    show('classification', `${c.classification} · confidence ${c.confidence}`);
    show('still missing', c.missingFields.join(', ') || 'nothing');
    if (c.requestedItems.length) {
      console.log('  items:');
      for (const it of c.requestedItems) {
        console.log('    ' + String(it.quantity ?? '?').padStart(3) + ' x ' + it.text);
      }
    }
    show('draft id', c.draftId);
  }

  if (r.skipped.length) {
    console.log();
    line();
    console.log('  Skipped:');
    for (const sk of r.skipped) console.log('    "' + sk.subject + '" — ' + sk.reason);
  }

  console.log();
  await mongoose.disconnect();
})().catch((e) => {
  console.error('\n  check-imap failed:', e.message, '\n');
  process.exit(1);
});
