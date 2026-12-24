/**
 * Decides who owns a new enquiry.
 *
 * Rules are tried in priority order; the first that matches wins. When nothing
 * matches, the enquiry goes to whoever currently has the fewest open ones.
 *
 * Least-loaded rather than round-robin on purpose: a stored rotation counter
 * drifts the moment two code paths both advance it, and the drift is invisible.
 * Counting open work every time cannot drift, because it reads the truth.
 *
 * Every decision carries the reason that produced it, so an assignment can
 * always be explained to the person who received it.
 */

export interface AssignmentRule {
  _id?: any;
  name?: string;
  priority?: number;
  active?: boolean;
  /** All of the conditions present must hold for the rule to fire. */
  match?: {
    city?: string[];
    state?: string[];
    enquiryType?: string[];
    keyword?: string[];
    leadPriority?: string[];
  };
  assignTo?: string;
}

export interface Employee {
  Eid?: string;
  name?: string;
  role?: string;
}

export interface EnquiryFacts {
  city?: string;
  state?: string;
  enquiryType?: string;
  leadPriority?: string;
  /** Free text searched for keywords: subject, description, items. */
  text?: string;
}

export interface Assignment {
  Eid: string | null;
  name: string;
  reason: string;
  rule: string | null;
  /** Open enquiries each candidate held when the decision was made. */
  consideredLoad?: Record<string, number>;
}

const norm = (v: unknown): string => String(v ?? '').trim().toLowerCase();

function listMatches(values: string[] | undefined, actual: string): boolean {
  if (!values || !values.length) return true;        // condition not set
  if (!actual) return false;                          // set but nothing to test
  return values.some((v) => norm(v) === actual);
}

function keywordMatches(keywords: string[] | undefined, text: string): boolean {
  if (!keywords || !keywords.length) return true;
  if (!text) return false;
  return keywords.some((k) => {
    const needle = norm(k);
    return needle.length > 0 && text.includes(needle);
  });
}

export function ruleMatches(rule: AssignmentRule, facts: EnquiryFacts): boolean {
  if (rule.active === false) return false;
  if (!rule.assignTo) return false;
  const m = rule.match || {};
  return (
    listMatches(m.city, norm(facts.city)) &&
    listMatches(m.state, norm(facts.state)) &&
    listMatches(m.enquiryType, norm(facts.enquiryType)) &&
    listMatches(m.leadPriority, norm(facts.leadPriority)) &&
    keywordMatches(m.keyword, norm(facts.text))
  );
}

/** A rule with no conditions at all would swallow everything — treat as a catch-all. */
export function isCatchAll(rule: AssignmentRule): boolean {
  const m = rule.match || {};
  return !(m.city?.length || m.state?.length || m.enquiryType?.length ||
           m.leadPriority?.length || m.keyword?.length);
}

export function decideAssignment(args: {
  facts: EnquiryFacts;
  rules: AssignmentRule[];
  candidates: Employee[];
  openCounts: Record<string, number>;
}): Assignment {
  const { facts, rules, candidates, openCounts } = args;

  const eligible = (candidates || []).filter((c) => c && c.Eid);
  const nameOf = (eid: string) => eligible.find((c) => c.Eid === eid)?.name || '';

  // 1. Rules, most specific first. Equal priority keeps the given order.
  const ordered = [...(rules || [])]
    .filter((r) => r && r.active !== false)
    .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));

  for (const rule of ordered) {
    if (!ruleMatches(rule, facts)) continue;
    const eid = String(rule.assignTo);
    // A rule pointing at someone who has left must not silently win.
    if (!eligible.some((c) => c.Eid === eid)) continue;
    return {
      Eid: eid,
      name: nameOf(eid),
      reason: isCatchAll(rule)
        ? `Catch-all rule "${rule.name || 'unnamed'}"`
        : `Rule "${rule.name || 'unnamed'}" matched`,
      rule: rule.name || String(rule._id || 'unnamed'),
    };
  }

  // 2. Otherwise the person carrying the least open work.
  if (!eligible.length) {
    return {
      Eid: null,
      name: '',
      reason: 'No active sales employee is available to take this enquiry',
      rule: null,
    };
  }

  const load: Record<string, number> = {};
  eligible.forEach((c) => { load[c.Eid as string] = openCounts?.[c.Eid as string] ?? 0; });

  // Ties break on Eid so the same inputs always give the same answer.
  const sorted = [...eligible].sort((a, b) => {
    const d = (load[a.Eid as string] ?? 0) - (load[b.Eid as string] ?? 0);
    return d !== 0 ? d : String(a.Eid).localeCompare(String(b.Eid));
  });

  const chosen = sorted[0];
  const n = load[chosen.Eid as string] ?? 0;
  return {
    Eid: chosen.Eid as string,
    name: chosen.name || '',
    reason:
      `Fewest open enquiries (${n}) of ${eligible.length} sales ` +
      `employee${eligible.length === 1 ? '' : 's'}`,
    rule: null,
    consideredLoad: load,
  };
}

/** Pull the facts a rule can test out of an enquiry or a lead draft. */
export function factsFromLead(lead: any, extraText = ''): EnquiryFacts {
  return {
    city: lead?.AddressDetails?.City || '',
    state: lead?.AddressDetails?.State || '',
    enquiryType: lead?.LeadDetails?.EnquiryType || '',
    leadPriority: lead?.LeadDetails?.LeadPriority || '',
    text: [
      lead?.LeadDetails?.companyName,
      lead?.LeadDetails?.Department,
      lead?.DescriptionDetails,
      extraText,
    ]
      .filter(Boolean)
      .join(' '),
  };
}
