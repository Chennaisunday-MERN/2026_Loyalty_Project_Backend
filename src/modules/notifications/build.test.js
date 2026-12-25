const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ageInDays, buildNotifications, countActionable } = require('./build');

const NOW = Date.parse('2026-12-11T10:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

test('days are counted from the timestamp', () => {
  assert.equal(ageInDays(daysAgo(3), NOW), 3);
  assert.equal(ageInDays(null, NOW), null);
  assert.equal(ageInDays('not a date', NOW), null);
});

test('a manager is told which quotations need approval', () => {
  const items = buildNotifications('md', {
    pendingQuotations: [
      { _id: 'q1', EnquiryNo: 'ENQ-1', ReferenceNumber: 'LAP/OFF/26-27/07',
        Status: 'quotsreq', PayableAmount: 274500, updatedAt: daysAgo(2) },
    ],
  }, NOW);

  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'quotation-approval');
  assert.equal(items[0].severity, 'action');
  assert.match(items[0].title, /needs approval/);
  assert.match(items[0].detail, /LAP\/OFF\/26-27\/07/);
  assert.match(items[0].detail, /₹2,74,500/);
  assert.match(items[0].detail, /waiting 2d/);
  assert.match(items[0].href, /ENQ-1/);
});

test('a revision request reads differently from a new quotation', () => {
  const items = buildNotifications('md', {
    pendingQuotations: [{ _id: 'q2', EnquiryNo: 'E', Status: 'Editreq', updatedAt: daysAgo(1) }],
  }, NOW);
  assert.match(items[0].title, /revision/i);
});

test('a sales employee is not shown the approval queue', () => {
  const items = buildNotifications('Sales Employee', {
    pendingQuotations: [{ _id: 'q1', EnquiryNo: 'E', Status: 'quotsreq', updatedAt: daysAgo(1) }],
  }, NOW);
  assert.equal(items.length, 0);
});

test('a sales head sees the approval queue too, but only as information', () => {
  // Only the MD can approve - the admin area is md-only - so the sales head is
  // told without being handed a red badge for somebody else's decision, and is
  // pointed at a board their role can actually open.
  const items = buildNotifications('sales head', {
    pendingQuotations: [{ _id: 'q1', EnquiryNo: 'E', Status: 'quotsreq', updatedAt: daysAgo(1) }],
  }, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].severity, 'info');
  assert.equal(items[0].href, '/SaleteamDasboard/Pipeline');
  assert.equal(countActionable(items), 0);
});

test('the MD still gets the approval queue as a real action', () => {
  const items = buildNotifications('md', {
    pendingQuotations: [{ _id: 'q1', EnquiryNo: 'E', Status: 'quotsreq', updatedAt: daysAgo(1) }],
  }, NOW);
  assert.equal(items[0].severity, 'action');
  assert.ok(items[0].href.startsWith('/admin/Quotation'));
  assert.equal(countActionable(items), 1);
});

test('a lead filler gets one summary line, not one per draft', () => {
  const items = buildNotifications('Lead filler', {
    pendingDrafts: [
      { _id: 'd1', subject: 'a', createdAt: daysAgo(0), missingFields: ['MobileNumber'] },
      { _id: 'd2', subject: 'b', createdAt: daysAgo(1), missingFields: [] },
      { _id: 'd3', subject: 'c', createdAt: daysAgo(1), missingFields: ['PrimaryMail'] },
    ],
  }, NOW);

  assert.equal(items.length, 1);
  assert.match(items[0].title, /3 email drafts to review/);
  assert.match(items[0].detail, /2 missing required fields/);
});

test('an enquiry is not chased on the day it arrives', () => {
  const sameDay = buildNotifications('Sales Employee', {
    awaitingQuote: [{ EnquiryNo: 'ENQ-9', createdAt: daysAgo(0), LeadDetails: { companyName: 'X' } }],
  }, NOW);
  assert.equal(sameDay.length, 0);
});

test('an enquiry waiting three days becomes actionable, not just informational', () => {
  const soft = buildNotifications('Sales Employee', {
    awaitingQuote: [{ EnquiryNo: 'ENQ-9', createdAt: daysAgo(1), LeadDetails: { companyName: 'X' } }],
  }, NOW);
  assert.equal(soft[0].severity, 'info');

  const hard = buildNotifications('Sales Employee', {
    awaitingQuote: [{ EnquiryNo: 'ENQ-9', createdAt: daysAgo(4), LeadDetails: { companyName: 'X' } }],
  }, NOW);
  assert.equal(hard[0].severity, 'action');
  assert.match(hard[0].detail, /4d old/);
});

test('out of stock is one line naming a few products', () => {
  const items = buildNotifications('md', {
    outOfStock: [
      { Itemcode: 'ATV320D15N4C' }, { Itemcode: 'DOP-103BQ' },
      { Itemcode: 'FX5-4DA' }, { Itemcode: 'CONT-9A-230V' },
    ],
  }, NOW);
  assert.equal(items.length, 1);
  assert.match(items[0].title, /4 products are out of stock/);
  assert.match(items[0].detail, /and 1 more/);
  assert.equal(items[0].severity, 'info');
});

test('stock is not reported to someone who cannot act on it', () => {
  const items = buildNotifications('Lead filler', { outOfStock: [{ Itemcode: 'X' }] }, NOW);
  assert.equal(items.length, 0);
});

test('things to act on come before things to know', () => {
  const items = buildNotifications('md', {
    outOfStock: [{ Itemcode: 'X' }],
    pendingQuotations: [{ _id: 'q', EnquiryNo: 'E', Status: 'quotsreq', updatedAt: daysAgo(1) }],
  }, NOW);
  assert.equal(items[0].severity, 'action');
  assert.equal(items[1].severity, 'info');
});

test('the badge counts only what needs acting on', () => {
  const items = buildNotifications('md', {
    outOfStock: [{ Itemcode: 'X' }],
    pendingQuotations: [
      { _id: 'q1', EnquiryNo: 'E1', Status: 'quotsreq', updatedAt: daysAgo(1) },
      { _id: 'q2', EnquiryNo: 'E2', Status: 'Editreq', updatedAt: daysAgo(1) },
    ],
  }, NOW);
  assert.equal(items.length, 3);
  assert.equal(countActionable(items), 2);
});

test('an empty system produces no notifications at all', () => {
  assert.equal(buildNotifications('md', {}, NOW).length, 0);
  assert.equal(countActionable([]), 0);
});

test('every item carries a link to somewhere that can act on it', () => {
  const items = buildNotifications('md', {
    pendingQuotations: [{ _id: 'q', EnquiryNo: 'E', Status: 'quotsreq', updatedAt: daysAgo(1) }],
    unassigned: [{ EnquiryNo: 'ENQ-2', createdAt: daysAgo(1) }],
    outOfStock: [{ Itemcode: 'X' }],
  }, NOW);
  for (const i of items) assert.ok(i.href.startsWith('/'), `bad href on ${i.kind}`);
});

/* ---------- customer replies ---------- */

const reply = (over = {}) => ({
  _id: 'r1',
  ReferenceNumber: 'LAP/OFF/26-27/17',
  EnquiryNo: 'ENQ-453262',
  Eid: 'LOY-1',
  verdict: 'accepted',
  verdictReason: 'yes interested, please proceed',
  from: 'buyer@acme.com',
  receivedAt: '2026-12-18T07:00:00.000Z',
  ...over,
});

test('an accepted offer is something to act on, not an FYI', () => {
  const items = buildNotifications('Sales Employee', { customerReplies: [reply()] });
  const item = items.find((i) => i.kind === 'quotation-reply');
  assert.equal(item?.severity, 'action');
  assert.match(String(item?.title), /accepted/i);
  // The customer's own words travel with it, so the list is actionable.
  assert.match(String(item?.detail), /please proceed/);
});

test('a rejection is reported as loudly as an acceptance', () => {
  const items = buildNotifications('Sales Employee', {
    customerReplies: [reply({ verdict: 'rejected', verdictReason: 'going with another supplier' })],
  });
  assert.equal(items.find((i) => i.kind === 'quotation-reply')?.severity, 'action');
});

test('a bare acknowledgement is not a notification at all', () => {
  // "Received, thanks" interrupting somebody is how notifications stop working.
  const items = buildNotifications('Sales Employee', {
    customerReplies: [reply({ verdict: 'acknowledgement', verdictReason: 'Received with thanks' })],
  });
  assert.equal(items.filter((i) => i.kind === 'quotation-reply').length, 0);
});

test('a reply that could not be read is shown, but quietly', () => {
  const items = buildNotifications('Sales Employee', {
    customerReplies: [reply({ verdict: 'unclear', verdictReason: '' })],
  });
  const item = items.find((i) => i.kind === 'quotation-reply');
  assert.equal(item?.severity, 'info');
  assert.match(String(item?.title), /needs reading/i);
});

test('an uncertain match says so in the notification itself', () => {
  const items = buildNotifications('Sales Employee', {
    customerReplies: [reply({ matchHow: 'recipient', ambiguous: true })],
  });
  assert.match(String(items.find((i) => i.kind === 'quotation-reply')?.detail), /not certain/i);
});

/* An employee's own work belongs to the employee alone. A manager asking for
   notifications used to be handed every open customer reply in the company and
   a chase for anything assigned to them, which put one person's customer
   conversations in somebody else's bell. */

test("customer replies belong to the employee alone, not to a manager", () => {
  for (const role of ['md', 'sales head', 'Lead filler', 'Stock Filler']) {
    const items = buildNotifications(role, { customerReplies: [reply()] });
    assert.equal(
      items.filter((i) => i.kind === 'quotation-reply').length, 0,
      role + " was shown an employee's customer reply",
    );
  }
  // and the employee still gets it
  assert.equal(
    buildNotifications('Sales Employee', { customerReplies: [reply()] })
      .filter((i) => i.kind === 'quotation-reply').length, 1,
  );
});

test('nobody but the employee is chased about an enquiry awaiting a quotation', () => {
  const awaitingQuote = [{ EnquiryNo: 'ENQ-9', createdAt: daysAgo(4), LeadDetails: { companyName: 'X' } }];
  for (const role of ['md', 'sales head', 'Lead filler', 'Stock Filler']) {
    assert.equal(
      buildNotifications(role, { awaitingQuote }, NOW).filter((i) => i.kind === 'awaiting-quotation').length, 0,
      role + " was chased about an employee's enquiry",
    );
  }
  assert.equal(
    buildNotifications('Sales Employee', { awaitingQuote }, NOW)
      .filter((i) => i.kind === 'awaiting-quotation').length, 1,
  );
});

test('a manager still gets the manager queue', () => {
  // Removing the employee items must not quietly remove the manager's own.
  const items = buildNotifications('md', {
    pendingQuotations: [{ _id: 'q1', EnquiryNo: 'ENQ-1', Status: 'quotsreq', updatedAt: daysAgo(2) }],
    unassigned: [{ EnquiryNo: 'ENQ-2', createdAt: daysAgo(1) }],
    customerReplies: [reply()],
    awaitingQuote: [{ EnquiryNo: 'ENQ-9', createdAt: daysAgo(4) }],
  }, NOW);
  const kinds = items.map((i) => i.kind).sort();
  assert.deepEqual(kinds, ['quotation-approval', 'unassigned-enquiry']);
});

test('a decided reply outranks a chase in the same list', () => {
  const items = buildNotifications('Sales Employee', {
    customerReplies: [reply()],
    awaitingQuote: [{ EnquiryNo: 'ENQ-9', createdAt: '2026-12-01T00:00:00.000Z' }],
  });
  assert.equal(items[0].kind, 'quotation-reply');
});

test('an unowned enquiry points each manager at a page their role can open', () => {
  const data = { unassigned: [{ EnquiryNo: 'ENQ-2', createdAt: daysAgo(1) }] };

  const forAdmin = buildNotifications('md', data, NOW);
  assert.equal(forAdmin.length, 1);
  assert.equal(forAdmin[0].href, '/admin/AllLeadEnquiry');

  // The sales head assigns leads too - /assignedto is what their dashboard
  // calls - so they keep the item, routed to the sales-side screen.
  const forHead = buildNotifications('sales head', data, NOW);
  assert.equal(forHead.length, 1);
  assert.equal(forHead[0].href, '/SaleteamDasboard/Leadenquiryview');
});
