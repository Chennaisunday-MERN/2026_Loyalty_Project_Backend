/**
 * Proves each configured LLM provider can actually read an enquiry, one at a
 * time, and that a dead provider falls through to the next one.
 *
 *   node scripts/check-llm.js
 *
 * Calls the extraction module directly, so it needs no running server - but it
 * does make real API calls against the keys in .env.
 */
require('dotenv').config();

const { extractLead } = require('../src/modules/intake/extract.ts');
const { providerChain, groqModel, geminiModel } = require('../src/modules/intake/llm.ts');

const EMAIL = {
  from: 'Ramesh Kumar <ramesh.kumar@sakthiengg.co.in>',
  to: 'enquiry@loyaltyautomation.com',
  subject: 'Requirement - control panel components for Coimbatore unit',
  receivedAt: new Date().toISOString(),
  body: [
    'Dear Sir,',
    '',
    'We need 2 nos DOP-107CV Delta HMI 7 inch and 3 nos DVP14SS211R PLC for our',
    'new control panel. This is urgent, delivery within 3 weeks please.',
    '',
    'Ramesh Kumar, Purchase Manager',
    'Sakthi Engineering Works',
    'Coimbatore 641004, Tamil Nadu',
    'Mob: 9842212345',
  ].join('\n'),
};

const pad = (s, n) => String(s).padEnd(n);

async function run(label, env, expectNoModel = false) {
  const saved = {};
  for (const k of Object.keys(env)) {
    saved[k] = process.env[k];
    if (env[k] === null) delete process.env[k];
    else process.env[k] = env[k];
  }

  const t0 = Date.now();
  const r = await extractLead(EMAIL);
  const ms = Date.now() - t0;

  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }

  const lead = r.extractedLead;
  const ok = !r.extractionError;
  console.log(`\n  ${label}`);
  console.log('  ' + '-'.repeat(70));
  console.log(`  ${pad('answered by', 18)} ${r.provider || '—'} ${r.model ? '(' + r.model + ')' : ''}`);
  console.log(`  ${pad('round trip', 18)} ${ms}ms`);
  console.log(`  ${pad('classification', 18)} ${r.classification} / priority ${r.priority}`);
  console.log(`  ${pad('company', 18)} ${lead.LeadDetails.companyName || '—'}`);
  console.log(`  ${pad('contact', 18)} ${lead.LeadDetails.clientName || '—'}`);
  console.log(`  ${pad('mobile', 18)} ${lead.ContactDetails.MobileNumber || '—'}`);
  console.log(`  ${pad('city / pin', 18)} ${lead.AddressDetails.City || '—'} / ${lead.AddressDetails.PostalCode || '—'}`);
  console.log(`  ${pad('items read', 18)} ${r.requestedItems.map((i) => `${i.quantity} x ${i.text}`).join('; ') || '—'}`);
  if (r.extractionError) console.log(`  ${pad('error', 18)} ${r.extractionError}`);
  if (expectNoModel) {
    // Here the absence of a model IS the pass condition: the email must still
    // come back as a reviewable draft rather than an exception.
    const degraded = !ok && r.isEnquiry === true && !!r.extractedLead;
    console.log(`  ${pad('verdict', 18)} ${degraded ? 'DEGRADED AS DESIGNED' : 'BROKEN'}`);
    return degraded;
  }
  console.log(`  ${pad('verdict', 18)} ${ok ? 'WORKING' : 'FAILED'}`);
  return ok;
}

(async () => {
  console.log();
  console.log('  LLM providers — live check');
  console.log(`  configured chain: ${providerChain().join(' -> ') || 'none'}`);
  console.log(`  groq model:   ${groqModel()}`);
  console.log(`  gemini model: ${geminiModel()}`);

  const results = [];
  results.push(['groq alone', await run('1. GROQ ONLY', { LLM_PROVIDER: 'groq' })]);
  results.push(['gemini alone', await run('2. GEMINI ONLY', { LLM_PROVIDER: 'gemini' })]);
  // A deliberately broken Groq key must fall through to Gemini rather than
  // losing the email - that is the whole reason two are configured.
  results.push(['failover groq->gemini', await run('3. FAILOVER (groq key broken on purpose)', {
    LLM_PROVIDER: 'groq,gemini',
    GROQ_API_KEY: 'gsk_deliberately_invalid_key',
  })]);
  // No keys at all: capture must still succeed, just without extraction.
  results.push(['no provider degrades to manual entry', await run(
    '4. NO PROVIDER (capture must still degrade gracefully)',
    { GROQ_API_KEY: null, GEMINI_API_KEY: null },
    true,
  )]);

  console.log();
  console.log('  ' + '='.repeat(70));
  results.forEach(([n, ok]) => console.log(`  ${ok ? '[PASS]' : '[FAIL]'} ${n}`));
  console.log();
  process.exit(results.every(([, ok]) => ok) ? 0 : 1);
})();
