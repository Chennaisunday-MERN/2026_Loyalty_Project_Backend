/**
 * Automatic acknowledgement of an incoming enquiry.
 *
 * This is the one place the system sends mail to a customer without a person
 * pressing anything, so it is deliberately narrow:
 *
 *  - It is OFF unless AUTO_ACKNOWLEDGE=true is set.
 *  - The text is a fixed template. No prices, no stock, no delivery promise,
 *    nothing drawn from the model's reading of the email.
 *  - It never replies to automated senders, or to the company's own address.
 *  - It sends at most once per message, recorded on the draft.
 *  - Failure to send is recorded and never fails the capture.
 */

import { mailTransport, mailFrom } from '../mail/transport.ts';

export interface AckDecision {
  send: boolean;
  reason: string;
}

/** Senders that must never receive an automatic reply. */
const NEVER_REPLY = [
  'noreply', 'no-reply', 'donotreply', 'do-not-reply', 'mailer-daemon',
  'postmaster', 'bounce', 'notifications@', 'automated', 'support@google',
];

export function extractAddress(from: string): string {
  const m = String(from || '').match(/<([^>]+)>/);
  const addr = (m ? m[1] : String(from || '')).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) ? addr : '';
}

export function shouldAcknowledge(args: {
  from: string;
  ourAddresses: string[];
  alreadySent: boolean;
  classification: string;
}): AckDecision {
  if (String(process.env.AUTO_ACKNOWLEDGE || '').toLowerCase() !== 'true') {
    return { send: false, reason: 'AUTO_ACKNOWLEDGE is not enabled' };
  }
  if (args.alreadySent) return { send: false, reason: 'Already acknowledged' };

  const addr = extractAddress(args.from);
  if (!addr) return { send: false, reason: 'No usable reply address on the message' };

  if (NEVER_REPLY.some((p) => addr.includes(p))) {
    return { send: false, reason: `Automated sender (${addr})` };
  }
  if (args.ourAddresses.map((a) => a.toLowerCase()).includes(addr)) {
    return { send: false, reason: 'Message came from our own address' };
  }
  // Only genuine enquiries get a reply; replies in an existing thread do not,
  // or the customer gets an acknowledgement for every message they send.
  if (args.classification !== 'enquiry') {
    return { send: false, reason: `Classified as "${args.classification}", not a new enquiry` };
  }
  if (!process.env.REQUESTEMAIL || !process.env.REQUESTPASSWORD) {
    return { send: false, reason: 'Mail credentials are not configured' };
  }
  return { send: true, reason: 'New enquiry from a real sender' };
}

/**
 * Fixed wording. Deliberately commits to nothing: no price, no availability,
 * no date. The only variable is the subject line we are replying about.
 */
export function buildAcknowledgement(args: { subject: string; reference?: string }): {
  subject: string;
  text: string;
} {
  const original = String(args.subject || '').trim();
  const subject = original ? `Re: ${original}` : 'We have received your enquiry';

  const text = [
    'Dear Sir / Madam,',
    '',
    'Thank you for your enquiry. We have received it and our sales team is',
    'reviewing the requirement. You will hear from us shortly with the details.',
    '',
    'This is an automatic acknowledgement confirming receipt. Please reply to',
    'this email if you need to add anything in the meantime.',
    '',
    'Warm regards,',
    'Loyalty Automation Pvt. Ltd.',
    'No. 27/1, Vaigai Colony 2nd Street, 12th Avenue, Ashok Nagar, Chennai-83.',
    'Ph: 044 43838063, 9551687011',
  ].join('\n');

  return { subject, text };
}

export async function sendAcknowledgement(args: {
  to: string;
  subject: string;
  inReplyTo?: string;
}): Promise<{ sent: boolean; error?: string }> {
  const address = extractAddress(args.to);
  if (!address) return { sent: false, error: 'No usable reply address' };

  const { subject, text } = buildAcknowledgement({ subject: args.subject });

  try {
    const transport = mailTransport();

    await transport.sendMail({
      from: mailFrom(),
      to: address,
      subject,
      text,
      // Thread the reply under the customer's original message.
      ...(args.inReplyTo
        ? { inReplyTo: args.inReplyTo, references: args.inReplyTo }
        : {}),
    });

    return { sent: true };
  } catch (err: any) {
    return { sent: false, error: err?.message || String(err) };
  }
}
