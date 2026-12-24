# Connecting a mailbox to the CRM

There are two ways in, and they are very different in what they need from you.

| | Gmail + Apps Script | IMAP (Scan Email) |
|---|---|---|
| Direction | Google pushes to us | the CRM pulls |
| Needs a public backend URL | **yes** (tunnel or hosting) | **no** |
| Works with | a Gmail / Workspace account | any mailbox: cPanel, Zoho, Workspace |
| Latency | 5 minutes (trigger minimum) | instant when a person presses Scan |
| Setup | script, label, filter, trigger | three lines in `.env` |

`info2@loyaltyautomation.com` is hosted on your own server (the domain's MX
points at `103.146.177.139`, not Google), so **Apps Script cannot read it** —
use the IMAP path below. The Gmail path stays documented further down because
it is what `cs.jobnadu@gmail.com` currently uses.

---

# IMAP: the CRM reads the mailbox itself

A person opens **Sales → Email Leads** and presses **Scan Email**. The backend
connects out to the mail server, reads recent messages, and captures anything
it has not seen before. Nothing in the mailbox is modified — no message is
marked read, moved, flagged or deleted.

Scanning twice is safe and free: messages are recognised by their `Message-ID`
header *before* any model is called, so a repeat scan creates no drafts and
spends no tokens.

## Setting it up

Get the values from **cPanel → Email Accounts → Connect Devices**, then fill in
`.env`:

```
IMAP_HOST = mail.loyaltyautomation.com
IMAP_PORT = 993
IMAP_USER = info2@loyaltyautomation.com
IMAP_PASSWORD = <the mailbox password>
IMAP_MAILBOX = INBOX
IMAP_SCAN_DAYS = 3
IMAP_MAX_PER_SCAN = 25
```

Restart the backend, then check it from the command line before touching the UI:

```
node scripts/check-imap.js          # connect only — read-only, no database, no model
node scripts/check-imap.js --scan   # actually capture anything new
```

`check-imap.js` exists to separate "the mailbox is unreachable" from "the
mailbox is fine but there is nothing new in it". Those look identical in the UI
and have completely different fixes.

## Who can scan

`POST /api/intake/scan` and `GET /api/intake/mailbox` are staff endpoints,
authenticated by the normal CRM token and limited to **Lead filler**, **md**
and **sales head**. They do not use `INTAKE_SECRET` — that is only for the
Apps Script push.

## TLS on this machine: Avast is intercepting IMAP

A scan from this development machine currently fails with
`unable to verify the first certificate`. The cause is local, not the server:

```
subject : www.demo.loyaltyautomation.com  (SANs include *.loyaltyautomation.com)
issuer  : Avast Web/Mail Shield Untrusted Root
```

Avast's Mail Shield is terminating the TLS connection and re-signing it. Two
things follow from that issuer name:

1. **Avast is in the middle.** Node sees Avast's certificate, not your server's.
2. **Avast itself could not validate your server's certificate** — it signs with
   its *Untrusted* Root in that case, and with `Avast Web/Mail Shield Root`
   (which *is* trusted, and is in the Windows store) otherwise.

The real certificate looks healthy — a wildcard for `*.loyaltyautomation.com`
valid 27 Nov 2026 to 25 Feb 2027, a 90-day window that says Let's Encrypt. The
most likely reason Avast rejected it is an **incomplete chain**: cPanel serving
the leaf without the Let's Encrypt intermediate.

Fix it in this order, best first:

1. **Exclude the mail server from Avast's Mail Shield SSL scanning**, or turn
   Mail Shield off. Node then sees the real certificate and you learn whether
   the server chain is actually sound.
2. **If it still fails, the chain really is incomplete.** In cPanel open
   **SSL/TLS Status** and re-run AutoSSL so the full chain is installed.
3. **Only as a local-development last resort**, set
   `IMAP_TLS_REJECT_UNAUTHORIZED = false` in `.env`. This turns off certificate
   verification for the IMAP connection, which means a mailbox password and your
   customers' mail travel over a connection nothing is authenticating. Never
   carry this setting to a hosted environment — there is no Avast there, and if
   verification fails on a server it is a real problem.

---

# Connecting the Gmail mailbox to the CRM

How an enquiry email becomes a reviewable draft, and what you have to do once
to make that happen.

## The shape of it

```
enquiry@... mailbox          Apps Script             your backend
  new mail arrives   ->   pollInbox, every 5 min  ->  POST /api/intake/email
                          (runs as the mailbox        + X-Intake-Secret header
                           owner, inside Gmail)
                                                         |
                                                   Groq reads it, Gemini
                                                   covers if Groq is down
                                                         |
                                                   draft in Email Leads,
                                                   waiting for a person
```

There is no Google Cloud project, no OAuth client and no consent screen. The
script runs inside the mailbox it reads, so it already has permission. The only
credential anywhere in this path is `INTAKE_SECRET`, shared between the script
and the backend.

## What you need before you start

| Thing | Where it lives | Current value |
|---|---|---|
| Backend URL reachable from the internet | `CONFIG.ENDPOINT` in the script | `https://back.loyaltyautomation.com/api/intake/email` |
| Shared secret | `INTAKE_SECRET` in `.env`, `CONFIG.SECRET` in the script | set |
| Gmail label | created by hand in Gmail | `CRM/Enquiries` |

The backend must be publicly reachable. Apps Script runs on Google's servers, so
it cannot see `localhost`.

### Demo: tunnel the local backend

`cloudflared` is installed at `C:\Users\Siva\bin\cloudflared.exe`. With the
backend already running on 5005:

```
node scripts/start-tunnel.js
```

It opens the tunnel, waits for Cloudflare to route the hostname, checks that
`/api/intake/ping` really answers through it, and prints the exact `CONFIG`
block to paste into the script. Leave it running; Ctrl+C closes the tunnel and
leaves the backend up.

A quick tunnel issues a **new random hostname every time it starts**, so
`CONFIG.ENDPOINT` must be re-pasted on every restart, and the tunnel dies when
the machine sleeps. That is the whole reason it is a demo tool and not the
answer.

### Production: real hosting

Apps Script polls every five minutes, indefinitely, so the endpoint has to be up
whether or not anyone's laptop is. Host the backend at a stable hostname
(`https://back.loyaltyautomation.com`), set `CONFIG.ENDPOINT` to it once, and
the script never needs touching again.

### What a tunnel exposes

A tunnel publishes the **whole API**, not just `/api/intake`. One route is worth
knowing about before you open one:

- `POST /api-quotation/send-pdf` has **no authentication**. It takes a
  caller-supplied recipient, subject, body and a 15 MB attachment, and sends it
  from the company Gmail account - an open mail relay on your own address to
  anyone who finds the hostname. It currently fails anyway because
  `REQUESTPASSWORD` is still the placeholder, but it starts working the moment
  you set a real app password. Put `verifyToken` on it before that happens.

The other unauthenticated routes are the expected ones: `/api/login`,
`/api-password/forgetpassword-request`, `/api-password/reset-password/:token`,
`/api/adminregistration` (already guarded - it only works while no head account
exists), and some read-only product and work-visit lists.

Quick-tunnel hostnames are random and unlisted, but they are not secret. Close
the tunnel when the demo is over.

## The steps

1. **Create the label.** In the enquiry Gmail account, make a label called
   `CRM/Enquiries`. Add a filter so enquiry mail gets it automatically — or
   label it by hand while you are testing.

2. **Create the script.** Sign in to that same Gmail account, go to
   <https://script.google.com> → **New project**. Delete the sample code, paste
   in `scripts/gmail-intake.gs`, and name the project "Loyalty CRM intake".

3. **Fill in CONFIG** at the top of the script — `ENDPOINT`, `SECRET` and
   `LABEL`. The secret must match `INTAKE_SECRET` in the backend `.env`
   character for character.

4. **Run `testConnection` once.** Google will ask you to authorise the script to
   read your Gmail and make network calls; approve it. This is the only consent
   prompt in the whole setup. The execution log should print:

   ```
   HTTP 200
   {"ok":true,"extraction":"enabled","providers":[
     {"provider":"groq","model":"openai/gpt-oss-120b"},
     {"provider":"gemini","model":"gemini-2.5-flash-lite"}]}
   ```

   `HTTP 401` means the secret does not match. A connection error means the
   endpoint is not reachable from the public internet.

5. **Run `installTrigger` once.** That schedules `pollInbox` every 5 minutes.
   The log confirms it. You are done.

6. **Test it for real.** Send an enquiry to the mailbox from another account,
   label it `CRM/Enquiries`, and either wait 5 minutes or run `pollInbox` by
   hand. The draft appears in the CRM under **Sales → Email Leads**, which only
   a user with the `Lead filler` role can open.

**To stop it:** in the script, open Triggers (clock icon) and delete the
`pollInbox` trigger.

## Things worth knowing

- **Retries are safe.** If a POST fails, the script does not record the message
  id, so the next run tries again. The backend keys on `gmailMessageId` and
  returns the existing draft with `duplicate: true` rather than making a second
  copy.
- **First run does not replay history.** `MAX_AGE_DAYS` (3) ignores anything
  older, so turning the script on does not import years of mail.
- **It never reads its own sends.** Messages from the mailbox's own address are
  skipped.
- **Capture never depends on the model.** If both providers are down, the email
  is still stored as a draft with every field blank for a person to fill. An
  outage costs you typing, not leads.
- **Auto-acknowledgement is off.** `AUTO_ACKNOWLEDGE=false` in `.env`. Turning
  it on emails customers without anyone pressing a button, so it is a decision,
  not a default. The text is a fixed template with no prices and no delivery
  promises.
- **The model never acts.** It does not send mail, set a price, or create the
  enquiry. A person presses Create Enquiry.

## Checking it afterwards

```
# put the local backend on the internet and print the CONFIG to paste
node scripts/start-tunnel.js

# is extraction configured, and which model is primary
curl -H "X-Intake-Secret: $INTAKE_SECRET" https://back.loyaltyautomation.com/api/intake/ping

# both providers, failover, and graceful degradation - makes real API calls
node scripts/check-llm.js

# one realistic enquiry end to end, start to assignment
node scripts/demo-pipeline.js
```

In the CRM, each draft shows which model read it ("Read by groq"), so a
disputed reading can be traced to a specific provider and model.
