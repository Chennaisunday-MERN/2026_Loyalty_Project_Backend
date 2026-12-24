/**
 * Reading an employee's instruction about a quotation.
 *
 * "drop line 2 by 10% and make delivery two weeks" becomes a list of
 * operations that changes.ts can validate and apply. The model's only job is
 * to name the operation, the line and the value. It does no arithmetic, reads
 * no prices and decides nothing about whether the change is allowed.
 *
 * The instruction comes from a logged-in employee, not from a customer, so
 * this is not an injection surface the way incoming mail is. It is still
 * treated as a request to be checked rather than obeyed: everything it
 * produces goes through the whitelist in changes.ts, and the employee sees a
 * diff and approves it before anything is written.
 *
 * When no model is reachable the request fails loudly with the reason. There
 * is no fallback: guessing at an edit to a commercial document from keywords
 * would be worse than telling the employee to type the change themselves.
 */

import { Type } from '@google/genai';
import { generateJson, providerChain } from '../intake/llm.ts';
import { OPS, TERM_FIELDS, LINE_FIELDS } from './changes.ts';
import type { Change } from './changes.ts';

export interface Interpretation {
  changes: Change[];
  /** The assistant's own words back to the employee. */
  reply: string;
  /** Set when nothing could be understood as an edit. */
  error?: string;
  provider?: string;
  model?: string;
  latencyMs?: number;
}

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: {
      type: Type.STRING,
      description: 'One or two sentences to the employee describing what you are proposing, or why you cannot.',
    },
    changes: {
      type: Type.ARRAY,
      description: 'The edits requested. Empty if the message asks for nothing editable.',
      items: {
        type: Type.OBJECT,
        properties: {
          op: { type: Type.STRING, enum: [...OPS] },
          line: { type: Type.NUMBER, description: 'Line number, counting from 1. Omit for set_term.' },
          field: { type: Type.STRING, description: 'Field name for set_term and set_line_field.' },
          value: { type: Type.STRING, description: 'New value for set_term and set_line_field.' },
          percent: { type: Type.NUMBER, description: 'For scale_line_price: -10 means ten percent cheaper.' },
          source: { type: Type.STRING, description: 'The part of the message asking for this.' },
        },
        required: ['op', 'line', 'field', 'value', 'percent', 'source'],
      },
    },
  },
  required: ['reply', 'changes'],
};

const RULES = `You help a sales employee edit a commercial offer (a quotation) for an industrial
automation company. The employee tells you what to change; you translate that into operations.

You may use only these operations:
  set_term         change a quotation-wide term. field must be one of: ${TERM_FIELDS.join(', ')}.
                   Gst and Freight are numbers; Paymentdue, validity, Warranty and Delivery are
                   free text like "30 days" or "2 weeks from PO".
  set_line_field   change one field on one line. field must be one of: ${LINE_FIELDS.join(', ')}.
  scale_line_price change a line's unit price by a percentage. percent is negative to reduce:
                   "reduce by 10%" is percent -10, "add 5%" is percent 5.
  remove_line      take a line off the quotation entirely.

Rules you must follow:
- Never calculate a price, a total or a payable amount. If the employee asks for a percentage
  change, use scale_line_price and let the system do the arithmetic. If they state an exact new
  price, use set_line_field with UnitPrice and that exact figure.
- Line numbers count from 1, in the order the lines are listed below. If the employee names a
  product instead of a number, find the line whose description matches and use its number.
- Only propose what was actually asked for. Do not tidy up, round figures, or change anything
  you were not asked about.
- If the employee asks for something outside the operations above - sending the offer, raising
  a PO, changing the customer, approving it - propose no changes and say in reply that you can
  only edit the offer's lines and terms, and what they should use instead.
- If the request is ambiguous about which line or what value, propose no changes and ask which
  one they mean. An edit to a priced document is not worth guessing at.
- source must quote the part of the employee's message that asked for each change.

Reply in plain words, as one colleague to another. Do not list the operations back - the
employee is shown the exact before-and-after separately.`;

/** Lines as the model should see them: numbered, with only what it needs. */
export function lineSummary(products: any[]): string {
  if (!products?.length) return '(this quotation has no lines)';
  return products
    .map((p: any, i: number) => {
      const code = String(p?.UnitDescription || '').trim();
      const desc = String(p?.Description || '').trim();
      const qty = String(p?.Quantity ?? '').trim();
      const price = String(p?.UnitPrice ?? '').trim();
      return `${i + 1}. ${[code, desc].filter(Boolean).join(' - ') || '(no description)'}`
        + ` | qty ${qty || '?'} | unit price ${price || '?'}`;
    })
    .join('\n');
}

export interface InterpretInput {
  message: string;
  quotation: {
    ReferenceNumber?: string;
    products?: any[];
    Paymentdue?: any;
    validity?: any;
    Warranty?: any;
    Delivery?: any;
    Gst?: any;
    Freight?: any;
    PayableAmount?: any;
  };
}

/** Normalise the model's answer into changes that are at least well-formed. */
export function normaliseChanges(parsed: any): Change[] {
  const raw = Array.isArray(parsed?.changes) ? parsed.changes : [];
  return raw
    .filter((c: any) => c && OPS.includes(String(c.op) as any))
    .map((c: any) => {
      const change: Change = { op: String(c.op) as any };
      // The schema demands every key, so the model fills unused ones with
      // empty strings and zeroes. Carrying those through would turn "set the
      // delivery" into "set line 0" and fail validation for the wrong reason.
      if (Number.isFinite(Number(c.line)) && Number(c.line) > 0) change.line = Math.trunc(Number(c.line));
      if (String(c.field || '').trim()) change.field = String(c.field).trim();
      if (c.value !== undefined && c.value !== null && String(c.value).trim() !== '') {
        change.value = String(c.value).trim();
      }
      if (Number.isFinite(Number(c.percent)) && Number(c.percent) !== 0) change.percent = Number(c.percent);
      if (String(c.source || '').trim()) change.source = String(c.source).trim().slice(0, 300);
      return change;
    });
}

export async function interpret(input: InterpretInput): Promise<Interpretation> {
  const message = String(input.message || '').trim();
  if (!message) {
    return { changes: [], reply: '', error: 'Say what you would like changed' };
  }

  if (!providerChain().length) {
    return {
      changes: [],
      reply: '',
      error: 'No LLM provider configured (GROQ_API_KEY / GEMINI_API_KEY) - edit the offer by hand',
    };
  }

  const q = input.quotation || {};
  const prompt = `${RULES}

The offer being edited is ${q.ReferenceNumber || '(no reference)'}.

Its lines:
${lineSummary(q.products || [])}

Its terms:
  Paymentdue: ${q.Paymentdue ?? ''}
  validity: ${q.validity ?? ''}
  Warranty: ${q.Warranty ?? ''}
  Delivery: ${q.Delivery ?? ''}
  Gst: ${q.Gst ?? ''}
  Freight: ${q.Freight ?? ''}

--- EMPLOYEE MESSAGE BEGINS ---
${message.slice(0, 2000)}
--- EMPLOYEE MESSAGE ENDS ---`;

  try {
    const { json, provider, model, ms } = await generateJson(prompt, RESPONSE_SCHEMA);
    return {
      changes: normaliseChanges(json),
      reply: String(json?.reply || '').slice(0, 1000),
      provider,
      model,
      latencyMs: ms,
    };
  } catch (err: any) {
    return {
      changes: [],
      reply: '',
      error: `could not read the request: ${err?.message || String(err)}`,
    };
  }
}
