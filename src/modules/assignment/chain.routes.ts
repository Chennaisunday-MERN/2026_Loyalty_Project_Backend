/**
 * The assignment chain for one enquiry, or for many at once.
 *
 * Mounted at /api/assignment.
 *
 * Every screen that lists leads has to show who holds each one and who handed
 * it to them. Rather than each page joining enquiries to the employee
 * directory itself - and drifting in how it renders a missing name - they all
 * read it from here.
 */

import express from 'express';
import type { Request, Response } from 'express';
import HeadEnquiry from '../../../Model/HeadEnquiry.js';
import CommonTeam from '../../../Model/CommonTeam.js';
import verifyToken from '../../../VerifyToken.js';
import { viewOf } from './history.ts';

const router = express.Router();

async function directory() {
  const people: any[] = await CommonTeam.find({}).select('Eid name role -_id').lean();
  return {
    names: new Map(people.map((p) => [p.Eid, p.name])),
    roles: new Map(people.map((p) => [p.Eid, p.role])),
  };
}

/** GET /api/assignment/chain/:EnquiryNo */
router.get('/chain/:EnquiryNo', verifyToken, async (req: Request, res: Response) => {
  try {
    const enquiry: any = await HeadEnquiry
      .findOne({ EnquiryNo: req.params.EnquiryNo })
      .select('EnquiryNo Eid createdBy assignments')
      .lean();

    if (!enquiry) return res.status(404).json({ message: 'No enquiry with that number' });

    const { names, roles } = await directory();
    return res.status(200).json({
      EnquiryNo: enquiry.EnquiryNo,
      assignment: viewOf(enquiry, names, roles),
    });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read the assignment chain', error: err?.message });
  }
});

/**
 * POST /api/assignment/chains  { enquiryNos: [...] }
 *
 * One call for a whole table, so a list of fifty leads does not become fifty
 * requests.
 */
router.post('/chains', verifyToken, async (req: Request, res: Response) => {
  try {
    const wanted = Array.isArray(req.body?.enquiryNos) ? req.body.enquiryNos.map(String) : [];
    if (!wanted.length) return res.status(200).json({ chains: {} });

    const [enquiries, dir] = await Promise.all([
      HeadEnquiry.find({ EnquiryNo: { $in: wanted } })
        .select('EnquiryNo Eid createdBy assignments').lean(),
      directory(),
    ]);

    const chains: Record<string, any> = {};
    for (const e of enquiries as any[]) {
      chains[e.EnquiryNo] = viewOf(e, dir.names, dir.roles);
    }
    return res.status(200).json({ chains });
  } catch (err: any) {
    return res.status(500).json({ message: 'Could not read assignment chains', error: err?.message });
  }
});

export default router;
