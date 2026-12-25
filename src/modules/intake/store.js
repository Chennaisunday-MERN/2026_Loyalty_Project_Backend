/**
 * Capturing one incoming message as a reviewable draft.
 *
 * This used to live inside the HTTP intake route, which was fine while Gmail
 * was the only way in. It is now shared by every channel - the Apps Script
 * POST, the IMAP scan, and later the website form - so that a lead captured
 * one way is identical to the same lead captured another way. Only the adapter
 * that produces a CapturedMessage differs.
 *
 * The two rules from extract.ts hold here too:
 *   1. Capture never depends on extraction. A model failure costs you typing,
 *      not the lead.
 *   2. Acknowledging is a separate, best-effort step that cannot undo a capture.
 */

const { extractLead, emptyResult } = require('./extract');
const { sendAcknowledgement, shouldAcknowledge } = require('./acknowledge');
const EmailLeadDraft = require('../../../Model/EmailLeadDraft.js');

/** Where a message came from. Stored on the draft so the queue stays legible. */

/** The five fields an enquiry cannot be created without. */
function requiredFieldsMissing(lead) {
  const missing = [];
  if (!lead?.LeadDetails?.clientName) missing.push('clientName');
  if (!lead?.LeadDetails?.companyName) missing.push('companyName');
  if (!lead?.LeadDetails?.EnquiryType) missing.push('EnquiryType');
  if (!lead?.ContactDetails?.MobileNumber) missing.push('MobileNumber');
  if (!lead?.ContactDetails?.PrimaryMail) missing.push('PrimaryMail');
  return missing;
}

/** Everything a reviewer needs to know about how this draft was produced. */
function buildReason(result) {
  const bits = [result.priorityReason].filter(Boolean);
  if (result.extractionError) bits.push(result.extractionError);
  if (result.droppedFields?.length) {
    bits.push(`Dropped as unsupported by the email: ${result.droppedFields.join('; ')}`);
  }
  if (result.requestedItems?.length) {
    bits.push(
      'Items asked for: ' +
        result.requestedItems
          .map((i) => (i.quantity ? `${i.quantity} x ${i.text}` : i.text))
          .join(', '),
    );
  }
  return bits.join(' | ').slice(0, 2000);
}

/** True if this message has already been captured, without calling a model. */
async function alreadyCaptured(messageId) {
  const existing = await EmailLeadDraft.findOne({ gmailMessageId: messageId }).select('_id');
  return existing ? String(existing._id) : null;
}

/**
 * Store one message as a draft. Safe to call twice with the same messageId -
 * the second call returns the first draft rather than creating another, and
 * costs no model call.
 */
async function captureMessage(msg) {
  const base = {
    subject: msg.subject,
    from: msg.from,
    source: msg.source,
    missingFields: [] ,
    droppedFields: [] ,
    requestedItems: [] ,
    acknowledged: false,
    acknowledgement: '',
  };

  const existingId = await alreadyCaptured(msg.messageId);
  if (existingId) {
    return { ...base, draftId: existingId, duplicate: true, acknowledgement: 'Already captured' };
  }

  const input = {
    from: msg.from,
    to: msg.to,
    subject: msg.subject,
    receivedAt: msg.receivedAt || new Date().toISOString(),
    body: msg.body || '',
  };

  let result;
  try {
    result = await extractLead(input);
  } catch (err) {
    result = emptyResult(`extraction threw: ${err?.message || String(err)}`);
  }

  const missingFields = requiredFieldsMissing(result.extractedLead);

  const draft = await EmailLeadDraft.create({
    gmailMessageId: msg.messageId,
    threadId: msg.threadId || '',
    source: msg.source,
    from: input.from,
    to: input.to,
    subject: input.subject,
    receivedAt: new Date(input.receivedAt),
    snippet: input.body.slice(0, 300),
    bodyPreview: input.body.slice(0, 4000),
    aiPriority: result.priority,
    aiReason: buildReason(result),
    aiConfidence: result.confidence,
    aiProvider: result.provider || '',
    aiModel: result.model || '',
    extractedLead: result.extractedLead,
    requestedItems: result.requestedItems,
    missingFields,
    status: 'draft',
  });

  // Stored safely by this point. Nothing below may throw away the capture.
  const ourAddresses = [input.to, process.env.REQUESTEMAIL || '', process.env.IMAP_USER || '']
    .filter(Boolean);
  const ack = shouldAcknowledge({
    from: input.from,
    ourAddresses,
    alreadySent: Boolean(draft.acknowledgedAt),
    classification: result.classification,
  });

  let acknowledged = false;
  let ackNote = ack.reason;
  if (ack.send) {
    const sent = await sendAcknowledgement({
      to: input.from,
      subject: input.subject,
      inReplyTo: msg.messageId,
    });
    acknowledged = sent.sent;
    ackNote = sent.sent ? 'Acknowledgement sent' : `Acknowledgement failed: ${sent.error}`;
  }

  try {
    await EmailLeadDraft.updateOne(
      { _id: draft._id },
      {
        $set: {
          acknowledgedAt: acknowledged ? new Date() : null,
          acknowledgementNote: ackNote,
        },
      },
    );
  } catch {
    /* recording the outcome is not worth failing the capture over */
  }

  return {
    ...base,
    draftId: String(draft._id),
    duplicate: false,
    classification: result.classification,
    confidence: result.confidence,
    provider: result.provider || null,
    model: result.model || null,
    latencyMs: result.latencyMs ?? null,
    missingFields,
    droppedFields: result.droppedFields,
    requestedItems: result.requestedItems,
    acknowledged,
    acknowledgement: ackNote,
  };
}

module.exports = { requiredFieldsMissing, buildReason, alreadyCaptured, captureMessage };
