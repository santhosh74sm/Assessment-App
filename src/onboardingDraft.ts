import type { StudentOnboardingDraft, StudentProfile } from './types.ts';
import { fetchJsonWithTimeout } from './utils/studentAnswerSave.ts';
import { isStudentProfile, validDateOfBirth } from './studentProfile.ts';

export type DraftSnapshot = Pick<StudentOnboardingDraft, 'step' | 'gender' | 'dateOfBirth' | 'selectedTalents' | 'customTalents'>;
export type DraftAttempt = { snapshot: DraftSnapshot; expectedRevision: number; writeId: string };
export function restoredOnboardingStep(draft: StudentOnboardingDraft | null, today: string): number {
  return draft?.dateOfBirth && !validDateOfBirth(draft.dateOfBirth, today) ? 2 : draft?.step ?? 0;
}
export type DraftRead = { kind: 'ready'; draft: StudentOnboardingDraft | null } | { kind: 'completed'; profile?: StudentProfile } | { kind: 'auth' } | { kind: 'error' };
export type DraftWrite = { kind: 'saved'; draft: StudentOnboardingDraft } | { kind: 'conflict'; draft: StudentOnboardingDraft | null } | { kind: 'completed'; profile?: StudentProfile } | { kind: 'auth' } | { kind: 'validation' } | { kind: 'retry' } | { kind: 'unconfirmed'; attempt: DraftAttempt };
type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export async function runDraftSaveSafely(run: () => Promise<boolean>, onFailure: (error: unknown) => void): Promise<boolean> {
  try { return await run(); }
  catch (error) { onFailure(error); return false; }
}

export function enqueueDraftWrite(
  tail: { current: Promise<unknown> },
  write: () => Promise<boolean>,
  currentNavigationEpoch: () => number,
  autoEpoch?: number,
): Promise<boolean> {
  const task = tail.current.then(() => autoEpoch !== undefined && autoEpoch !== currentNavigationEpoch() ? false : write());
  tail.current = task.then(() => {}, () => {});
  return task;
}

export function onboardingRecoveryPanel(
  step: number,
  assessmentCheckFailed: boolean,
  saveStatus: 'idle' | 'saving' | 'error' | 'unconfirmed' | 'auth',
  hasDraftConflict: boolean,
): 'none' | 'draft' | 'conflict' | 'assessment' {
  if (hasDraftConflict) return 'conflict';
  if (saveStatus === 'error' || saveStatus === 'unconfirmed') return 'draft';
  if (saveStatus === 'auth' || saveStatus === 'saving') return 'none';
  return step === 4 && assessmentCheckFailed ? 'assessment' : 'none';
}

export function isOnboardingDraft(value: unknown): value is StudentOnboardingDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<StudentOnboardingDraft>;
  return draft.schemaVersion === 1 && Number.isSafeInteger(draft.step) && draft.step! >= 0 && draft.step! <= 4 &&
    Number.isSafeInteger(draft.revision) && draft.revision! >= 1 && typeof draft.updatedAt === 'string' &&
    typeof draft.writeId === 'string' && Array.isArray(draft.selectedTalents) && Array.isArray(draft.customTalents) &&
    (draft.gender === undefined || draft.gender === 'male' || draft.gender === 'female') &&
    (draft.dateOfBirth === undefined || typeof draft.dateOfBirth === 'string');
}

export async function readOnboardingDraft(fetcher: Fetcher, headers: Record<string, string>, signal?: AbortSignal): Promise<DraftRead> {
  try {
    const response = await fetchJsonWithTimeout(fetcher, '/api/student/onboarding-draft', { headers, cache: 'no-store' }, 10000, signal);
    if (response.status === 401 || response.status === 403) return { kind: 'auth' };
    if (!response.ok || !response.body || typeof response.body !== 'object') return { kind: 'error' };
    const body = response.body as Record<string, unknown>;
    if (body.completed === true) return { kind: 'completed' };
    if (body.completed !== false || (body.draft !== null && !isOnboardingDraft(body.draft))) return { kind: 'error' };
    return { kind: 'ready', draft: body.draft };
  } catch { return { kind: 'error' }; }
}

function sameSnapshot(draft: StudentOnboardingDraft, snapshot: DraftSnapshot): boolean {
  return draft.step === snapshot.step && draft.gender === snapshot.gender && draft.dateOfBirth === snapshot.dateOfBirth &&
    JSON.stringify(draft.selectedTalents) === JSON.stringify(snapshot.selectedTalents) &&
    JSON.stringify(draft.customTalents) === JSON.stringify(snapshot.customTalents);
}

export async function reconcileOnboardingDraft(attempt: DraftAttempt, fetcher: Fetcher, headers: Record<string, string>): Promise<DraftWrite> {
  const read = await readOnboardingDraft(fetcher, headers);
  if (read.kind === 'auth') return { kind: 'auth' };
  if (read.kind === 'completed') return { kind: 'completed' };
  if (read.kind === 'error') return { kind: 'unconfirmed', attempt };
  const draft = read.draft;
  if (draft?.writeId === attempt.writeId && sameSnapshot(draft, attempt.snapshot)) return { kind: 'saved', draft };
  if ((draft?.revision ?? 0) === attempt.expectedRevision) return { kind: 'retry' };
  return { kind: 'conflict', draft };
}

export async function writeOnboardingDraft(attempt: DraftAttempt, fetcher: Fetcher, headers: Record<string, string>): Promise<DraftWrite> {
  try {
    const response = await fetchJsonWithTimeout(fetcher, '/api/student/onboarding-draft', {
      method: 'PUT', headers,
      body: JSON.stringify({ ...attempt.snapshot, gender: attempt.snapshot.gender ?? null, dateOfBirth: attempt.snapshot.dateOfBirth ?? null, expectedRevision: attempt.expectedRevision, writeId: attempt.writeId }),
    }, 15000);
    const body = response.body && typeof response.body === 'object' ? response.body as Record<string, unknown> : null;
    if (response.ok) return isOnboardingDraft(body?.draft) ? { kind: 'saved', draft: body.draft } : { kind: 'unconfirmed', attempt };
    if (response.status === 400) return { kind: 'validation' };
    if (response.status === 401 || response.status === 403) return { kind: 'auth' };
    if (response.status === 409) {
      if (body?.code === 'DRAFT_COMPLETED') return { kind: 'completed', ...(isStudentProfile(body.studentProfile) ? { profile: body.studentProfile } : {}) };
      if (body?.draft === null || isOnboardingDraft(body?.draft)) return { kind: 'conflict', draft: body.draft as StudentOnboardingDraft | null };
    }
  } catch { /* Reconcile a possible server write before offering Retry. */ }
  return reconcileOnboardingDraft(attempt, fetcher, headers);
}
