/**
 * Intake endpoints. Two ways in, one pipeline behind them.
 *
 *   POST /email  - pushed to us. A Google Apps Script running inside a Gmail
 *                  account posts each new message, authenticated by a shared
 *                  secret. Needs this backend to be publicly reachable.
 *
 *   POST /scan   - pulled by us. Reads the company mailbox over IMAP when a
 *                  person presses Scan in the CRM, authenticated as staff.
 *                  Needs no public endpoint at all.
 *
 * Both are thin adapters over captureMessage() in store.ts, so a lead captured
 * one way is identical to the same lead captured the other.
 *
 * Mounted at /api/intake.
 */

import crypto from 'crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { providerChain, groqModel, geminiModel } from './llm.ts';
import { captureMessage } from './store.ts';
import { scanMailbox, testConnection, imapSettings } from './imap.ts';
// The CommonJS middleware; a default import yields module.exports.
import verifyToken from '../../../VerifyToken.js';

const router = express.Router();

/** Constant-time comparison so the secret cannot be guessed by timing. */
function secretMatches(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireIntakeSecret(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.INTAKE_SECRET || '';
  if (!expected) {
    return res.status(503).json({
      message: 'INTAKE_SECRET is not configured on the server, so intake is disabled.',
    });
  }
  if (!secretMatches(req.header('X-Intake-Secret') || undefined, expected)) {
    return res.status(401).json({ message: 'Invalid intake secret' });
  }
  next();
}

interface IntakeBody {
  messageId?: string;
  threadId?: string;
  from?: string;
  to?: string;
  subject?: string;
  receivedAt?: string;
  body?: string;
}

router.post('/email', requireIntakeSecret, async (req: Request, res: Response) => {
  const payload = (req.body || {}) as IntakeBody;
  const messageId = String(payload.messageId || '').trim();

  if (!messageId) {
    return res.status(400).json({ message: 'messageId is required' });
  }

  try {
    // Everything below this adapter is shared with the IMAP scan - see store.ts.
    const outcome = await captureMessage({
      messageId,
      threadId: payload.threadId || '',
      from: String(payload.from || ''),
      to: String(payload.to || ''),
      subject: String(payload.subject || ''),
      receivedAt: String(payload.receivedAt || new Date().toISOString()),
      body: String(payload.body || ''),
      source: 'gmail',
    });

    if (outcome.duplicate) {
      return res.status(200).json({
        message: 'Already received',
        draftId: outcome.draftId,
        duplicate: true,
      });
    }

    return res.status(201).json({
      message: 'Stored for review',
      draftId: outcome.draftId,
      acknowledged: outcome.acknowledged,
      acknowledgement: outcome.acknowledgement,
      classification: outcome.classification,
      confidence: outcome.confidence,
      provider: outcome.provider,
      model: outcome.model,
      latencyMs: outcome.latencyMs,
      missingFields: outcome.missingFields,
      droppedFields: outcome.droppedFields,
      requestedItems: outcome.requestedItems,
    });
  } catch (err: any) {
    console.error('intake/email failed:', err);
    return res.status(500).json({ message: 'Could not store the email', error: err?.message });
  }
});

/* ---------------------------------------------------------------------- *
 * IMAP: the CRM pulls mail itself.
 *
 * Unlike /email these are driven by a person pressing Scan in the CRM, so
 * they are authenticated as staff rather than by the shared intake secret.
 * ---------------------------------------------------------------------- */

const SCAN_ROLES = ['Lead filler', 'md', 'sales head'];

function requireScanRole(req: Request, res: Response, next: NextFunction) {
  const role = (req as any).user?.role;
  if (!SCAN_ROLES.includes(role)) {
    return res.status(403).json({ message: 'You are not allowed to scan the mailbox' });
  }
  next();
}

/** Is the mailbox reachable, and as whom? */
router.get('/mailbox', verifyToken, requireScanRole, async (_req: Request, res: Response) => {
  const configured = Boolean(imapSettings());
  const result = configured
    ? await testConnection()
    : { ok: false, error: 'IMAP is not configured (IMAP_HOST / IMAP_USER / IMAP_PASSWORD)' };
  return res.status(200).json({ configured, ...result });
});

/**
 * Read the mailbox now and capture anything new.
 *
 * Read-only and idempotent: nothing in the mailbox is modified, and messages
 * already captured are recognised before any model is called, so pressing
 * Scan twice costs nothing and creates nothing.
 */
router.post('/scan', verifyToken, requireScanRole, async (req: Request, res: Response) => {
  try {
    const sinceDays = req.body?.sinceDays != null ? Number(req.body.sinceDays) : undefined;
    const max = req.body?.max != null ? Number(req.body.max) : undefined;

    const result = await scanMailbox({
      sinceDays: Number.isFinite(sinceDays as number) ? sinceDays : undefined,
      max: Number.isFinite(max as number) ? max : undefined,
    });

    // An unreachable mailbox is a configuration problem, not a server fault -
    // say so with a status and a message the UI can show the user directly.
    if (!result.ok) {
      return res.status(502).json({
        message: 'Could not read the mailbox',
        error: result.error,
        host: result.host,
        user: result.user,
        mailbox: result.mailbox,
      });
    }

    const n = result.captured.length;
    return res.status(200).json({
      message: n ? 'Captured ' + n + ' new enquir' + (n === 1 ? 'y' : 'ies') : 'No new mail',
      host: result.host,
      user: result.user,
      mailbox: result.mailbox,
      examined: result.examined,
      newCount: n,
      duplicates: result.duplicates,
      skipped: result.skipped,
      ms: result.ms,
      captured: result.captured.map((c) => ({
        draftId: c.draftId,
        subject: c.subject,
        from: c.from,
        classification: c.classification,
        confidence: c.confidence,
        provider: c.provider,
        model: c.model,
        missingFields: c.missingFields,
        requestedItems: c.requestedItems,
      })),
    });
  } catch (err: any) {
    console.error('intake/scan failed:', err);
    return res.status(500).json({ message: 'Scan failed', error: err?.message });
  }
});

/** Lets the Apps Script confirm its secret and URL before it starts posting. */
router.get('/ping', requireIntakeSecret, (_req: Request, res: Response) => {
  const chain = providerChain();
  res.status(200).json({
    ok: true,
    extraction: chain.length ? 'enabled' : 'disabled (no GROQ_API_KEY or GEMINI_API_KEY)',
    // In order. The first one that answers wins; the rest are failover.
    providers: chain.map((p) => ({
      provider: p,
      model: p === 'groq' ? groqModel() : geminiModel(),
    })),
    imap: Boolean(imapSettings()),
  });
});

export default router;
