const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideAssignment, factsFromLead, isCatchAll, ruleMatches } = require('./rules');

const TEAM = [
  { Eid: 'LOY-100', name: 'Bavani', role: 'Sales Employee' },
  { Eid: 'LOY-200', name: 'Siddesh', role: 'Sales Employee' },
  { Eid: 'LOY-300', name: 'Kumar', role: 'Sales Employee' },
];

const RULES = [
  { name: 'Coimbatore territory', priority: 10, active: true, match: { city: ['Coimbatore'] }, assignTo: 'LOY-200' },
  { name: 'Service enquiries', priority: 20, active: true, match: { enquiryType: ['Service'] }, assignTo: 'LOY-300' },
  { name: 'Delta products', priority: 30, active: true, match: { keyword: ['delta', 'dop-', 'dvp'] }, assignTo: 'LOY-100' },
];

const facts = (o = {}) => ({ city: '', state: '', enquiryType: '', leadPriority: '', text: '', ...o });

/* ---------- matching ---------- */

test('a rule matches on city regardless of case', () => {
  assert.ok(ruleMatches(RULES[0], facts({ city: 'coimbatore' })));
  assert.ok(ruleMatches(RULES[0], facts({ city: 'COIMBATORE' })));
  assert.ok(!ruleMatches(RULES[0], facts({ city: 'Chennai' })));
});

test('a condition that is set but has nothing to test against does not match', () => {
  assert.ok(!ruleMatches(RULES[0], facts({ city: '' })));
});

test('all stated conditions must hold, not just one', () => {
  const r = { name: 'both', priority: 1, active: true, match: { city: ['Chennai'], enquiryType: ['Product'] }, assignTo: 'LOY-100' };
  assert.ok(ruleMatches(r, facts({ city: 'Chennai', enquiryType: 'Product' })));
  assert.ok(!ruleMatches(r, facts({ city: 'Chennai', enquiryType: 'Service' })));
});

test('keywords are searched inside the text', () => {
  assert.ok(ruleMatches(RULES[2], facts({ text: 'need 2 nos DOP-107CV for panel' })));
  assert.ok(!ruleMatches(RULES[2], facts({ text: 'need a Siemens contactor' })));
});

test('an inactive rule never fires', () => {
  assert.ok(!ruleMatches({ ...RULES[0], active: false }, facts({ city: 'Coimbatore' })));
});

test('a rule with no assignee never fires', () => {
  assert.ok(!ruleMatches({ name: 'x', match: { city: ['Chennai'] } } , facts({ city: 'Chennai' })));
});

test('a rule with no conditions is recognised as a catch-all', () => {
  assert.ok(isCatchAll({ name: 'everything', assignTo: 'LOY-100' }));
  assert.ok(!isCatchAll(RULES[0]));
});

/* ---------- deciding ---------- */

test('the highest priority matching rule wins', () => {
  const a = decideAssignment({
    facts: facts({ city: 'Coimbatore', enquiryType: 'Service' }),
    rules: RULES, candidates: TEAM, openCounts: {},
  });
  assert.equal(a.Eid, 'LOY-200');            // Coimbatore (10) beats Service (20)
  assert.match(a.reason, /Coimbatore territory/);
});

test('a lower priority rule applies when the higher one does not match', () => {
  const a = decideAssignment({
    facts: facts({ city: 'Chennai', enquiryType: 'Service' }),
    rules: RULES, candidates: TEAM, openCounts: {},
  });
  assert.equal(a.Eid, 'LOY-300');
});

test('falls back to the least loaded person when no rule matches', () => {
  const a = decideAssignment({
    facts: facts({ city: 'Madurai' }),
    rules: RULES, candidates: TEAM,
    openCounts: { 'LOY-100': 7, 'LOY-200': 2, 'LOY-300': 5 },
  });
  assert.equal(a.Eid, 'LOY-200');
  assert.equal(a.rule, null);
  assert.match(a.reason, /Fewest open enquiries \(2\)/);
});

test('someone with no open enquiries counts as zero, not as missing', () => {
  const a = decideAssignment({
    facts: facts({ city: 'Madurai' }), rules: [], candidates: TEAM,
    openCounts: { 'LOY-100': 3, 'LOY-200': 1 },   // LOY-300 absent
  });
  assert.equal(a.Eid, 'LOY-300');
});

test('ties break deterministically, so the same input always gives the same owner', () => {
  const run = () => decideAssignment({
    facts: facts({}), rules: [], candidates: TEAM,
    openCounts: { 'LOY-100': 4, 'LOY-200': 4, 'LOY-300': 4 },
  }).Eid;
  assert.equal(run(), 'LOY-100');
  assert.equal(run(), run());
});

test('a rule pointing at someone who has left is skipped, not obeyed', () => {
  const a = decideAssignment({
    facts: facts({ city: 'Coimbatore' }),
    rules: [{ name: 'gone', priority: 1, active: true, match: { city: ['Coimbatore'] }, assignTo: 'LOY-999' }],
    candidates: TEAM, openCounts: { 'LOY-100': 1 },
  });
  assert.notEqual(a.Eid, 'LOY-999');
  assert.equal(a.rule, null);
});

test('says so plainly when there is nobody to assign to', () => {
  const a = decideAssignment({ facts: facts({}), rules: RULES, candidates: [], openCounts: {} });
  assert.equal(a.Eid, null);
  assert.match(a.reason, /No active sales employee/);
});

test('every decision carries a reason', () => {
  for (const f of [facts({ city: 'Coimbatore' }), facts({ enquiryType: 'Service' }), facts({ city: 'Erode' })]) {
    const a = decideAssignment({ facts: f, rules: RULES, candidates: TEAM, openCounts: {} });
    assert.ok(a.reason && a.reason.length > 5, 'reason missing for ' + JSON.stringify(f));
  }
});

/* ---------- fact extraction ---------- */

test('reads the testable facts out of a lead', () => {
  const f = factsFromLead({
    LeadDetails: { companyName: 'Sakthi Engineering', EnquiryType: 'Product', LeadPriority: 'High', Department: 'Purchase' },
    AddressDetails: { City: 'Coimbatore', State: 'Tamil Nadu' },
    DescriptionDetails: 'Needs DOP-107CV',
  }, '2 nos Delta HMI');

  assert.equal(f.city, 'Coimbatore');
  assert.equal(f.enquiryType, 'Product');
  assert.equal(f.leadPriority, 'High');
  assert.ok(f.text.includes('DOP-107CV'));
  assert.ok(f.text.includes('Delta HMI'));
});
