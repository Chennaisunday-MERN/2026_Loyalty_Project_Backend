/**
 * The rules that decide whether a customer gets chased.
 *
 * These matter more than most tests in this codebase: every one of them is a
 * message that would otherwise go to a real customer. The two failures worth
 * guarding hardest are chasing somebody who has already paid, and sending the
 * same reminder every day until they stop reading them.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  amount, dueDateOf, outstandingOf, paymentStateOf, daysOverdue,
  stageOf, dueForReminder, blockers, DEFAULT_TERMS_DAYS,
} from './schedule.ts';

const NOW = new Date('2026-12-17T10:00:00Z');
const issued = (daysAgo: number) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString();
};

test('money parses from numbers, strings and formatted strings', () => {
  assert.equal(amount(1298), 1298);
  assert.equal(amount('1298'), 1298);
  assert.equal(amount('Rs 1,298.50'), 1298.5);
  assert.equal(amount(''), 0);
  assert.equal(amount(null), 0);
  assert.equal(amount('not a number'), 0);
});

test('due date comes from the terms when none is stored', () => {
  const due = dueDateOf({ issueDate: '2026-11-01T00:00:00Z', paymentTermsDays: 30 });
  assert.equal(due?.toISOString().slice(0, 10), '2026-12-01');
});

test('an explicit due date wins over the terms', () => {
  const due = dueDateOf({
    issueDate: '2026-11-01T00:00:00Z',
    paymentTermsDays: 30,
    dueDate: '2026-11-15T00:00:00Z',
  });
  assert.equal(due?.toISOString().slice(0, 10), '2026-11-15');
});

test('missing terms fall back to the default rather than to zero', () => {
  const due = dueDateOf({ issueDate: '2026-11-01T00:00:00Z' });
  const expected = new Date('2026-11-01T00:00:00Z');
  expected.setDate(expected.getDate() + DEFAULT_TERMS_DAYS);
  assert.equal(due?.toISOString().slice(0, 10), expected.toISOString().slice(0, 10));
});

test('no issue date means no due date, rather than a guess', () => {
  assert.equal(dueDateOf({}), null);
  assert.equal(dueDateOf({ issueDate: 'nonsense' }), null);
});

test('outstanding is total less paid, and never negative', () => {
  assert.equal(outstandingOf({ totalPayable: 1000, amountPaid: 400 }), 600);
  assert.equal(outstandingOf({ totalPayable: 1000, amountPaid: 0 }), 1000);
  // An overpayment is not a debt.
  assert.equal(outstandingOf({ totalPayable: 1000, amountPaid: 1200 }), 0);
});

test('payment state reads paid, partial and unpaid', () => {
  assert.equal(paymentStateOf({ totalPayable: 1000, amountPaid: 1000 }), 'paid');
  assert.equal(paymentStateOf({ totalPayable: 1000, amountPaid: 1200 }), 'paid');
  assert.equal(paymentStateOf({ totalPayable: 1000, amountPaid: 1 }), 'partial');
  assert.equal(paymentStateOf({ totalPayable: 1000, amountPaid: 0 }), 'unpaid');
});

test('days overdue counts calendar days, not hours', () => {
  // Due today, read at the very end of that UTC day - still zero days overdue,
  // and the same answer whatever timezone the server runs in.
  const late = new Date('2026-12-17T23:59:00Z');
  assert.equal(daysOverdue({ dueDate: '2026-12-17T00:00:00Z' }, late), 0);
  assert.equal(daysOverdue({ dueDate: '2026-12-10T00:00:00Z' }, NOW), 7);
  assert.equal(daysOverdue({ dueDate: '2026-12-20T00:00:00Z' }, NOW), -3);
});

test('stages follow the ladder', () => {
  const at = (d: string) => stageOf({ totalPayable: 100, amountPaid: 0, dueDate: d }, NOW);
  assert.equal(at('2026-12-30T00:00:00Z'), 'none');        // 13 days away
  assert.equal(at('2026-12-20T00:00:00Z'), 'upcoming');    // 3 days away
  assert.equal(at('2026-12-17T00:00:00Z'), 'due_today');
  assert.equal(at('2026-12-10T00:00:00Z'), 'overdue_7');
  assert.equal(at('2026-12-03T00:00:00Z'), 'overdue_14');
  assert.equal(at('2026-11-17T00:00:00Z'), 'overdue_30');
});

test('a paid invoice is never chased, however overdue it looks', () => {
  const inv = { totalPayable: 1000, amountPaid: 1000, dueDate: '2026-01-01T00:00:00Z' };
  assert.equal(stageOf(inv, NOW), 'paid');
  const d = dueForReminder(inv, NOW);
  assert.equal(d.send, false);
  assert.match(d.reason, /settled/i);
});

test('a partly paid invoice is still chased for the balance', () => {
  const inv = { totalPayable: 1000, amountPaid: 400, dueDate: '2026-12-10T00:00:00Z' };
  assert.equal(outstandingOf(inv), 600);
  assert.equal(dueForReminder(inv, NOW).send, true);
});

test('the same stage never fires twice', () => {
  const inv = {
    totalPayable: 1000, amountPaid: 0, dueDate: '2026-12-10T00:00:00Z',
    remindersSent: [{ stage: 'overdue_7' as const, sentAt: '2026-12-10T00:00:00Z' }],
  };
  const d = dueForReminder(inv, NOW);
  assert.equal(d.send, false);
  assert.match(d.reason, /already reminded/i);
});

test('an invoice first seen late gets one reminder, not a backlog', () => {
  // 30 days overdue, never reminded: one notice at the current severity.
  const inv = { totalPayable: 1000, amountPaid: 0, dueDate: '2026-11-17T00:00:00Z' };
  const d = dueForReminder(inv, NOW);
  assert.equal(d.send, true);
  assert.equal(d.stage, 'overdue_30');
});

test('severity never goes backwards', () => {
  const inv = {
    totalPayable: 1000, amountPaid: 0, dueDate: '2026-12-10T00:00:00Z',
    remindersSent: [{ stage: 'overdue_30' as const, sentAt: '2026-12-01T00:00:00Z' }],
  };
  const d = dueForReminder(inv, NOW);
  assert.equal(d.send, false);
  assert.match(d.reason, /firmer reminder/i);
});

test('an invoice not yet near its due date is left alone', () => {
  const inv = { totalPayable: 1000, amountPaid: 0, issueDate: issued(1), paymentTermsDays: 30 };
  const d = dueForReminder(inv, NOW);
  assert.equal(d.send, false);
  assert.match(d.reason, /not due for/i);
});

test('a dispute stops a reminder whatever the schedule says', () => {
  const inv = {
    totalPayable: 1000, amountPaid: 0, dueDate: '2026-11-17T00:00:00Z',
    email: 'buyer@example.com', disputed: true,
  };
  assert.equal(dueForReminder(inv, NOW).send, true);   // schedule agrees
  assert.deepEqual(blockers(inv), ['Invoice is under dispute']);  // but it is blocked
});

test('a paused invoice and a missing email both block', () => {
  assert.ok(blockers({ totalPayable: 100, dueDate: '2026-01-01', remindersPaused: true, email: 'a@b.com' })
    .includes('Reminders are paused on this invoice'));
  assert.ok(blockers({ totalPayable: 100, dueDate: '2026-01-01' })
    .includes('No customer email address on the invoice'));
});

test('an invoice with nothing computable blocks rather than guessing', () => {
  const b = blockers({ email: 'a@b.com' });
  assert.ok(b.includes('Invoice has no payable amount'));
  assert.ok(b.includes('No issue date or due date, so nothing can be computed'));
});
