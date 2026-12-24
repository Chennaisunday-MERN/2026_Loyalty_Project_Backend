/**
 * The assignment chain.
 *
 * The thing being guarded is that a hand-off can never be lost. The old code
 * overwrote a single Eid at each hop, so the chain was destroyed as it was
 * walked; these tests pin the behaviour that replaced it, including the
 * awkward case of the records that pre-date it and genuinely have no history.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryFor, appendAssignment, viewOf } from './history.ts';

const NAMES = new Map([
  ['LOY-318906', 'Saleshead'],
  ['LOY-471590', 'Ranjeetha V'],
  ['LOY-100006', 'Lead Filler Demo'],
]);
const ROLES = new Map([
  ['LOY-318906', 'sales head'],
  ['LOY-471590', 'Sales Employee'],
]);

const hop = (Eid: string, assignedBy: string, at: string) =>
  entryFor({ Eid, assignedBy, at: new Date(at), name: NAMES.get(Eid), role: ROLES.get(Eid) });

test('an entry snapshots the name and role, not just the id', () => {
  const e = hop('LOY-318906', 'leadfiller@demo.com', '2026-12-01T10:00:00Z');
  assert.equal(e.Eid, 'LOY-318906');
  assert.equal(e.name, 'Saleshead');
  assert.equal(e.role, 'sales head');
  assert.equal(e.assignedBy, 'leadfiller@demo.com');
});

test('hand-offs accumulate rather than replacing each other', () => {
  let h = appendAssignment([], hop('LOY-318906', 'leadfiller@demo.com', '2026-12-01T10:00:00Z'));
  h = appendAssignment(h, hop('LOY-471590', 'saleshead@gmail.com', '2026-12-02T10:00:00Z'));
  assert.equal(h.length, 2);
  assert.equal(h[0].Eid, 'LOY-318906');
  assert.equal(h[1].Eid, 'LOY-471590');
});

test('re-assigning to the same person adds nothing', () => {
  const first = hop('LOY-318906', 'leadfiller@demo.com', '2026-12-01T10:00:00Z');
  const again = hop('LOY-318906', 'someone.else@x.com', '2026-12-05T10:00:00Z');
  const h = appendAssignment([first], again);
  assert.equal(h.length, 1, 'a hop that changes nothing is not a hop');
});

test('a reassignment back to an earlier holder IS recorded', () => {
  // Going A -> B -> A is three real hand-offs, not a duplicate.
  let h = appendAssignment([], hop('LOY-318906', 'lf@x.com', '2026-12-01T10:00:00Z'));
  h = appendAssignment(h, hop('LOY-471590', 'sh@x.com', '2026-12-02T10:00:00Z'));
  h = appendAssignment(h, hop('LOY-318906', 'sh@x.com', '2026-12-03T10:00:00Z'));
  assert.equal(h.length, 3);
});

test('the view reads as a trail of people', () => {
  let h = appendAssignment([], hop('LOY-318906', 'Lead filler', '2026-12-01T10:00:00Z'));
  h = appendAssignment(h, hop('LOY-471590', 'Saleshead', '2026-12-02T10:00:00Z'));

  const v = viewOf({ Eid: 'LOY-471590', assignments: h }, NAMES, ROLES);
  assert.equal(v.trail, 'Lead filler → Saleshead → Ranjeetha V');
  assert.equal(v.currentName, 'Ranjeetha V');
  assert.equal(v.currentRole, 'Sales Employee');
  assert.equal(v.assignedBy, 'Saleshead');
  assert.equal(v.inferred, false);
  assert.equal(v.chain.length, 2);
});

test('an enquiry from before this existed is marked inferred, not faked', () => {
  const v = viewOf({ Eid: 'LOY-471590', createdBy: 'Lead filler' }, NAMES, ROLES);
  assert.equal(v.inferred, true, 'the UI must be able to say the chain is incomplete');
  assert.equal(v.currentName, 'Ranjeetha V');
  assert.equal(v.trail, 'Lead filler → Ranjeetha V');
});

test('an unassigned enquiry says so rather than showing a blank', () => {
  const v = viewOf({}, NAMES, ROLES);
  assert.equal(v.trail, 'Unassigned');
  assert.equal(v.currentEid, '');
  assert.deepEqual(v.chain, []);
});

test('a name that is no longer in the directory survives in the history', () => {
  // The person left; the snapshot is what keeps the chain truthful.
  const h = [entryFor({ Eid: 'LOY-OLD', name: 'Departed Person', role: 'Sales Employee', assignedBy: 'sh@x.com' })];
  const v = viewOf({ Eid: 'LOY-OLD', assignments: h }, new Map(), new Map());
  assert.equal(v.currentName, 'Departed Person');
  assert.match(v.trail, /Departed Person/);
});

test('the current owner always comes from the last hop', () => {
  let h = appendAssignment([], hop('LOY-318906', 'lf@x.com', '2026-12-01T10:00:00Z'));
  h = appendAssignment(h, hop('LOY-471590', 'sh@x.com', '2026-12-02T10:00:00Z'));
  // Even if the denormalised Eid drifted out of step, the history is the truth.
  const v = viewOf({ Eid: 'LOY-STALE', assignments: h }, NAMES, ROLES);
  assert.equal(v.currentEid, 'LOY-471590');
});
