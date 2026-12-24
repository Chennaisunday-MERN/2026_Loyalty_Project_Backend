/**
 * Puts the local backend on the public internet so the Gmail Apps Script can
 * reach it, and prints the exact CONFIG block to paste into the script.
 *
 *   node scripts/start-tunnel.js
 *
 * A Cloudflare quick tunnel issues a NEW random hostname every time it starts,
 * so CONFIG.ENDPOINT in gmail-intake.gs has to be updated on every restart.
 * That is what this script is for - it waits for the hostname, checks that
 * /api/intake/ping actually answers through it, then shows you what to paste.
 *
 * Leave it running. Ctrl+C closes the tunnel.
 *
 * This is for demos and testing. Production wants real hosting at a stable
 * hostname - see GMAIL-INTAKE.md.
 */
require('dotenv').config();

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 5005;
const SECRET = process.env.INTAKE_SECRET || '';

/** cloudflared is not on PATH by default on Windows, so look where we put it. */
function findCloudflared() {
  if (process.env.CLOUDFLARED) return process.env.CLOUDFLARED;
  const candidates = [
    path.join(process.env.USERPROFILE || process.env.HOME || '', 'bin', 'cloudflared.exe'),
    path.join(process.env.USERPROFILE || process.env.HOME || '', 'bin', 'cloudflared'),
    'C:\Program Files (x86)\cloudflared\cloudflared.exe',
    'C:\Program Files\cloudflared\cloudflared.exe',
  ];
  for (const c of candidates) {
    try { if (c && fs.existsSync(c)) return c; } catch { /* keep looking */ }
  }
  return 'cloudflared';   // hope it is on PATH
}

const line = (c = '─') => console.log('  ' + c.repeat(74));

(async () => {
  if (!SECRET) {
    console.error('\n  INTAKE_SECRET is not set in .env — the Apps Script could not authenticate.\n');
    process.exit(1);
  }

  // A tunnel to a dead port looks like it works until the first POST fails.
  try {
    const res = await fetch(`http://localhost:${PORT}/`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    console.error(`\n  Nothing is answering on http://localhost:${PORT} (${err.message}).`);
    console.error('  Start the backend first:  node app.js\n');
    process.exit(1);
  }

  const bin = findCloudflared();
  console.log(`\n  Starting tunnel to http://localhost:${PORT} …`);

  const child = spawn(bin, [
    'tunnel', '--url', `http://localhost:${PORT}`, '--no-autoupdate',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  child.on('error', (err) => {
    console.error(`\n  Could not run cloudflared (${bin}): ${err.message}`);
    console.error('  Install it, or set CLOUDFLARED to its full path.\n');
    process.exit(1);
  });

  let url = null;
  let announced = false;

  const onChunk = async (buf) => {
    const text = buf.toString();
    const found = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (found && !url) {
      url = found[0];
      await announce();
    }
    // Keep cloudflared's own errors visible; its routine INF noise is not useful.
    if (/ERR|WRN/.test(text)) process.stderr.write(text);
  };

  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);

  async function announce() {
    if (announced) return;
    announced = true;

    // Cloudflare needs a moment to route the new hostname.
    let ping = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const res = await fetch(`${url}/api/intake/ping`, { headers: { 'X-Intake-Secret': SECRET } });
        if (res.ok) { ping = await res.json(); break; }
        if (res.status === 401) {
          console.error('\n  Reached the backend, but it rejected the secret (401).');
          console.error('  INTAKE_SECRET in .env is not what the server is running with.\n');
          break;
        }
      } catch { /* not routed yet */ }
      await new Promise((r) => setTimeout(r, 2000));
    }

    console.log();
    line('═');
    console.log('  BACKEND IS NOW ON THE PUBLIC INTERNET');
    line('═');
    console.log();
    console.log('  ' + url);
    console.log();

    if (ping) {
      const models = (ping.providers || []).map((p) => `${p.provider} (${p.model})`).join('  ->  ');
      console.log('  verified through the tunnel:');
      console.log('    /api/intake/ping   HTTP 200, extraction ' + ping.extraction);
      console.log('    model chain        ' + (models || 'none'));
    } else {
      console.log('  WARNING: the tunnel is up but /api/intake/ping did not answer through it.');
      console.log('  Check the backend is still running before pointing Gmail at this URL.');
    }

    console.log();
    line();
    console.log('  Paste this into CONFIG at the top of gmail-intake.gs:');
    line();
    console.log();
    console.log('  var CONFIG = {');
    console.log(`    ENDPOINT: '${url}/api/intake/email',`);
    console.log(`    SECRET: '${SECRET}',`);
    console.log("    LABEL: 'CRM/Enquiries',");
    console.log('    MAX_AGE_DAYS: 3,');
    console.log('    MAX_PER_RUN: 25,');
    console.log('  };');
    console.log();
    line();
    console.log('  Then in the Apps Script editor run testConnection, then installTrigger.');
    console.log('  This hostname dies with this process and a restart issues a new one,');
    console.log('  so ENDPOINT must be re-pasted every time you restart the tunnel.');
    line();
    console.log();
  }

  const shutdown = () => {
    console.log('\n  Closing the tunnel. The backend keeps running.\n');
    child.kill();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  child.on('exit', (code) => {
    console.log(`\n  cloudflared exited (code ${code}). The tunnel is closed.\n`);
    process.exit(code || 0);
  });
})();
