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

/**
 * Build one assignment entry.
 *
 * Takes the actor rather than reading a request, so the same function serves
 * an HTTP handler, a backfill script and a test.
 */
function entryFor(args

) {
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
function appendAssignment(
  history,
  entry,
) {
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
function viewOf(
  enquiry,
  names = new Map(),
  roles = new Map(),
) {
  const history = Array.isArray(enquiry?.assignments) ? enquiry.assignments : [];
  const currentEid = String(enquiry?.Eid || '').trim();

  const nameOf = (eid, fallback = '') =>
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

module.exports = { entryFor, appendAssignment, viewOf };
