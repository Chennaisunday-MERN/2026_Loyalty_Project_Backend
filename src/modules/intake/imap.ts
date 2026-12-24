/**
 * Reading enquiries straight from the company mailbox over IMAP.
 *
 * The Gmail path needs Google to push to us, which means the backend has to be
 * publicly reachable. This one connects outward instead, so it works from a
 * laptop behind a router with no tunnel at all.
 *
 * It is deliberately read-only: nothing is marked seen, moved, flagged or
 * deleted. Deduplication is by the RFC 5322 Message-ID, checked before any
 * model is called, so re-scanning the same mailbox is cheap and harmless.
 * A scan you can run twice without consequence is a scan people will press.
 */

import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { captureMessage, alreadyCaptured } from './store.ts';
import type { CaptureOutcome } from './store.ts';

export interface ImapSettings {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  mailbox: string;
  rejectUnauthorized: boolean;
}

export interface ScanOptions {
  sinceDays?: number;
  max?: number;
}

export interface SkippedMessage {
  subject: string;
  from: string;
  reason: string;
}

export interface ScanResult {
  ok: boolean;
  error?: string;
  mailbox: string;
  host: string;
  user: string;
  examined: number;
  captured: CaptureOutcome[];
  duplicates: number;
  skipped: SkippedMessage[];
  ms: number;
}

export function imapSettings(): ImapSettings | null {
  const host = String(process.env.IMAP_HOST || '').trim();
  const user = String(process.env.IMAP_USER || '').trim();
  const pass = String(process.env.IMAP_PASSWORD || '').trim();
  if (!host || !user || !pass) return null;

  const port = Number(process.env.IMAP_PORT) || 993;

  return {
    host,
    user,
    pass,
    port,
    // Port 993 is implicit TLS; 143 upgrades with STARTTLS instead.
    secure: String(process.env.IMAP_SECURE ?? (port === 143 ? 'false' : 'true')) === 'true',
    mailbox: String(process.env.IMAP_MAILBOX || 'INBOX').trim(),
    // Shared hosting often presents the provider's certificate rather than one
    // for your own domain. Default to verifying; let it be turned off knowingly.
    rejectUnauthorized: String(process.env.IMAP_TLS_REJECT_UNAUTHORIZED || 'true') === 'true',
  };
}

function connect(s: ImapSettings): ImapFlow {
  return new ImapFlow({
    host: s.host,
    port: s.port,
    secure: s.secure,
    auth: { user: s.user, pass: s.pass },
    logger: false,
    tls: { rejectUnauthorized: s.rejectUnauthorized, servername: s.host },
  });
}

/** IMAP errors are terse; say what a person can actually do about them. */
function describe(err: any): string {
  const raw = String(err?.responseText || err?.message || err);
  if (/AUTHENTICATIONFAILED|Invalid credentials|LOGIN failed/i.test(raw)) {
    return 'Mailbox rejected the username or password (' + raw + ')';
  }
  if (/self.signed|unable to verify|certificate/i.test(raw)) {
    return 'TLS certificate not trusted (' + raw + '). If this is shared hosting presenting '
      + 'the provider certificate rather than your own, set IMAP_TLS_REJECT_UNAUTHORIZED=false.';
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(raw)) return 'Cannot resolve IMAP_HOST (' + raw + ')';
  if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET/i.test(raw)) {
    return 'Could not reach the mail server on that port (' + raw + ')';
  }
  if (/NONEXISTENT|Mailbox does not exist/i.test(raw)) return 'No such mailbox (' + raw + ')';
  return raw;
}

/** Does the mailbox accept our credentials? Used by the UI before a scan. */
export async function testConnection(): Promise<{
  ok: boolean; error?: string; host?: string; user?: string; mailbox?: string; total?: number;
}> {
  const s = imapSettings();
  if (!s) {
    return { ok: false, error: 'IMAP is not configured (IMAP_HOST / IMAP_USER / IMAP_PASSWORD)' };
  }

  const client = connect(s);
  try {
    await client.connect();
    const box = await client.mailboxOpen(s.mailbox, { readOnly: true });
    return { ok: true, host: s.host, user: s.user, mailbox: s.mailbox, total: box.exists };
  } catch (err: any) {
    return { ok: false, error: describe(err), host: s.host, user: s.user, mailbox: s.mailbox };
  } finally {
    try { await client.logout(); } catch { /* already gone */ }
  }
}

/** The sender's address, lowercased, or '' if the header is unusable. */
function addressOf(value: any): string {
  const text = value?.value?.[0]?.address || value?.text || '';
  return String(text).trim().toLowerCase();
}

/** One message off the wire, before anything decides what it is. */
export interface RawMessage {
  messageId: string;
  inReplyTo: string;
  references: string[];
  from: string;
  fromAddress: string;
  to: string;
  subject: string;
  receivedAt: string;
  body: string;
}

export interface ReadResult {
  ok: boolean;
  error?: string;
  mailbox: string;
  host: string;
  user: string;
  examined: number;
  messages: RawMessage[];
  skipped: SkippedMessage[];
  ms: number;
}

/**
 * Read recent mail and hand it back parsed, deciding nothing about it.
 *
 * Both scanners need the same thing from the mailbox - connect, search by
 * date, newest first, capped, parsed - and differ only in what they do with
 * each message: intake turns strangers into lead drafts, reply detection ties
 * known customers to the offers they are answering. Keeping the connection,
 * the TLS handling and the error wording in one place means a mailbox that
 * works for one scan works for both, and an IMAP problem is explained the same
 * way whichever screen the person is on.
 *
 * Still read-only: nothing is marked seen, moved, flagged or deleted.
 */
export async function readRecent(opts: ScanOptions = {}): Promise<ReadResult> {
  const started = Date.now();
  const s = imapSettings();

  const base: ReadResult = {
    ok: false,
    mailbox: s?.mailbox || '',
    host: s?.host || '',
    user: s?.user || '',
    examined: 0,
    messages: [],
    skipped: [],
    ms: 0,
  };

  if (!s) {
    return {
      ...base,
      error: 'IMAP is not configured (IMAP_HOST / IMAP_USER / IMAP_PASSWORD)',
      ms: Date.now() - started,
    };
  }

  const sinceDays = Number(opts.sinceDays ?? process.env.IMAP_SCAN_DAYS ?? 3);
  const max = Number(opts.max ?? process.env.IMAP_MAX_PER_SCAN ?? 25);
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);

  const client = connect(s);
  const messages: RawMessage[] = [];
  const skipped: SkippedMessage[] = [];
  let examined = 0;

  try {
    await client.connect();
    await client.mailboxOpen(s.mailbox, { readOnly: true });

    const uids = (await client.search({ since }, { uid: true })) || [];
    // Newest first, then cap - a busy mailbox should surface today's mail.
    const take = uids.slice(-max).reverse();

    for (const uid of take) {
      examined++;
      try {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg || !msg.source) {
          skipped.push({ subject: '(uid ' + uid + ')', from: '', reason: 'Message body could not be fetched' });
          continue;
        }
        const parsed = await simpleParser(msg.source);
        const refs = parsed.references;
        messages.push({
          messageId: String(parsed.messageId || '').trim(),
          inReplyTo: String((parsed as any).inReplyTo || '').trim(),
          references: Array.isArray(refs) ? refs.map(String) : refs ? [String(refs)] : [],
          from: String(parsed.from?.text || ''),
          fromAddress: addressOf(parsed.from),
          to: String(parsed.to?.text || s.user),
          subject: String(parsed.subject || '(no subject)'),
          receivedAt: (parsed.date || new Date()).toISOString(),
          body: String(parsed.text || parsed.html || ''),
        });
      } catch (err: any) {
        skipped.push({ subject: '(uid ' + uid + ')', from: '', reason: 'Could not read message: ' + describe(err) });
      }
    }

    return { ...base, ok: true, examined, messages, skipped, ms: Date.now() - started };
  } catch (err: any) {
    return {
      ...base,
      ok: false,
      error: describe(err),
      examined,
      messages,
      skipped,
      ms: Date.now() - started,
    };
  } finally {
    try { await client.logout(); } catch { /* already gone */ }
  }
}

/**
 * Read recent mail and capture anything not already in the queue.
 *
 * Messages are examined newest-first so that a capped scan of a busy mailbox
 * returns the enquiries people are actually waiting on.
 */
export async function scanMailbox(opts: ScanOptions = {}): Promise<ScanResult> {
  const started = Date.now();
  const read = await readRecent(opts);

  const base: ScanResult = {
    ok: read.ok,
    error: read.error,
    mailbox: read.mailbox,
    host: read.host,
    user: read.user,
    examined: read.examined,
    captured: [],
    duplicates: 0,
    skipped: [...read.skipped],
    ms: Date.now() - started,
  };

  if (!read.ok) return base;

  const self = String(read.user || '').toLowerCase();
  const captured: CaptureOutcome[] = [];
  const skipped: SkippedMessage[] = [...read.skipped];
  let duplicates = 0;

  for (const m of read.messages) {
    // Never turn our own outgoing mail into a lead.
    if (m.fromAddress && m.fromAddress === self) {
      skipped.push({ subject: m.subject, from: m.from, reason: 'Sent by this mailbox itself' });
      continue;
    }

    // Without a Message-ID there is no stable dedup key, and a rescan would
    // create a second draft every time. Better to leave it for a human.
    if (!m.messageId) {
      skipped.push({ subject: m.subject, from: m.from, reason: 'No Message-ID header, cannot deduplicate safely' });
      continue;
    }

    // Checked before extracting, so a rescan costs no model call.
    if (await alreadyCaptured(m.messageId)) {
      duplicates++;
      continue;
    }

    try {
      captured.push(await captureMessage({
        messageId: m.messageId,
        threadId: m.inReplyTo || m.references[0] || '',
        from: m.from,
        to: m.to,
        subject: m.subject,
        receivedAt: m.receivedAt,
        body: m.body,
        source: 'imap',
      }));
    } catch (err: any) {
      skipped.push({ subject: m.subject, from: m.from, reason: 'Capture failed: ' + (err?.message || String(err)) });
    }
  }

  return { ...base, captured, duplicates, skipped, ms: Date.now() - started };
}
