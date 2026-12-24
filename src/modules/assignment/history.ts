/**
 * Who has held an enquiry, in order.
 *
 * An enquiry used to carry one Eid, overwritten at every hop: the Lead filler
 * passed it to a sales head, which overwrote the field, and the sales head
 * passed it to an employee, which overwrote it again. The chain was destroyed
 * as it was walked, so by the time anyone asked "who gave this to her?" the
 * answer no longer existed anywhere in the database.
 *
 * This records each hand-off instead of replacing the last one. Eid stays as
 * the current owner because the rest of the system reads it, but it is now a
 * convenience view of the final entry rather than the only record.
 *
 * Names and roles are snapshotted deliberately. If someone changes role or
 * leaves the company, the history must still say who held the enquiry at the
 * time - a chain that rewrites itself when staff change is not a chain.
 */

export interface AssignmentEntry {
  Eid: string;
  name: string;
  role: string;
  assignedBy: string;
  assignedByRole: string;
  assignedAt: Date | string;
  note?: string;
}

export interface AssignmentView {
  /** Who holds it now. */
  currentEid: string;
  currentName: string;
  currentRole: string;
  /** Who handed it to them. */
  assignedBy: string;
  assignedAt: Date | string | null;
  /** The full chain, oldest first, for display as A -> B -> C. */
  chain: Array<{ Eid: string; name: string; role: string; assignedBy: string; assignedAt: Date | string }>;
  /** One line a person can read: "Lead filler -> Saleshead -> Ranjeetha V". */
  trail: string;
  /** True when there is no history, only a bare Eid from before this existed. */
  inferred: boolean;
}

/**
 * Build one assignment entry.
 *
 * Takes the actor rather than reading a request, so the same function serves
 * an HTTP handler, a backfill script and a test.
 */
export function entryFor(args: {
  Eid: string;
  name?: string;
  role?: string;
  assignedBy?: string;
  assignedByRole?: string;
  at?: Date;
  note?: string;
}): AssignmentEntry {
  return {
    Eid: String(args.Eid || '').trim(),
    name: String(args.name || '').trim(),
    role: String(args.role || '').trim(),
    assignedBy: String(args.assignedBy || '').trim(),
    assignedByRole: String(args.assignedByRole || '').trim(),
    assignedAt: args.at || new Date(),
    note: String(args.note || '').trim() || undefined,
  };
}

/**
 * Append an assignment, unless it changes nothing.
 *
 * Re-assigning an enquiry to whoever already holds it is a no-op in the data,
 * so recording it would pad the trail with hops that never happened.
 */
export function appendAssignment(
  history: AssignmentEntry[] | undefined,
  entry: AssignmentEntry,
): AssignmentEntry[] {
  const list = Array.isArray(history) ? [...history] : [];
  const last = list[list.length - 1];
  if (last && last.Eid === entry.Eid) return list;
  list.push(entry);
  return list;
}

/**
 * Everything a screen needs to show the chain.
 *
 * `inferred` matters: enquiries created before this existed have an Eid but no
 * history, and showing a one-name trail for them as though it were complete
 * would be a lie. The UI says "no hand-off recorded" instead.
 */
export function viewOf(
  enquiry: { Eid?: string; createdBy?: string; assignments?: AssignmentEntry[] },
  names: Map<string, string> = new Map(),
  roles: Map<string, string> = new Map(),
): AssignmentView {
  const history = Array.isArray(enquiry?.assignments) ? enquiry.assignments : [];
  const currentEid = String(enquiry?.Eid || '').trim();

  const nameOf = (eid: string, fallback = '') =>
    (fallback || names.get(eid) || eid || '').trim();

  if (!history.length) {
    // Nothing recorded. Report the bare Eid honestly rather than inventing a
    // chain, and keep the creator visible since that is the one hop we know.
    const name = nameOf(currentEid);
    const creator = String(enquiry?.createdBy || '').trim();
    return {
      currentEid,
      currentName: name,
      currentRole: roles.get(currentEid) || '',
      assignedBy: creator,
      assignedAt: null,
      chain: currentEid
        ? [{ Eid: currentEid, name, role: roles.get(currentEid) || '', assignedBy: creator, assignedAt: '' }]
        : [],
      trail: [creator, name].filter(Boolean).join(' → ') || 'Unassigned',
      inferred: true,
    };
  }

  const chain = history.map((h) => ({
    Eid: h.Eid,
    name: nameOf(h.Eid, h.name),
    role: h.role || roles.get(h.Eid) || '',
    assignedBy: h.assignedBy,
    assignedAt: h.assignedAt,
  }));

  const last = chain[chain.length - 1];

  // The trail reads as a sequence of people, starting with whoever made the
  // first hand-off, then each holder in turn.
  const names_ = [chain[0]?.assignedBy, ...chain.map((c) => c.name)].filter(Boolean);
  const trail = names_.join(' → ');

  return {
    currentEid: last?.Eid || currentEid,
    currentName: last?.name || nameOf(currentEid),
    currentRole: last?.role || '',
    assignedBy: last?.assignedBy || '',
    assignedAt: last?.assignedAt || null,
    chain,
    trail: trail || 'Unassigned',
    inferred: false,
  };
}
