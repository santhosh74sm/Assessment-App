import express from 'express';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import { STUDENT_TALENT_IDS, UserModel } from '../../database/models.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import { validStudentBirthday } from '../../shared/studentBirthday.ts';
import { createRateLimiter } from '../middleware/rateLimiter.ts';

export const TALENT_IDS = STUDENT_TALENT_IDS;
const talentSet = new Set<string>(TALENT_IDS);
const talentNames = new Set(TALENT_IDS.map(id => id.replaceAll('_', ' ')));
const allowed = new Set(['gender', 'dateOfBirth', 'selectedTalents', 'customTalents', 'expectedRevision', 'expectedDraftRevision', 'complete']);
const profileKeys = new Set(['gender', 'dateOfBirth', 'selectedTalents', 'customTalents', 'completedAt', 'revision']);
const editKeys = new Set(['gender', 'dateOfBirth', 'selectedTalents', 'customTalents', 'expectedRevision']);
const editRateLimiter = createRateLimiter({
  prefix: 'student_profile_edit', max: 10, windowMs: 60_000,
  keyGenerator: req => req.user!.userId,
});

export function canonicalStudentProfile(value: unknown): { gender?: 'male' | 'female'; dateOfBirth?: string; selectedTalents: string[]; customTalents: string[]; revision: number; completed: boolean; completedAt?: string } {
  const plain = value && typeof value === 'object' && 'toObject' in value && typeof value.toObject === 'function'
    ? value.toObject({ transform: false }) : value;
  const p = plain && typeof plain === 'object' && !Array.isArray(plain) ? plain as Record<string, unknown> : null;
  const empty = { selectedTalents: [] as string[], customTalents: [] as string[], revision: 0, completed: false };
  if (!p) return empty;
  if (Object.keys(p).some(key => !profileKeys.has(key))) return empty;
  if (!Number.isSafeInteger(p.revision) || (p.revision as number) < 0 || !Array.isArray(p.selectedTalents) || !Array.isArray(p.customTalents)) return empty;
  if (p.gender !== undefined && p.gender !== 'male' && p.gender !== 'female') return empty;
  const birthdayValid = p.dateOfBirth === undefined || validStudentBirthday(p.dateOfBirth);
  if (p.selectedTalents.length > 24 || p.selectedTalents.some(id => typeof id !== 'string' || !talentSet.has(id)) || new Set(p.selectedTalents).size !== p.selectedTalents.length) return empty;
  if (p.customTalents.length > 10 || p.customTalents.some(t => !validCustom(t) || t !== t.trim().normalize('NFC') || talentNames.has(t.toLocaleLowerCase().replaceAll('_', ' '))) || new Set(p.customTalents.map((t: string) => t.toLocaleLowerCase())).size !== p.customTalents.length) return empty;
  if (p.completedAt !== undefined && (!(p.completedAt instanceof Date) || !Number.isFinite(p.completedAt.getTime()))) return empty;
  return { ...(p.gender ? { gender: p.gender as 'male' | 'female' } : {}), ...(birthdayValid && p.dateOfBirth ? { dateOfBirth: p.dateOfBirth as string } : {}), selectedTalents: [...p.selectedTalents] as string[], customTalents: [...p.customTalents] as string[], revision: p.revision as number, completed: p.completedAt instanceof Date, ...(p.completedAt instanceof Date ? { completedAt: p.completedAt.toISOString() } : {}) };
}

function validCustom(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 100 && Buffer.byteLength(v, 'utf8') <= 200 && !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(v) && [...v].length <= 50 && v.trim().length > 0;
}
function parseProfileChoices(b: Record<string, unknown>) {
  if (b.gender !== undefined && b.gender !== null && b.gender !== 'male' && b.gender !== 'female') return null;
  if (b.dateOfBirth !== undefined && b.dateOfBirth !== null && !validStudentBirthday(b.dateOfBirth)) return null;
  if (!Array.isArray(b.selectedTalents) || b.selectedTalents.length > 24 || b.selectedTalents.some(id => typeof id !== 'string' || !talentSet.has(id)) || new Set(b.selectedTalents).size !== b.selectedTalents.length) return null;
  if (!Array.isArray(b.customTalents) || b.customTalents.length > 10 || b.customTalents.some(t => !validCustom(t))) return null;
  const customTalents = b.customTalents.map((t: string) => t.trim().normalize('NFC'));
  const lowered = customTalents.map((t: string) => t.toLocaleLowerCase());
  if (new Set(lowered).size !== lowered.length || lowered.some((t: string) => talentNames.has(t.replaceAll('_', ' '))) || b.selectedTalents.length + customTalents.length > 34) return null;
  return { gender: b.gender ?? undefined, dateOfBirth: b.dateOfBirth ?? undefined, selectedTalents: b.selectedTalents as string[], customTalents };
}

export function parseStudentProfileEditBody(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).length !== editKeys.size || Object.keys(b).some(k => !editKeys.has(k))) return null;
  if (!Object.hasOwn(b, 'gender') || !Object.hasOwn(b, 'dateOfBirth') || !Object.hasOwn(b, 'selectedTalents') || !Object.hasOwn(b, 'customTalents') || !Object.hasOwn(b, 'expectedRevision')) return null;
  if ((b.gender !== null && b.gender !== 'male' && b.gender !== 'female') || (b.dateOfBirth !== null && !validStudentBirthday(b.dateOfBirth))) return null;
  if (!Number.isSafeInteger(b.expectedRevision) || (b.expectedRevision as number) < 0 || (b.expectedRevision as number) >= Number.MAX_SAFE_INTEGER) return null;
  const choices = parseProfileChoices(b);
  return choices ? { ...choices, expectedRevision: b.expectedRevision as number } : null;
}

export function parseStudentProfileBody(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some(k => !allowed.has(k))) return null;
  if (!Number.isSafeInteger(b.expectedRevision) || (b.expectedRevision as number) < 0 || (b.expectedRevision as number) >= Number.MAX_SAFE_INTEGER || typeof b.complete !== 'boolean') return null;
  if (b.expectedDraftRevision !== undefined && (!b.complete || !Number.isSafeInteger(b.expectedDraftRevision) || (b.expectedDraftRevision as number) < 1)) return null;
  const choices = parseProfileChoices(b);
  return choices ? { ...choices, expectedRevision: b.expectedRevision as number, expectedDraftRevision: b.expectedDraftRevision as number | undefined, complete: b.complete } : null;
}

export function createStudentProfileRouter() {
  const router = express.Router();
  router.use('/student/profile', (_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.put('/student/profile', authenticate, requireRole('student'), express.json({ limit: '8kb' }), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const input = parseStudentProfileBody(req.body);
    if (!input) return res.status(400).json({ error: 'Invalid student profile request.' });
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Profile service is temporarily unavailable.' });
    const id = req.user!.userId;
    const changed = { $or: [
      { $eq: [{ $type: '$studentProfile' }, 'missing'] },
      { $ne: [{ $ifNull: ['$studentProfile.gender', null] }, input.gender ?? null] },
      { $ne: [{ $ifNull: ['$studentProfile.dateOfBirth', null] }, input.dateOfBirth ?? null] },
      { $ne: [{ $ifNull: ['$studentProfile.selectedTalents', []] }, { $literal: input.selectedTalents }] },
      { $ne: [{ $ifNull: ['$studentProfile.customTalents', []] }, { $literal: input.customTalents }] },
      ...(input.complete ? [{ $eq: [{ $type: '$studentProfile.completedAt' }, 'missing'] }] : []),
    ] };
    const draftGuard = input.complete ? input.expectedDraftRevision === undefined
      ? { $eq: [{ $type: '$studentOnboardingDraft' }, 'missing'] }
      : { $and: [
        { $eq: ['$studentOnboardingDraft.revision', input.expectedDraftRevision] },
        { $eq: ['$studentOnboardingDraft.step', 3] },
        { $eq: [{ $ifNull: ['$studentOnboardingDraft.gender', null] }, input.gender ?? null] },
        { $eq: [{ $ifNull: ['$studentOnboardingDraft.dateOfBirth', null] }, input.dateOfBirth ?? null] },
        { $eq: ['$studentOnboardingDraft.selectedTalents', { $literal: input.selectedTalents }] },
        { $eq: ['$studentOnboardingDraft.customTalents', { $literal: input.customTalents }] },
      ] }
      : { $literal: true };
    const filter = { _id: id, role: 'student', 'studentProfile.completedAt': { $exists: false }, $expr: { $and: [{ $eq: [{ $ifNull: ['$studentProfile.revision', 0] }, input.expectedRevision] }, changed, draftGuard] } };
    const completedAt = input.complete ? { $ifNull: ['$studentProfile.completedAt', new Date()] } : '$studentProfile.completedAt';
    const profile = { ...(input.gender ? { gender: input.gender } : {}), ...(input.dateOfBirth ? { dateOfBirth: input.dateOfBirth } : {}), selectedTalents: { $literal: input.selectedTalents }, customTalents: { $literal: input.customTalents }, completedAt, revision: { $add: [input.expectedRevision, 1] } };
    const clearedFields = [...(!input.gender ? ['studentProfile.gender'] : []), ...(!input.dateOfBirth ? ['studentProfile.dateOfBirth'] : [])];
    try {
      const fieldsToUnset = [...clearedFields, ...(input.complete ? ['studentOnboardingDraft'] : [])];
      const saved = await UserModel.findOneAndUpdate(filter, [{ $set: { studentProfile: profile } }, ...(fieldsToUnset.length ? [{ $unset: fieldsToUnset }] : [])], { returnDocument: 'after', updatePipeline: true });
      if (saved) return res.json({ studentProfile: canonicalStudentProfile(saved.studentProfile) });
      const current = await UserModel.findOne({ _id: id, role: 'student' }).select('studentProfile studentOnboardingDraft');
      if (!current) return res.status(404).json({ error: 'Student account not found.' });
      const p = canonicalStudentProfile(current.studentProfile);
      const same = (p.revision === input.expectedRevision || p.revision === input.expectedRevision + 1) && p.gender === input.gender && p.dateOfBirth === input.dateOfBirth && JSON.stringify(p.selectedTalents) === JSON.stringify(input.selectedTalents) && JSON.stringify(p.customTalents) === JSON.stringify(input.customTalents) && (!input.complete || p.completed);
      if (same && (!p.completed || input.complete) && (!input.complete || !current.studentOnboardingDraft)) return res.json({ studentProfile: p });
      return res.status(409).json({ error: 'Profile changed. Reload your profile and try again.', code: 'PROFILE_CONFLICT', studentProfile: p });
    } catch {
      return res.status(503).json({ error: 'Profile update outcome could not be confirmed. Reload your profile.', code: 'PROFILE_OUTCOME_UNCERTAIN' });
    }
  });
  router.patch('/student/profile', authenticate, requireRole('student'), editRateLimiter, express.json({ limit: '8kb' }), async (req: Request, res: Response) => {
    const input = parseStudentProfileEditBody(req.body);
    if (!input) return res.status(400).json({ error: 'Invalid student profile request.', code: 'PROFILE_INVALID' });
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Profile service is temporarily unavailable.', code: 'PROFILE_UNAVAILABLE' });
    const id = req.user!.userId;
    try {
      // A preflight read is necessary: canonical projection omits malformed legacy fields.
      // Reject those records instead of silently replacing hidden data via a full snapshot.
      const before = await UserModel.findOne({ _id: id, role: 'student' }).select('studentProfile mustChangePassword tokenVersion');
      if (!before) return res.status(401).json({ error: 'Student account is unavailable.', code: 'PROFILE_ACCOUNT_UNAVAILABLE' });
      if ((before.tokenVersion ?? 0) !== (req.user!.tokenVersion ?? 0)) return res.status(401).json({ error: 'Session is no longer valid.', code: 'PROFILE_SESSION_CHANGED' });
      if (before.mustChangePassword) return res.status(403).json({ error: 'Password change is required.', code: 'PASSWORD_CHANGE_REQUIRED' });
      const raw = before.studentProfile;
      if (!raw?.completedAt) return res.status(409).json({ error: 'Complete onboarding before editing your profile.', code: 'PROFILE_INCOMPLETE' });
      const canonical = canonicalStudentProfile(raw);
      if (!canonical.completed || raw.dateOfBirth !== canonical.dateOfBirth ||
        raw.gender !== canonical.gender || JSON.stringify(raw.selectedTalents) !== JSON.stringify(canonical.selectedTalents) ||
        JSON.stringify(raw.customTalents) !== JSON.stringify(canonical.customTalents)) {
        return res.status(409).json({ error: 'Your saved profile needs review before editing.', code: 'PROFILE_REVIEW_REQUIRED' });
      }
      if (canonical.revision !== input.expectedRevision) return res.status(409).json({ error: 'Profile changed. Reload your profile and try again.', code: 'PROFILE_CONFLICT', studentProfile: canonical });
      const filter = { _id: id, role: 'student', mustChangePassword: false, 'studentProfile.completedAt': { $exists: true }, 'studentProfile.revision': input.expectedRevision,
        $expr: { $eq: [{ $ifNull: ['$tokenVersion', 0] }, req.user!.tokenVersion ?? 0] } };
      const set: Record<string, unknown> = {
        'studentProfile.selectedTalents': input.selectedTalents,
        'studentProfile.customTalents': input.customTalents,
      };
      if (input.gender) set['studentProfile.gender'] = input.gender;
      if (input.dateOfBirth) set['studentProfile.dateOfBirth'] = input.dateOfBirth;
      const unset: Record<string, 1> = {};
      if (!input.gender) unset['studentProfile.gender'] = 1;
      if (!input.dateOfBirth) unset['studentProfile.dateOfBirth'] = 1;
      const saved = await UserModel.findOneAndUpdate(filter, { $set: set, $unset: unset, $inc: { 'studentProfile.revision': 1 } }, { returnDocument: 'after', runValidators: true });
      if (saved) return res.json({ studentProfile: canonicalStudentProfile(saved.studentProfile) });
      const current = await UserModel.findOne({ _id: id, role: 'student' }).select('studentProfile mustChangePassword tokenVersion');
      if (!current) return res.status(401).json({ error: 'Student account is unavailable.', code: 'PROFILE_ACCOUNT_UNAVAILABLE' });
      if ((current.tokenVersion ?? 0) !== (req.user!.tokenVersion ?? 0)) return res.status(401).json({ error: 'Session is no longer valid.', code: 'PROFILE_SESSION_CHANGED' });
      if (current.mustChangePassword) return res.status(403).json({ error: 'Password change is required.', code: 'PASSWORD_CHANGE_REQUIRED' });
      const profile = canonicalStudentProfile(current.studentProfile);
      if (!profile.completed) return res.status(409).json({ error: 'Complete onboarding before editing your profile.', code: 'PROFILE_INCOMPLETE' });
      return res.status(409).json({ error: 'Profile changed. Reload your profile and try again.', code: 'PROFILE_CONFLICT', studentProfile: profile });
    } catch (error) {
      if (error instanceof mongoose.Error.ValidationError) return res.status(400).json({ error: 'Invalid student profile request.', code: 'PROFILE_INVALID' });
      return res.status(503).json({ error: 'Profile update outcome could not be confirmed. Check your saved profile before retrying.', code: 'PROFILE_OUTCOME_UNCERTAIN' });
    }
  });
  return router;
}
