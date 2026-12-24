/**
 * The one place outbound mail is configured.
 *
 * Four separate files used to build their own transport with `service: 'gmail'`
 * hard-coded. That was fine while everything went out through a gmail.com
 * account, and wrong the moment the company mailbox moved to its own server -
 * changing REQUESTEMAIL to info2@loyaltyautomation.com would have left four
 * places still trying to log in to Google with a cPanel password.
 *
 * So: set SMTP_HOST and mail goes through your own server. Leave it unset and
 * the old Gmail behaviour is kept, so nothing that worked before stops working.
 *
 * Sending from your own server is also better for deliverability here - the
 * domain's SPF record already authorises 103.146.177.139, so mail from
 * info2@loyaltyautomation.com sent through mail.loyaltyautomation.com passes
 * SPF, where the same address sent via Gmail would not.
 */

import nodemailer from 'nodemailer';

export interface MailSettings {
  from: string;
  host?: string;
  port?: number;
  secure?: boolean;
  user: string;
  pass: string;
  via: 'smtp' | 'gmail';
}

export function mailSettings(): MailSettings | null {
  const user = String(process.env.REQUESTEMAIL || '').trim();
  const pass = String(process.env.REQUESTPASSWORD || '').trim();
  if (!user || !pass) return null;

  // A placeholder left in .env is not a password; treating it as one produces
  // a confusing auth failure at send time instead of a clear "not configured".
  if (/^your-|^paste-|changeme/i.test(pass)) return null;

  const host = String(process.env.SMTP_HOST || '').trim();
  const from = String(process.env.MAIL_FROM || user).trim();

  if (!host) {
    return { from, user, pass, via: 'gmail' };
  }

  const port = Number(process.env.SMTP_PORT) || 465;
  return {
    from,
    host,
    port,
    // 465 is implicit TLS; 587 starts plain and upgrades with STARTTLS.
    secure: String(process.env.SMTP_SECURE ?? (port === 587 ? 'false' : 'true')) === 'true',
    user,
    pass,
    via: 'smtp',
  };
}

/** True when mail can actually be sent. Check before offering to send. */
export function mailConfigured(): boolean {
  return mailSettings() !== null;
}

/** The address customers will see. */
export function mailFrom(): string {
  return mailSettings()?.from || '';
}

/**
 * Build a transport, or throw with a message that says what to fix.
 * Callers should catch and surface it rather than letting it 500.
 */
export function mailTransport() {
  const s = mailSettings();
  if (!s) {
    throw new Error(
      'Outbound mail is not configured - set REQUESTEMAIL and a real REQUESTPASSWORD in .env',
    );
  }

  if (s.via === 'gmail') {
    return nodemailer.createTransport({
      service: 'gmail',
      auth: { user: s.user, pass: s.pass },
    });
  }

  return nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.secure,
    auth: { user: s.user, pass: s.pass },
    // Shared hosting often presents the provider's certificate rather than one
    // for your own domain. Same knob as the IMAP side, same warning: only turn
    // verification off knowingly, and never on a hosted server.
    tls: {
      rejectUnauthorized: String(process.env.SMTP_TLS_REJECT_UNAUTHORIZED || 'true') === 'true',
      servername: s.host,
    },
  });
}

/** Connect and authenticate without sending, for a configuration check. */
export async function verifyMail(): Promise<{ ok: boolean; via?: string; from?: string; error?: string }> {
  const s = mailSettings();
  if (!s) return { ok: false, error: 'Outbound mail is not configured' };
  try {
    const t = mailTransport();
    await t.verify();
    return { ok: true, via: s.via === 'smtp' ? `${s.host}:${s.port}` : 'gmail', from: s.from };
  } catch (err: any) {
    return { ok: false, via: s.via, from: s.from, error: err?.message || String(err) };
  }
}
