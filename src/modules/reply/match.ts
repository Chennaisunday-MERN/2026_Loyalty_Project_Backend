/**
 * Tying an incoming email to the quotation it is answering.
 *
 * The intake pipeline already recognises that a message is a reply rather than
 * a fresh enquiry, but "this is a reply" is not actionable on its own - nobody
 * can act on it until it is known *which offer* it replies to and therefore
 * whose deal just moved. That is what this works out.
 *
 * Three signals, in descending order of how much they can be trusted:
 *
 *   reference  the offer's reference number appears in the text. Decisive -
 *              these are unique and nobody types one by accident.
 *   subject    the subject is a reply to the subject we sent. Strong, but
 *              subjects get edited and forwarded.
 *   recipient  the sender is the address we sent the offer to. Weak alone,
 *              because one customer contact may hold several open offers.
 *
 * A reply must also arrive *after* the offer it answers. Without that an older
 * message from the same contact would be matched to an offer sent days later,
 * which reads as "the customer has responded" when they have not.
 *
 * Pure functions: the caller fetches the mail and the quotations, this decides.
 */

export type MatchHow = 'reference' | 'subject+recipient' | 'subject' | 'recipient' | 'none';

export interface Dispatch {
  to?: string;
  subject?: string;
  sentAt?: any;
  sentBy?: string;
}

export interface QuotationLike {
  _id?: any;
  ReferenceNumber?: string;
  EnquiryNo?: string;
  Eid?: string;
  PayableAmount?: any;
  dispatches?: Dispatch[];
}

export interface IncomingEmail {
  from?: string;
  subject?: string;
  body?: string;
  receivedAt?: any;
  /** Threading headers, when the sending client set them. */
  inReplyTo?: string;
  references?: string[];
}

/**
 * Is this message part of an existing conversation at all?
 *
 * A mail client replying sets In-Reply-To, References, or at minimum prefixes
 * the subject with "Re:". A message with none of the three is somebody writing
 * fresh, whatever else is true about them.
 *
 * This matters because "the sender is a contact we once quoted" is otherwise
 * enough to call a brand new enquiry a reply - and a new enquiry saying "we
 * would like to order the following" then reads as acceptance of an unrelated
 * offer, which would push a deal to purchase order on the strength of a
 * customer asking about something else entirely.
 */
export function hasReplyMarker(email: IncomingEmail): boolean {
  if (String(email.inReplyTo || '').trim()) return true;
  if ((email.references || []).some((r) => String(r || '').trim())) return true;
  return /^\s*(re|fwd|fw|aw|sv|antwort)\s*(\[\d+\])?\s*:/i.test(String(email.subject || ''));
}

export interface ReplyMatch {
  quotation: QuotationLike;
  how: MatchHow;
  confidence: number;
  /** The dispatch this reply answers - which send, when a revision was re-sent. */
  dispatch: Dispatch | null;
  /** True when more than one quotation fits equally well. */
  ambiguous: boolean;
  reason: string;
}

/** Bare address out of "Name <a@b.com>", lowercased. */
export function addressOf(value: string | undefined): string {
  const text = String(value || '');
  const angled = text.match(/<([^>]+)>/);
  const raw = angled ? angled[1] : text;
  const found = raw.match(/[^\s<>,;:"']+@[^\s<>,;:"']+/);
  return (found ? found[0] : '').trim().toLowerCase();
}

/**
 * A reference number stripped to just its letters and digits.
 *
 * References are written inconsistently once they have been through a mail
 * client - "LAP/OFF/26-27/15", "LAP-OFF-26-27-15", "lap off 26 27 15" are all
 * the same offer, and comparing the raw strings matches none of them.
 */
export function squashRef(value: string | undefined): string {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Strip the reply and forward prefixes a mail client stacks up.
 *
 * "Re: Fwd: RE[2]: Commercial Offer" and "Commercial Offer" are the same
 * subject, and a thread three messages deep carries several of these at once.
 */
export function baseSubject(value: string | undefined): string {
  let text = String(value || '').trim();
  // Loop, because clients stack prefixes rather than replacing them.
  for (let i = 0; i < 8; i++) {
    const stripped = text.replace(/^\s*(re|fwd|fw|aw|sv|antwort)\s*(\[\d+\])?\s*:\s*/i, '');
    if (stripped === text) break;
    text = stripped;
  }
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Does this message look like a reply to that subject, rather than a new one? */
export function isReplyToSubject(incoming: string | undefined, sent: string | undefined): boolean {
  const a = baseSubject(incoming);
  const b = baseSubject(sent);
  if (!a || !b) return false;
  // Equal after stripping prefixes, or the sent subject quoted inside a longer
  // one - some clients append "- your ref 123" when replying.
  return a === b || a.includes(b) || b.includes(a);
}

const time = (d: any): number => {
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? t : NaN;
};

/**
 * Dispatches that could have produced a reply arriving at `receivedAt`.
 *
 * An unknown received date is treated as "could be answering anything" rather
 * than "answers nothing": a missing Date header is a mail client's fault, and
 * discarding the match would lose a real customer response.
 */
export function dispatchesBefore(q: QuotationLike, receivedAt: any): Dispatch[] {
  const at = time(receivedAt);
  const all = (q.dispatches || []).filter((d) => d && d.to);
  if (!Number.isFinite(at)) return all;
  return all.filter((d) => {
    const sent = time(d.sentAt);
    // A minute of slack: clocks between our server and the customer's mail
    // host are not synchronised, and a fast reply can appear to predate the
    // send by seconds.
    return !Number.isFinite(sent) || sent - 60000 <= at;
  });
}

const latest = (list: Dispatch[]): Dispatch | null =>
  list.length
    ? [...list].sort((a, b) => (time(b.sentAt) || 0) - (time(a.sentAt) || 0))[0]
    : null;

/**
 * Which quotation this email answers, if any.
 *
 * Returns null rather than a low-confidence guess when nothing fits. A wrong
 * match is worse than no match: it tells an employee a deal has moved when it
 * has not, and the employee stops trusting the feature after the first one.
 */
export function matchReply(
  email: IncomingEmail,
  quotations: QuotationLike[],
  now = Date.now(),
): ReplyMatch | null {
  const sender = addressOf(email.from);
  const haystack = squashRef(`${email.subject || ''} ${email.body || ''}`);

  const candidates: ReplyMatch[] = [];

  for (const q of quotations || []) {
    const ref = squashRef(q.ReferenceNumber);
    const sendable = dispatchesBefore(q, email.receivedAt);

    // 1. The reference number is in the text. Decisive, and it does not need a
    //    recorded dispatch to be believed: a customer quoting the reference is
    //    answering that offer whether or not our own send was logged.
    //    Guarded on length because a short reference could appear by chance.
    if (ref.length >= 8 && haystack.includes(ref)) {
      candidates.push({
        quotation: q,
        how: 'reference',
        confidence: 1,
        dispatch: latest(sendable) || latest(q.dispatches || []),
        ambiguous: false,
        reason: `Quotes reference ${q.ReferenceNumber}`,
      });
      continue;
    }

    if (!sendable.length) continue;

    const toUs = sender
      ? sendable.filter((d) => String(d.to || '').toLowerCase() === sender)
      : [];
    const sameSubject = sendable.filter((d) => isReplyToSubject(email.subject, d.subject));

    // 2. Both weak signals together are nearly as good as a reference.
    const both = toUs.filter((d) => sameSubject.includes(d));
    if (both.length) {
      candidates.push({
        quotation: q,
        how: 'subject+recipient',
        confidence: 0.95,
        dispatch: latest(both),
        ambiguous: false,
        reason: `Replies to the offer mail sent to ${sender}`,
      });
      continue;
    }

    if (sameSubject.length) {
      candidates.push({
        quotation: q,
        how: 'subject',
        confidence: 0.75,
        dispatch: latest(sameSubject),
        ambiguous: false,
        reason: 'Replies to the subject the offer was sent under',
      });
      continue;
    }

    // The sender's address alone, with nothing marking the message as part of
    // a conversation, is not enough. A contact we have quoted before is still
    // allowed to send a new enquiry, and treating that as an answer to the old
    // offer is the one mistake that makes this feature not worth having.
    if (toUs.length && hasReplyMarker(email)) {
      candidates.push({
        quotation: q,
        how: 'recipient',
        confidence: 0.6,
        dispatch: latest(toUs),
        ambiguous: false,
        reason: `From the address offer ${q.ReferenceNumber} was sent to, in reply to an existing thread`,
      });
    }
  }

  if (!candidates.length) return null;

  // Strongest signal wins; among equals, whichever was sent most recently -
  // a customer answering today is answering the offer they were just sent.
  candidates.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return (time(b.dispatch?.sentAt) || 0) - (time(a.dispatch?.sentAt) || 0);
  });

  const best = candidates[0];
  const tied = candidates.filter((c) => c.confidence === best.confidence);

  // Several offers to the same contact, nothing to tell them apart. Still
  // reported - the employee needs to know the customer replied - but flagged,
  // because which offer it refers to is a guess and is labelled as one.
  if (tied.length > 1 && best.how === 'recipient') {
    return {
      ...best,
      ambiguous: true,
      reason: `From a contact holding ${tied.length} open offers - which one this answers is not certain`,
    };
  }

  return { ...best, ambiguous: tied.length > 1 };
}
