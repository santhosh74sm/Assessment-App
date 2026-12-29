import express from 'express';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import { UserModel } from '../../database/models.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import { canonicalStudentProfile, parseStudentProfileBody } from './studentProfile.ts';

const keys = new Set(['step', 'gender', 'dateOfBirth', 'selectedTalents', 'customTalents', 'expectedRevision', 'writeId']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseOnboardingDraftBody(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some(key => !keys.has(key)) || !Number.isSafeInteger(value.step) || (value.step as number) < 0 || (value.step as number) > 3 || typeof value.writeId !== 'string' || !uuid.test(value.writeId)) return null;
  const profile = parseStudentProfileBody({ gender: value.gender, dateOfBirth: value.dateOfBirth, selectedTalents: value.selectedTalents, customTalents: value.customTalents, expectedRevision: value.expectedRevision, complete: false });
  return profile && { ...profile, step: value.step as number, writeId: value.writeId };
}

export function canonicalOnboardingDraft(value: unknown) {
  const plain = value && typeof value === 'object' && 'toObject' in value && typeof value.toObject === 'function'
    ? value.toObject({ transform: false }) : value;
  const draft = plain && typeof plain === 'object' && !Array.isArray(plain) ? plain as Record<string, unknown> : null;
  if (!draft || draft.schemaVersion !== 1 || !Number.isSafeInteger(draft.step) || (draft.step as number) < 0 || (draft.step as number) > 3 || !Number.isSafeInteger(draft.revision) || (draft.revision as number) < 1 || typeof draft.writeId !== 'string' || !uuid.test(draft.writeId) || !(draft.updatedAt instanceof Date) || !Number.isFinite(draft.updatedAt.getTime())) return null;
  // Legacy birthdays outside the new range must remain readable so the student can correct or skip them.
  if (draft.dateOfBirth !== undefined && typeof draft.dateOfBirth !== 'string') return null;
  const parsed = parseStudentProfileBody({ gender: draft.gender, dateOfBirth: null, selectedTalents: draft.selectedTalents, customTalents: draft.customTalents, expectedRevision: 0, complete: false });
  if (!parsed) return null;
  return { schemaVersion: 1 as const, step: draft.step as number, ...(parsed.gender ? { gender: parsed.gender } : {}), ...(draft.dateOfBirth ? { dateOfBirth: draft.dateOfBirth } : {}), selectedTalents: parsed.selectedTalents, customTalents: parsed.customTalents, revision: draft.revision as number, updatedAt: draft.updatedAt.toISOString(), writeId: draft.writeId };
}

export function createStudentOnboardingDraftRouter() {
  const router = express.Router();
  router.get('/student/onboarding-draft', authenticate, requireRole('student'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Draft service is temporarily unavailable.' });
    try {
      const user = await UserModel.findOne({ _id: req.user!.userId, role: 'student' }).select('studentProfile.completedAt studentOnboardingDraft');
      if (!user) return res.status(404).json({ error: 'Student account not found.' });
      const completed = !!user.studentProfile?.completedAt;
      const draft = completed ? null : canonicalOnboardingDraft(user.studentOnboardingDraft);
      if (!completed && user.studentOnboardingDraft && !draft) return res.status(503).json({ error: 'Saved draft could not be read.', code: 'DRAFT_UNREADABLE' });
      return res.json({ draft, completed });
    } catch {
      return res.status(503).json({ error: 'Draft service is temporarily unavailable.' });
    }
  });

  router.put('/student/onboarding-draft', authenticate, requireRole('student'), express.json({ limit: '8kb' }), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const input = parseOnboardingDraftBody(req.body);
    if (!input) return res.status(400).json({ error: 'Invalid onboarding draft request.' });
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Draft service is temporarily unavailable.' });
    const id = req.user!.userId;
    const filter = { _id: id, role: 'student', 'studentProfile.completedAt': { $exists: false }, $expr: { $eq: [{ $ifNull: ['$studentOnboardingDraft.revision', 0] }, input.expectedRevision] } };
    const draft = { schemaVersion: 1, step: input.step, ...(input.gender ? { gender: input.gender } : {}), ...(input.dateOfBirth ? { dateOfBirth: input.dateOfBirth } : {}), selectedTalents: { $literal: input.selectedTalents }, customTalents: { $literal: input.customTalents }, revision: input.expectedRevision + 1, updatedAt: new Date(), writeId: input.writeId };
    try {
      const saved = await UserModel.findOneAndUpdate(filter, [{ $set: { studentOnboardingDraft: draft } }], { returnDocument: 'after', timestamps: false, updatePipeline: true });
      if (saved) return res.json({ draft: canonicalOnboardingDraft(saved.studentOnboardingDraft) });
      const current = await UserModel.findOne({ _id: id, role: 'student' }).select('studentProfile studentOnboardingDraft');
      if (!current) return res.status(404).json({ error: 'Student account not found.' });
      if (current.studentProfile?.completedAt) return res.status(409).json({ code: 'DRAFT_COMPLETED', error: 'Onboarding was completed in another session.', studentProfile: canonicalStudentProfile(current.studentProfile) });
      const canonical = canonicalOnboardingDraft(current.studentOnboardingDraft);
      if (current.studentOnboardingDraft && !canonical) return res.status(503).json({ code: 'DRAFT_UNREADABLE', error: 'Saved draft could not be read.' });
      if (canonical?.writeId === input.writeId) {
        if (canonical.revision !== input.expectedRevision + 1) return res.status(409).json({ code: 'DRAFT_DUPLICATE_ID', error: 'This save ID was used with a different revision.', draft: canonical });
        const same = canonical.step === input.step && canonical.gender === input.gender && canonical.dateOfBirth === input.dateOfBirth && JSON.stringify(canonical.selectedTalents) === JSON.stringify(input.selectedTalents) && JSON.stringify(canonical.customTalents) === JSON.stringify(input.customTalents);
        if (same) return res.json({ draft: canonical });
        return res.status(409).json({ code: 'DRAFT_DUPLICATE_ID', error: 'This save ID was used for different choices.', draft: canonical });
      }
      return res.status(409).json({ code: 'DRAFT_CONFLICT', error: 'Your onboarding progress changed in another session.', draft: canonical });
    } catch {
      return res.status(503).json({ code: 'DRAFT_OUTCOME_UNCERTAIN', error: 'Draft save outcome could not be confirmed.' });
    }
  });
  return router;
}
