# Hosting the CRM

Two things get deployed, to two places:

| | lives at | what it is |
|---|---|---|
| Front end | `https://company.loyaltyautomation.com` | static files from `Loyaldup/out/` |
| Back end | `https://back.loyaltyautomation.com` | this Node app, behind TLS |

The front end is a static export: there is no Node process behind it. Every
screen is HTML the browser loads and then fills by calling the back end from
the user's own browser. That is why the back end's CORS list and its TLS
certificate are not details - they are what makes the site work at all.

---

## 1. Build and upload the front end

On your machine, in `D:\Loyalty\Loyaldup`:

```cmd
npm run build:host
```

That script exists so the API URL cannot be got wrong: it sets
`NEXT_PUBLIC_API_URL=https://back.loyaltyautomation.com` for the build. A plain
`npm run build` picks up `.env.local`, which points at `http://localhost:5005`,
and would ship a site that works on your machine and nowhere else.

**Do not run it while `npm run dev` is running.** Both use the `.next` folder
and they corrupt each other - the symptom is a build that dies with
`Cannot find module for page: /favicon.ico`. Stop the dev server first; if a
build has already failed that way, delete `.next` and build again.

Upload **the contents of `out/`** (not the folder itself) into the document root
for `company.loyaltyautomation.com` - on cPanel usually `public_html/company`,
or wherever the subdomain's root is set. It is about 6 MB.

`out/.htaccess` is part of the build and must travel with it. Many FTP clients
hide dotfiles, so check it arrived - without it:

- `http://` visitors are not redirected to `https://`, and every API call then
  fails as mixed content with nothing visible to explain why;
- a deep link such as `/admin/AllLeadEnquiry` 404s on a hard refresh;
- browsers cache the HTML and a later deploy reaches nobody.

Routes are exported as directories (`admin/AllLeadEnquiry/index.html`) so any
static host serves them without configuration. That is what `trailingSlash: true`
in `next.config.mjs` is for; leave it on.

## 2. Set up the back end

**Any Node 18+ will do.** `src/` used to be TypeScript, loaded by `app.js`
through Node's own type stripping (`require('./src/modules/.../x.ts')`), which
pinned the app to Node 22.18 or newer - above what cPanel's Node selector
usually offers, and the first thing to check when the app would not boot. Those
modules are plain CommonJS JavaScript now, so that floor is gone and ordinary
cPanel Node hosting is enough. No build step, no `tsc`, no `dist/`.

```bash
cd /path/to/Loyaldupbackend
npm ci --omit=dev          # or npm install
cp .env.example .env       # then fill it in
```

Every key is listed in `.env.example` with a comment. Two matter most:

```
JWT_SECRET = <32+ random characters - the app will not start without it>
MONGODB    = <the Atlas connection string>
```

Generate the secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Run it under a process manager so it survives a crash and a reboot:

```bash
npm install -g pm2
pm2 start app.js --name loyalty-api
pm2 save && pm2 startup
```

Then put TLS in front of it. The app listens on `PORT` (5005) over plain HTTP
and must not be exposed directly - terminate HTTPS at nginx/Apache and proxy
through:

```nginx
server {
  server_name back.loyaltyautomation.com;
  client_max_body_size 20m;        # quotation PDFs and employee documents
  location / {
    proxy_pass http://127.0.0.1:5005;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

`https://company.loyaltyautomation.com` is already in the CORS allow-list in
`app.js`. Anything else that needs to call the API goes in `CORS_ORIGINS` as a
comma-separated list - do not widen the code.

## 3. Before you go live: rotate the credentials

`.env` was committed to this repository, so **every secret it has ever held is
in git history**. Untracking it (below) stops the next leak; it does not undo
this one. Rotate all of these:

- MongoDB Atlas database user password
- the `info2@` mailbox password (it is both `REQUESTPASSWORD` and `IMAP_PASSWORD`)
- `GROQ_API_KEY` and `GEMINI_API_KEY`
- `INTAKE_SECRET`
- `JWT_SECRET` - it was a literal in the source until now, so anyone with the
  repository could mint a token for any role, `md` included, with no password.
  Changing it signs everyone out once, which is the expected cost.

Then stop tracking the file:

```bash
git rm --cached .env
git commit -m "Stop tracking .env; secrets move to the environment"
```

`.gitignore` already covers `.env`, `.env.*` and `Assests/`. The commit is yours
to make.

## 4. Employee documents still live on the backend's disk

**This blocks a clean deployment.** Registration uploads - `Fileupload` and
`profileimg`, which are identity and HR documents - are written to
`Loyaldupbackend/Assests/` by `multer.diskStorage` and served publicly from
`/api/uploads/` with no authentication (`router.use('/uploads', express.static(...))`
in `router/SalesTeam.js`). Today that is 211 files, about 520 MB.

Two separate problems:

1. **They do not survive a redeploy.** The folder is inside the app directory.
   Rebuild or move the backend and the documents are gone - there is no second
   copy. Copy `Assests/` off this machine before anything else happens.
2. **Anyone with a URL can read them.** `/api/uploads/1737884439258.pdf` needs
   no token, and the filenames are timestamps - guessable by brute force.

The fix agreed earlier is object storage - DigitalOcean Spaces was named, any
S3-compatible store works - with signed, expiring URLs instead of a public path.
That is a change in `router/SalesTeam.js` plus a one-off migration of the 211
existing files. It has not been started.

## 5. Verify the deployment

The health check can be pointed at the hosted environment:

```cmd
set CHECK_BASE=https://back.loyaltyautomation.com
set CHECK_FRONTEND=https://company.loyaltyautomation.com
node scripts\check-all.js
```

It signs its own token, so it only works while your machine and the server
share the same `JWT_SECRET`. Run it from the server itself (with no
`CHECK_BASE`) if they differ.

Then check by hand, because no script covers these:

- sign in, and confirm the browser console shows calls to
  `back.loyaltyautomation.com` and no CORS errors;
- open a deep link directly, e.g.
  `https://company.loyaltyautomation.com/SaleteamDasboard/Pipeline/` - a 404
  here means `.htaccess` did not upload;
- press **Scan Email** on Email Leads;
- send one quotation PDF to a real address.

## 6. Things that will bite

- **`IMAP_TLS_REJECT_UNAUTHORIZED` and `SMTP_TLS_REJECT_UNAUTHORIZED` must stay
  `true` on the server.** They are only ever set false to work around Avast
  intercepting TLS on the development machine (see `GMAIL-INTAKE.md`). On a
  server a verification failure is a real problem, not a local quirk.
- **Puppeteer** is a dependency and needs Chrome's shared libraries present on
  the host. On a bare VPS install them, or PDF generation fails at runtime with
  a missing-library error rather than at startup.
- **Atlas network access** must allow the server's IP. A backend that never
  prints `Database connected` is usually this, not a bad password.
- **The Gmail Apps Script path** (`INTAKE_SECRET`, the tunnel scripts) now has a
  real public URL, so the tunnel is no longer needed for it. The mailbox in use
  (`info2@`) is on your own server, so IMAP remains the path that works.

