const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { buildAcknowledgement, extractAddress, shouldAcknowledge } = require('./acknowledge');

const OURS = ['enquiry@loyaltyautomation.com', 'loyaltyautomation@gmail.com'];

function enable() {
  process.env.AUTO_ACKNOWLEDGE = 'true';
  process.env.REQUESTEMAIL = 'loyaltyautomation@gmail.com';
  process.env.REQUESTPASSWORD = 'app-password';
}

beforeEach(() => {
  delete process.env.AUTO_ACKNOWLEDGE;
  delete process.env.REQUESTEMAIL;
  delete process.env.REQUESTPASSWORD;
});

const ask = (o = {}) =>
  shouldAcknowledge({
    from: 'Ramesh <ramesh@sakthiengg.co.in>',
    ourAddresses: OURS,
    alreadySent: false,
    classification: 'enquiry',
    ...o,
  });

/* ---------- addresses ---------- */

test('pulls the address out of a display-name header', () => {
  assert.equal(extractAddress('Ramesh Kumar <ramesh@sakthiengg.co.in>'), 'ramesh@sakthiengg.co.in');
  assert.equal(extractAddress('ramesh@sakthiengg.co.in'), 'ramesh@sakthiengg.co.in');
  assert.equal(extractAddress('not an address'), '');
  assert.equal(extractAddress(''), '');
});

/* ---------- the off switch ---------- */

test('sends nothing unless AUTO_ACKNOWLEDGE is explicitly true', () => {
  const d = ask();
  assert.equal(d.send, false);
  assert.match(d.reason, /not enabled/);
});

test('sends once enabled and credentials exist', () => {
  enable();
  assert.equal(ask().send, true);
});

test('will not send without mail credentials even when enabled', () => {
  process.env.AUTO_ACKNOWLEDGE = 'true';
  const d = ask();
  assert.equal(d.send, false);
  assert.match(d.reason, /credentials/);
});

/* ---------- who never gets a reply ---------- */

test('never replies to automated senders', () => {
  enable();
  for (const from of [
    'noreply@indiamart.com', 'no-reply@portal.com', 'MAILER-DAEMON@mail.com',
    'postmaster@x.com', 'bounce-123@y.com', 'donotreply@z.com',
  ]) {
    const d = ask({ from });
    assert.equal(d.send, false, `should not reply to ${from}`);
    assert.match(d.reason, /Automated sender/);
  }
});

test('never replies to our own address', () => {
  enable();
  const d = ask({ from: 'enquiry@loyaltyautomation.com' });
  assert.equal(d.send, false);
  assert.match(d.reason, /our own address/);
});

test('never sends twice for the same message', () => {
  enable();
  const d = ask({ alreadySent: true });
  assert.equal(d.send, false);
  assert.match(d.reason, /Already acknowledged/);
});

test('does not acknowledge replies in an existing thread', () => {
  enable();
  assert.equal(ask({ classification: 'reply' }).send, false);
  assert.equal(ask({ classification: 'other' }).send, false);
  assert.equal(ask({ classification: 'enquiry' }).send, true);
});

test('does not send when there is no usable address', () => {
  enable();
  assert.equal(ask({ from: 'Unknown Sender' }).send, false);
});

/* ---------- the message itself ---------- */

test('replies on the original subject', () => {
  const m = buildAcknowledgement({ subject: 'Requirement - Delta HMI' });
  assert.equal(m.subject, 'Re: Requirement - Delta HMI');
});

test('copes with a missing subject', () => {
  assert.equal(buildAcknowledgement({ subject: '' }).subject, 'We have received your enquiry');
});

test('the wording commits to nothing', () => {
  const body = buildAcknowledgement({ subject: 'x' }).text.toLowerCase();
  for (const forbidden of ['price', 'cost', 'rate', '₹', 'rs.', 'stock', 'available', 'deliver', 'days', 'discount']) {
    assert.ok(!body.includes(forbidden), `acknowledgement must not mention "${forbidden}"`);
  }
  assert.ok(body.includes('received'));
  assert.ok(body.includes('automatic acknowledgement'));
});
