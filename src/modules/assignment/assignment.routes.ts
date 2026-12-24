/**
 * Assignment API. Mounted at /api/assignment.
 *
 *   GET    /suggest/:draftId   who should own this draft, and why
 *   POST   /suggest            same, for arbitrary facts
 *   GET    /rules              list the rules
 *   POST   /rules              create one   (md / sales head)
 *   PUT    /rules/:id          update one   (md / sales head)
 *   DELETE /rules/:id          remove one   (md / sales head)
 *   GET    /workload           open enquiries per sales employee
 */

import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { decideAssignment, factsFromLead, type Employee } from './rules.ts';

import AssignmentRule from '../../../Model/AssignmentRule.js';
import CommonTeam from '../../../Model/CommonTeam.js';
import HeadEnquiry from '../../../Model/HeadEnquiry.js';
import EmailLeadDraft from '../../../Model/EmailLeadDraft.js';
import verifyToken from '../../../VerifyToken.js';

const router = express.Router();

/** Changing who gets work is a management decision. */
function requireManager(req: Request, res: Response, next: NextFunction) {
  const role = (req as any).user?.role;
  if (role !== 'md' && role !== 'sales head') {
    return res.status(403).json({ message: 'Only a sales head or admin can change assignment rules' });
  }
  next();
}

/** Enquiries not yet converted or lost still need working. */
const OPEN_STATUSES = ['Enquiry-1stage', 'Enquiry-2stage'];

async function loadContext() {
  const [rules, candidates, counts] = await Promise.all([
    (AssignmentRule as any).find({ active: true }).sort({ priority: 1 }).lean(),
    (CommonTeam as any).find({ role: 'Sales Employee' }, 'Eid name role').lean(),
    (HeadEnquiry as any).aggregate([
      { $match: { Status: { $in: OPEN_STATUSES } } },
      { $group: { _id: '$Eid', n: { $sum: 1 } } },
    ]),
  ]);

  const openCounts: Record<string, number> = {};
  for (const row of counts) if (row._id) openCounts[String(row._id)] = row.n;

  return { rules, candidates: candidates as Employee[], openCounts };
}

router.get('/workload', verifyToken, async (_req: Request, res: Response) => {
  try {
    const { candidates, openCounts } = await loadContext();
    const workload = candidates
      .map((c) => ({ Eid: c.Eid, name: c.name, openEnquiries: openCounts[c.Eid as string] ?? 0 }))
      .sort((a, b) => a.openEnquiries - b.openEnquiries);
    return res.status(200).json({ workload });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read workload', error: err?.message });
  }
});

router.post('/suggest', verifyToken, async (req: Request, res: Response) => {
  try {
    const { rules, candidates, openCounts } = await loadContext();
    const facts = {
      city: String(req.body?.city || ''),
      state: String(req.body?.state || ''),
      enquiryType: String(req.body?.enquiryType || ''),
      leadPriority: String(req.body?.leadPriority || ''),
      text: String(req.body?.text || ''),
    };
    return res.status(200).json({ assignment: decideAssignment({ facts, rules, candidates, openCounts }) });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not suggest an owner', error: err?.message });
  }
});

router.get('/suggest/:draftId', verifyToken, async (req: Request, res: Response) => {
  try {
    const draft = await (EmailLeadDraft as any).findById(req.params.draftId).lean();
    if (!draft) return res.status(404).json({ message: 'Draft not found' });

    const itemText = (draft.requestedItems || []).map((i: any) => i.text).join(' ');
    const facts = factsFromLead(draft.extractedLead, `${draft.subject || ''} ${itemText}`);

    const { rules, candidates, openCounts } = await loadContext();
    return res.status(200).json({
      draftId: draft._id,
      facts,
      assignment: decideAssignment({ facts, rules, candidates, openCounts }),
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not suggest an owner', error: err?.message });
  }
});

/* ---------------- rules ---------------- */

router.get('/rules', verifyToken, async (_req: Request, res: Response) => {
  try {
    const rules = await (AssignmentRule as any).find({}).sort({ priority: 1 }).lean();
    return res.status(200).json({ rules });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read the rules', error: err?.message });
  }
});

const cleanRule = (body: any, who: string) => ({
  name: String(body?.name || '').trim(),
  priority: Number.isFinite(Number(body?.priority)) ? Number(body.priority) : 100,
  active: body?.active !== false,
  assignTo: String(body?.assignTo || '').trim(),
  match: {
    city: toList(body?.match?.city),
    state: toList(body?.match?.state),
    enquiryType: toList(body?.match?.enquiryType),
    leadPriority: toList(body?.match?.leadPriority),
    keyword: toList(body?.match?.keyword),
  },
  createdBy: who,
});

function toList(v: any): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  return [];
}

router.post('/rules', verifyToken, requireManager, async (req: Request, res: Response) => {
  try {
    const doc = cleanRule(req.body, (req as any).user?.email || '');
    if (!doc.name) return res.status(400).json({ message: 'A rule needs a name' });
    if (!doc.assignTo) return res.status(400).json({ message: 'A rule needs an employee Eid to assign to' });

    const exists = await (CommonTeam as any).findOne({ Eid: doc.assignTo }, 'Eid').lean();
    if (!exists) return res.status(400).json({ message: `No employee with Eid ${doc.assignTo}` });

    const rule = await (AssignmentRule as any).create(doc);
    return res.status(201).json({ message: 'Rule created', rule });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not create the rule', error: err?.message });
  }
});

router.put('/rules/:id', verifyToken, requireManager, async (req: Request, res: Response) => {
  try {
    const doc = cleanRule(req.body, (req as any).user?.email || '');
    const rule = await (AssignmentRule as any).findByIdAndUpdate(req.params.id, doc, {
      new: true, runValidators: true,
    });
    if (!rule) return res.status(404).json({ message: 'Rule not found' });
    return res.status(200).json({ message: 'Rule updated', rule });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not update the rule', error: err?.message });
  }
});

router.delete('/rules/:id', verifyToken, requireManager, async (req: Request, res: Response) => {
  try {
    const rule = await (AssignmentRule as any).findByIdAndDelete(req.params.id);
    if (!rule) return res.status(404).json({ message: 'Rule not found' });
    return res.status(200).json({ message: 'Rule deleted' });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not delete the rule', error: err?.message });
  }
});

export default router;
