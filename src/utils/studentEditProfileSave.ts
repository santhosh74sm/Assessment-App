import type { StudentProfile } from '../types.ts';
import type { StudentEditProfilePayload } from '../components/StudentEditProfile.tsx';
import { isStudentProfile, normalizeCustomTalent } from '../studentProfile.ts';
import { fetchJsonWithTimeout } from './studentAnswerSave.ts';

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export type EditSaveOutcome =
  | { kind: 'saved' | 'conflict'; profile: StudentProfile }
  | { kind: 'validation' | 'review' | 'ineligible' | 'auth' | 'uncertain' | 'unchanged' | 'unavailable' }
  | { kind: 'rate'; retryAfter: string | null };

export function retryAfterDeadline(value: string | null, now: number): number | null {
  if (!value?.trim()) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? now + Math.min(seconds, 3600) * 1000 : null;
}

export function remainingRetrySeconds(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const confirmedProfile = (value: unknown): StudentProfile | null => {
  if (!isStudentProfile(value) || !value.completed || !Number.isSafeInteger(value.revision)) return null;
  return value;
};
const matches = (profile: StudentProfile, request: StudentEditProfilePayload) =>
  (profile.gender ?? null) === request.gender && (profile.dateOfBirth ?? null) === request.dateOfBirth &&
  [...profile.selectedTalents].sort().join('\u0000') === [...request.selectedTalents].sort().join('\u0000') &&
  profile.customTalents.map(normalizeCustomTalent).sort().join('\u0000') === request.customTalents.map(normalizeCustomTalent).sort().join('\u0000');

export function classifyStudentEditSnapshot(request: StudentEditProfilePayload, accountId: string, value: unknown): EditSaveOutcome {
  const body = record(value);
  if (body?.id !== accountId || body.role !== 'student') return { kind: 'auth' };
  if (body.mustChangePassword === true) return { kind: 'ineligible' };
  const profile = confirmedProfile(body.studentProfile);
  if (!profile) return { kind: 'ineligible' };
  if (profile.revision === request.expectedRevision + 1 && matches(profile, request)) return { kind: 'saved', profile };
  if (profile.revision > request.expectedRevision) return { kind: 'conflict', profile };
  if (profile.revision === request.expectedRevision) return { kind: 'unchanged' };
  return { kind: 'uncertain' };
}

/** A read of the old revision is still uncertain: the timed-out PATCH may commit later. */
export async function checkStudentEditStatus(
  request: StudentEditProfilePayload, accountId: string, fetcher: Fetcher, headers: Record<string, string>, signal?: AbortSignal,
): Promise<EditSaveOutcome> {
  try {
    const response = await fetchJsonWithTimeout(fetcher, '/api/auth/me', { headers, cache: 'no-store' }, 10000, signal);
    if (response.status === 401 || response.status === 403) return { kind: 'auth' };
    if (!response.ok || response.parseFailed) return { kind: 'uncertain' };
    return classifyStudentEditSnapshot(request, accountId, response.body);
  } catch { return { kind: 'uncertain' }; }
}

export async function saveStudentEditProfile(
  request: StudentEditProfilePayload, accountId: string, fetcher: Fetcher, headers: Record<string, string>, signal?: AbortSignal,
): Promise<EditSaveOutcome> {
  let retryAfter: string | null = null;
  try {
    const response = await fetchJsonWithTimeout(async (url, init) => {
      const result = await fetcher(url, init);
      retryAfter = result.headers?.get('Retry-After') ?? null;
      return result;
    }, '/api/student/profile', { method: 'PATCH', headers, body: JSON.stringify(request) }, 15000, signal);
    const body = record(response.body);
    const code = body?.code;
    if (response.status === 401 || code === 'PROFILE_SESSION_CHANGED' || code === 'PROFILE_ACCOUNT_UNAVAILABLE') return { kind: 'auth' };
    if (response.status === 403 || code === 'PASSWORD_CHANGE_REQUIRED' || code === 'PROFILE_INCOMPLETE') return { kind: 'ineligible' };
    if (response.status === 429) return { kind: 'rate', retryAfter };
    if (code === 'RATE_LIMIT_UNAVAILABLE' || code === 'PROFILE_UNAVAILABLE') return { kind: 'unavailable' };
    if (code === 'PROFILE_REVIEW_REQUIRED') return { kind: 'review' };
    if (response.status === 400) return { kind: 'validation' };
    if (response.status === 409 && code === 'PROFILE_CONFLICT') {
      const profile = confirmedProfile(body?.studentProfile);
      if (profile && profile.revision > request.expectedRevision) {
        const resolved = classifyStudentEditSnapshot(request, accountId, { id: accountId, role: 'student', studentProfile: profile });
        return resolved.kind === 'saved' ? resolved : { kind: 'conflict', profile };
      }
    }
    if (response.ok && !response.parseFailed) {
      const profile = confirmedProfile(body?.studentProfile);
      if (profile && profile.revision === request.expectedRevision + 1 && matches(profile, request)) return { kind: 'saved', profile };
    }
  } catch { /* A timeout or network error does not establish that the write failed. */ }
  const checked = await checkStudentEditStatus(request, accountId, fetcher, headers, signal);
  return checked.kind === 'unchanged' ? { kind: 'uncertain' } : checked;
}
