/**
 * Tying a customer's email to the offer it answers.
 *
 * The rule under test is that a wrong match is worse than no match. Telling an
 * employee a deal has moved when it has not is the one failure that makes the
 * feature worth switching off, so every weak signal here has to stay weak and
 * labelled, and anything unsupported has to come back as null.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchReply, squashRef, baseSubject, isReplyToSubject, addressOf, dispatchesBefore, hasReplyMarker } = require('./match');

const SENT = '2026-12-10T09:00:00.000Z';
const REPLIED = '2026-12-11T09:00:00.000Z';

const offer = (over = {}) => ({
  _id: 'q1',
  ReferenceNumber: 'LAP/OFF/26-27/15',
  EnquiryNo: 'ENQ-100',
  Eid: 'LOY-1',
  dispatches: [{ to: 'buyer@acme.com', subject: 'Commercial Offer - LAP/OFF/26-27/15', sentAt: SENT }],
  ...over,
});

test('an address is read out of a full From header', () => {
  assert.equal(addressOf('Buyer Name <Buyer@Acme.com>'), 'buyer@acme.com');
  assert.equal(addressOf('buyer@acme.com'), 'buyer@acme.com');
  assert.equal(addressOf(''), '');
  assert.equal(addressOf('no address here'), '');
});

test('a reference survives being rewritten by a mail client', () => {
  const canonical = squashRef('LAP/OFF/26-27/15');
  assert.equal(squashRef('LAP-OFF-26-27-15'), canonical);
  assert.equal(squashRef('lap off 26 27 15'), canonical);
  assert.equal(squashRef('  LAP/OFF/26-27/15  '), canonical);
});

test('stacked reply prefixes are stripped, however many there are', () => {
  assert.equal(baseSubject('Re: Commercial Offer'), 'commercial offer');
  assert.equal(baseSubject('RE[2]: Fwd: Re: Commercial Offer'), 'commercial offer');
  assert.equal(baseSubject('FW: Commercial Offer'), 'commercial offer');
});

test('a reply is recognised even when the client appends to the subject', () => {
  assert.ok(isReplyToSubject('Re: Commercial Offer - LAP/OFF/26-27/15', 'Commercial Offer - LAP/OFF/26-27/15'));
  assert.ok(isReplyToSubject('Re: Commercial Offer - LAP/OFF/26-27/15 - our ref 8891',
    'Commercial Offer - LAP/OFF/26-27/15'));
  assert.ok(!isReplyToSubject('Re: Invoice overdue', 'Commercial Offer - LAP/OFF/26-27/15'));
  assert.ok(!isReplyToSubject('', 'Commercial Offer'));
});

test('a quoted reference decides it outright', () => {
  const m = matchReply(
    { from: 'someone@elsewhere.com', subject: 'your offer', body: 'Regarding LAP/OFF/26-27/15, please proceed.', receivedAt: REPLIED },
    [offer()],
  );
  assert.equal(m?.how, 'reference');
  assert.equal(m?.confidence, 1);
  assert.equal(m?.ambiguous, false);
});

test('a reference is believed even from an address we never wrote to', () => {
  // Purchasing often replies from a different mailbox than the one quoted.
  const m = matchReply(
    { from: 'accounts@acme.com', subject: 'PO against LAP-OFF-26-27-15', body: '', receivedAt: REPLIED },
    [offer()],
  );
  assert.equal(m?.how, 'reference');
});

test('subject and sender together are nearly as good as a reference', () => {
  const m = matchReply(
    { from: 'Buyer <buyer@acme.com>', subject: 'Re: Commercial Offer - LAP/OFF/26-27/15', body: 'ok', receivedAt: REPLIED },
    // Reference deliberately absent from the text so the weaker path is taken.
    [offer({ ReferenceNumber: 'ZZ/1' })],
  );
  assert.equal(m?.how, 'subject+recipient');
  assert.equal(m?.confidence, 0.95);
});

test('the sender alone is a guess, and says so', () => {
  const m = matchReply(
    // In an existing thread, so it is a reply - just an unidentifiable one.
    { from: 'buyer@acme.com', subject: 'Re: quick question', body: 'what about delivery', receivedAt: REPLIED },
    [offer({ ReferenceNumber: 'ZZ/1' })],
  );
  assert.equal(m?.how, 'recipient');
  assert.equal(m?.confidence, 0.6);
});

test('a NEW enquiry from a contact we once quoted is not a reply', () => {
  // The failure this guards: a customer we quoted in March sends a fresh
  // enquiry in December saying "we would like to order the following". On the
  // sender's address alone that reads as acceptance of the March offer, and
  // the deal is pushed to purchase order on the strength of an unrelated mail.
  const m = matchReply(
    { from: 'buyer@acme.com', subject: 'Enquiry - PLC requirement', body: 'We would like to order the following.', receivedAt: REPLIED },
    [offer({ ReferenceNumber: 'ZZ/1' })],
  );
  assert.equal(m, null);
});

test('threading headers make it a reply even with a rewritten subject', () => {
  const m = matchReply(
    {
      from: 'buyer@acme.com', subject: 'our order', body: 'go ahead', receivedAt: REPLIED,
      inReplyTo: '<offer-mail@loyaltyautomation.com>',
    },
    [offer({ ReferenceNumber: 'ZZ/1' })],
  );
  assert.equal(m?.how, 'recipient');
});

test('a reply marker is recognised from any of the three signals', () => {
  assert.ok(hasReplyMarker({ subject: 'Re: anything' }));
  assert.ok(hasReplyMarker({ subject: 'FWD: anything' }));
  assert.ok(hasReplyMarker({ subject: 'x', inReplyTo: '<a@b>' }));
  assert.ok(hasReplyMarker({ subject: 'x', references: ['<a@b>'] }));
  assert.ok(!hasReplyMarker({ subject: 'New enquiry' }));
  assert.ok(!hasReplyMarker({ subject: 'New enquiry', references: ['  '] }));
});

test('a quoted reference still wins without any reply marker', () => {
  // Somebody starting a fresh mail but naming the offer is answering it.
  const m = matchReply(
    { from: 'buyer@acme.com', subject: 'PO for LAP/OFF/26-27/15', body: '', receivedAt: REPLIED },
    [offer()],
  );
  assert.equal(m?.how, 'reference');
});

test('one contact holding two offers is reported as uncertain, not guessed', () => {
  const a = offer({ _id: 'a', ReferenceNumber: 'AA/1' });
  const b = offer({ _id: 'b', ReferenceNumber: 'BB/2' });
  const m = matchReply(
    { from: 'buyer@acme.com', subject: 'Re: about your proposal', body: 'please revise', receivedAt: REPLIED },
    [a, b],
  );
  assert.equal(m?.how, 'recipient');
  assert.equal(m?.ambiguous, true);
  assert.match(String(m?.reason), /not certain/i);
});

test('mail that answers nothing we sent is left alone', () => {
  const m = matchReply(
    { from: 'newsletter@vendor.com', subject: 'Industry news', body: 'read our blog', receivedAt: REPLIED },
    [offer()],
  );
  assert.equal(m, null);
});

test('a reply cannot predate the offer it supposedly answers', () => {
  // The same contact wrote before the offer existed; that is not a reply to it.
  const m = matchReply(
    { from: 'buyer@acme.com', subject: 'Re: Commercial Offer - LAP/OFF/26-27/15', body: 'hi', receivedAt: '2026-12-01T09:00:00.000Z' },
    [offer({ ReferenceNumber: 'ZZ/1' })],
  );
  assert.equal(m, null);
});

test('a fast reply whose clock runs slightly early is still a reply', () => {
  // Customer mail hosts are not clock-synchronised with us; a minute of slack.
  const m = matchReply(
    { from: 'buyer@acme.com', subject: 'Re: Commercial Offer - LAP/OFF/26-27/15', body: 'ok', receivedAt: '2026-12-10T08:59:30.000Z' },
    [offer({ ReferenceNumber: 'ZZ/1' })],
  );
  assert.equal(m?.how, 'subject+recipient');
});

test('a missing date is not taken as proof the mail is too old', () => {
  const m = matchReply(
    { from: 'buyer@acme.com', subject: 'Re: Commercial Offer - LAP/OFF/26-27/15', body: 'ok' },
    [offer({ ReferenceNumber: 'ZZ/1' })],
  );
  assert.equal(m?.how, 'subject+recipient');
});

test('an offer that was never sent matches nothing but its own reference', () => {
  const never = offer({ dispatches: [] });
  assert.equal(
    matchReply({ from: 'buyer@acme.com', subject: 'Re: anything', body: 'hello', receivedAt: REPLIED }, [never]),
    null,
  );
  assert.equal(
    matchReply({ from: 'buyer@acme.com', subject: 'LAP/OFF/26-27/15', body: '', receivedAt: REPLIED }, [never])?.how,
    'reference',
  );
});

test('the most recent send wins when an offer was re-sent', () => {
  const resent = offer({
    ReferenceNumber: 'ZZ/1',
    dispatches: [
      { to: 'buyer@acme.com', subject: 'Commercial Offer - LAP/OFF/26-27/15', sentAt: SENT },
      { to: 'buyer@acme.com', subject: 'Commercial Offer - LAP/OFF/26-27/15', sentAt: '2026-12-10T15:00:00.000Z' },
    ],
  });
  const m = matchReply(
    { from: 'buyer@acme.com', subject: 'Re: Commercial Offer - LAP/OFF/26-27/15', body: 'ok', receivedAt: REPLIED },
    [resent],
  );
  assert.equal(m?.dispatch?.sentAt, '2026-12-10T15:00:00.000Z');
});

test('a short reference is not matched by accident', () => {
  // "ZZ/1" squashes to three characters and would appear inside ordinary text.
  const m = matchReply(
    { from: 'stranger@nowhere.com', subject: 'zz1 pizza order', body: '', receivedAt: REPLIED },
    [offer({ ReferenceNumber: 'ZZ/1', dispatches: [] })],
  );
  assert.equal(m, null);
});

test('dispatches are filtered to those that could have been answered', () => {
  const q = offer({
    dispatches: [
      { to: 'a@x.com', sentAt: '2026-12-01T00:00:00.000Z' },
      { to: 'b@x.com', sentAt: '2026-12-20T00:00:00.000Z' },
    ],
  });
  assert.equal(dispatchesBefore(q, '2026-12-10T00:00:00.000Z').length, 1);
  assert.equal(dispatchesBefore(q, undefined).length, 2);
});
