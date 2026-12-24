/**
 * Provider layer for the one model call the intake pipeline makes.
 *
 * Two providers are configured, and they are tried in order:
 *
 *   groq    - OpenAI-compatible chat completions, strict JSON schema, ~0.5s.
 *   gemini  - Google AI Studio, native responseSchema.
 *
 * Why two: extraction is on the critical path of every incoming enquiry, and a
 * single free-tier key is a single point of failure (quota, outage, revoked
 * key). If the first provider errors or returns unparseable JSON, the next one
 * is tried. If all of them fail, the caller still stores the email for a human
 * - see extract.ts.
 *
 * The schema is written once, in Gemini's dialect (uppercase Type.*), and
 * converted here for Groq. One schema, so the two providers cannot drift.
 */

import { GoogleGenAI } from '@google/genai';

export interface LlmResult {
  json: any;
  provider: string;
  model: string;
  ms: number;
}

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

/** Which providers to try, in order. */
export function providerChain(): string[] {
  const raw = String(process.env.LLM_PROVIDER || 'groq,gemini');
  const wanted = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return wanted.filter((p) => (p === 'groq' ? !!process.env.GROQ_API_KEY
    : p === 'gemini' ? !!process.env.GEMINI_API_KEY
    : false));
}

export function groqModel(): string {
  return process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
}

export function geminiModel(): string {
  return process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite';
}

/**
 * Gemini dialect -> standard JSON Schema, in the shape OpenAI strict mode
 * demands: every property listed in `required`, no extra properties anywhere.
 *
 * Strict mode has no optional fields, so every field must be expressible even
 * when the email says nothing about it. The prompt tells the model to return an
 * empty string in that case, so:
 *
 *  - string enums also accept ''   (otherwise the model is forced to pick a
 *    value it was just told not to invent, and the request 400s outright)
 *  - numbers also accept null      (an unstated quantity is not 0)
 *
 * Both are already normalised downstream in extract.ts - an enum value outside
 * the list becomes '' or the documented default, and a non-positive quantity
 * becomes null - so widening them here cannot let a bad value through.
 */
export function toJsonSchema(node: any): any {
  if (!node || typeof node !== 'object') return node;

  const type = String(node.type || '').toLowerCase();
  const out: any = {};

  if (node.description) out.description = node.description;

  if (type === 'object') {
    out.type = 'object';
    out.properties = {};
    for (const [k, v] of Object.entries(node.properties || {})) {
      out.properties[k] = toJsonSchema(v);
    }
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  } else if (type === 'array') {
    out.type = 'array';
    out.items = toJsonSchema(node.items);
  } else if (type === 'number' || type === 'integer') {
    out.type = [type, 'null'];
  } else if (type === 'string' && node.enum) {
    out.type = 'string';
    out.enum = node.enum.includes('') ? node.enum : [...node.enum, ''];
  } else {
    out.type = type;
  }

  return out;
}

async function callGroq(prompt: string, geminiSchema: any, signal: AbortSignal): Promise<any> {
  const res = await fetch(GROQ_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: groqModel(),
      temperature: 0,
      messages: [{ role: 'user', content: prompt }],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'lead_extraction', strict: true, schema: toJsonSchema(geminiSchema) },
      },
    }),
    signal,
  });

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`groq HTTP ${res.status}: ${detail}`);
  }

  const body = await res.json();
  const text = body?.choices?.[0]?.message?.content;
  if (!text) throw new Error('groq returned no content');
  return JSON.parse(text);
}

async function callGemini(prompt: string, geminiSchema: any): Promise<any> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const response = await ai.models.generateContent({
    model: geminiModel(),
    contents: prompt,
    config: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: geminiSchema,
    },
  });
  const text = (response as any).text;
  if (!text) throw new Error('gemini returned no content');
  return JSON.parse(text);
}

/**
 * Ask the first working provider for JSON matching `geminiSchema`.
 * Throws only when every configured provider has failed; the message then
 * carries each provider's reason, because "extraction failed" on its own is
 * not something anyone can act on.
 */
export async function generateJson(prompt: string, geminiSchema: any): Promise<LlmResult> {
  const chain = providerChain();
  if (!chain.length) {
    throw new Error('no LLM provider configured - set GROQ_API_KEY or GEMINI_API_KEY');
  }

  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS) || 20000;
  const failures: string[] = [];

  for (const provider of chain) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const json = provider === 'groq'
        ? await callGroq(prompt, geminiSchema, controller.signal)
        : await callGemini(prompt, geminiSchema);
      return {
        json,
        provider,
        model: provider === 'groq' ? groqModel() : geminiModel(),
        ms: Date.now() - started,
      };
    } catch (err: any) {
      failures.push(`${provider}: ${err?.message || String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(failures.join(' | '));
}
