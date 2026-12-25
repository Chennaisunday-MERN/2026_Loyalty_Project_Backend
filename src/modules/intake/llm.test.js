/**
 * The schema converter is the one piece of the provider layer that can fail
 * silently: a schema Groq rejects comes back as an HTTP 400, extraction falls
 * through to Gemini, and nobody notices the primary provider is dead. These
 * tests pin the three rules that 400 taught us.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Type } = require('@google/genai');
const { toJsonSchema, providerChain } = require('./llm');

test('lowercases types and closes objects for strict mode', () => {
  const out = toJsonSchema({
    type: Type.OBJECT,
    properties: { name: { type: Type.STRING } },
  });
  assert.equal(out.type, 'object');
  assert.equal(out.properties.name.type, 'string');
  assert.equal(out.additionalProperties, false);
});

test('every property is required, because strict mode has no optional fields', () => {
  const out = toJsonSchema({
    type: Type.OBJECT,
    properties: { a: { type: Type.STRING }, b: { type: Type.STRING }, c: { type: Type.STRING } },
  });
  assert.deepEqual(out.required, ['a', 'b', 'c']);
});

test('string enums also accept empty, so "not stated" stays expressible', () => {
  const out = toJsonSchema({ type: Type.STRING, enum: ['High', 'Medium', 'Low'] });
  assert.deepEqual(out.enum, ['High', 'Medium', 'Low', '']);
});

test('empty is not added twice', () => {
  const out = toJsonSchema({ type: Type.STRING, enum: ['Product', ''] });
  assert.deepEqual(out.enum, ['Product', '']);
});

test('numbers accept null, because an unstated quantity is not zero', () => {
  const out = toJsonSchema({ type: Type.NUMBER });
  assert.deepEqual(out.type, ['number', 'null']);
});

test('arrays convert their item schema too', () => {
  const out = toJsonSchema({
    type: Type.ARRAY,
    items: { type: Type.OBJECT, properties: { text: { type: Type.STRING }, quantity: { type: Type.NUMBER } } },
  });
  assert.equal(out.type, 'array');
  assert.equal(out.items.additionalProperties, false);
  assert.deepEqual(out.items.required, ['text', 'quantity']);
  assert.deepEqual(out.items.properties.quantity.type, ['number', 'null']);
});

test('nested objects are closed at every level', () => {
  const out = toJsonSchema({
    type: Type.OBJECT,
    properties: {
      lead: { type: Type.OBJECT, properties: { inner: { type: Type.OBJECT, properties: { x: { type: Type.STRING } } } } },
    },
  });
  assert.equal(out.properties.lead.additionalProperties, false);
  assert.equal(out.properties.lead.properties.inner.additionalProperties, false);
});

test('the chain only lists providers that actually have a key', () => {
  const saved = { p: process.env.LLM_PROVIDER, g: process.env.GROQ_API_KEY, m: process.env.GEMINI_API_KEY };
  try {
    process.env.LLM_PROVIDER = 'groq,gemini';
    process.env.GROQ_API_KEY = 'x';
    delete process.env.GEMINI_API_KEY;
    assert.deepEqual(providerChain(), ['groq']);

    process.env.GEMINI_API_KEY = 'y';
    assert.deepEqual(providerChain(), ['groq', 'gemini']);

    // Order is the caller's, not ours - it decides which model is primary.
    process.env.LLM_PROVIDER = 'gemini,groq';
    assert.deepEqual(providerChain(), ['gemini', 'groq']);

    // An unknown name is ignored rather than attempted.
    process.env.LLM_PROVIDER = 'openai,groq';
    assert.deepEqual(providerChain(), ['groq']);
  } finally {
    for (const [k, v] of [['LLM_PROVIDER', saved.p], ['GROQ_API_KEY', saved.g], ['GEMINI_API_KEY', saved.m]] ) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
