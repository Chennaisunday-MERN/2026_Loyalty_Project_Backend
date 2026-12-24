/**
 * Gmail → CRM intake, running as a Google Apps Script inside your own Gmail
 * account. No Google Cloud project, no OAuth client, no consent screen, no API
 * keys to rotate. Free.
 *
 * ── SETUP ────────────────────────────────────────────────────────────────
 * 1. Sign in to the Gmail account that receives enquiries.
 * 2. Go to  https://script.google.com  →  New project.
 * 3. Delete the sample code, paste this file in, and rename the project
 *    "Loyalty CRM intake".
 * 4. Edit the three values in CONFIG below.
 * 5. Run `testConnection` once. Google will ask you to authorise the script to
 *    read your Gmail and make network calls — approve it. The execution log
 *    should print  ok: true.
 * 6. Run `installTrigger` once. That schedules `pollInbox` every 5 minutes.
 * 7. In Gmail, create a filter so enquiry mail gets the label in CONFIG.LABEL
 *    (or point the account at enquiry@loyaltyautomation.com and label it all).
 *
 * To stop it: Triggers (clock icon) → delete the trigger.
 * ─────────────────────────────────────────────────────────────────────────
 */

var CONFIG = {
  // Your backend, reachable from the public internet.
  ENDPOINT: 'https://back.loyaltyautomation.com/api/intake/email',

  // Must match INTAKE_SECRET in the backend .env exactly.
  SECRET: '9d97091b4e9f6cf470f344776209cca43432b1d3f81d6e1a',

  // Only threads carrying this Gmail label are sent. Create it in Gmail first.
  // Use 'INBOX' to send everything that arrives (not recommended).
  LABEL: 'CRM/Enquiries',

  // Messages older than this are ignored on the first run, so turning the
  // script on does not replay years of mail.
  MAX_AGE_DAYS: 3,

  // Keep each run well inside Apps Script's 6-minute execution limit.
  MAX_PER_RUN: 25,
};

var PROCESSED_KEY = 'processedMessageIds';

/** Run once by hand: confirms the URL and secret are right. */
function testConnection() {
  var res = UrlFetchApp.fetch(CONFIG.ENDPOINT.replace(/\/email$/, '/ping'), {
    method: 'get',
    headers: { 'X-Intake-Secret': CONFIG.SECRET },
    muteHttpExceptions: true,
  });
  Logger.log('HTTP ' + res.getResponseCode());
  Logger.log(res.getContentText());
}

/** Run once by hand: schedules pollInbox every 5 minutes. */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'pollInbox') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('pollInbox').timeBased().everyMinutes(5).create();
  Logger.log('Trigger installed — pollInbox runs every 5 minutes.');
}

/** The scheduled job. */
function pollInbox() {
  var props = PropertiesService.getScriptProperties();
  var seen = {};
  try {
    seen = JSON.parse(props.getProperty(PROCESSED_KEY) || '{}');
  } catch (e) {
    seen = {};
  }

  var query = (CONFIG.LABEL === 'INBOX' ? 'in:inbox' : 'label:' + CONFIG.LABEL) +
    ' newer_than:' + CONFIG.MAX_AGE_DAYS + 'd -in:chats';

  var threads = GmailApp.search(query, 0, 50);
  var sent = 0;
  var now = Date.now();

  for (var t = 0; t < threads.length && sent < CONFIG.MAX_PER_RUN; t++) {
    var messages = threads[t].getMessages();
    for (var m = 0; m < messages.length && sent < CONFIG.MAX_PER_RUN; m++) {
      var msg = messages[m];
      var id = msg.getId();
      if (seen[id]) continue;

      // Skip anything this account sent itself.
      var from = msg.getFrom();
      if (from.indexOf(Session.getActiveUser().getEmail()) !== -1) {
        seen[id] = now;
        continue;
      }

      var ok = postMessage(msg, threads[t].getId());
      if (ok) {
        seen[id] = now;
        sent++;
      }
      // If the post failed the id is not recorded, so the next run retries it.
      // The backend ignores duplicates, so retrying is safe.
    }
  }

  // Forget ids older than 30 days so the property cannot grow without bound.
  var cutoff = now - 30 * 24 * 60 * 60 * 1000;
  Object.keys(seen).forEach(function (k) {
    if (seen[k] < cutoff) delete seen[k];
  });
  props.setProperty(PROCESSED_KEY, JSON.stringify(seen));

  Logger.log('Sent ' + sent + ' message(s) from ' + threads.length + ' thread(s).');
}

function postMessage(msg, threadId) {
  var body = '';
  try {
    body = msg.getPlainBody();
  } catch (e) {
    body = msg.getBody();
  }

  var payload = {
    messageId: msg.getId(),
    threadId: threadId,
    from: msg.getFrom(),
    to: msg.getTo(),
    subject: msg.getSubject(),
    receivedAt: msg.getDate().toISOString(),
    body: String(body).slice(0, 20000),
  };

  try {
    var res = UrlFetchApp.fetch(CONFIG.ENDPOINT, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Intake-Secret': CONFIG.SECRET },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    if (code >= 200 && code < 300) return true;
    Logger.log('Intake rejected ' + msg.getId() + ': HTTP ' + code + ' ' + res.getContentText());
    return false;
  } catch (err) {
    Logger.log('Intake failed for ' + msg.getId() + ': ' + err);
    return false;
  }
}

/** Handy during setup: clears the memory of what has been sent. */
function resetProcessedHistory() {
  PropertiesService.getScriptProperties().deleteProperty(PROCESSED_KEY);
  Logger.log('History cleared — the next run will re-send recent messages.');
}
