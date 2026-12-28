import type { StudentProfile } from './types.ts';
import { fetchJsonWithTimeout } from './utils/studentAnswerSave.ts';

export const TALENTS = [
  'drawing', 'music', 'singing', 'dancing', 'sports', 'acting', 'coding', 'mathematics',
  'science', 'problem_solving', 'logical_thinking', 'creativity', 'reading', 'writing',
  'storytelling', 'public_speaking', 'leadership', 'teamwork', 'photography', 'crafts',
  'chess', 'gardening', 'cooking', 'designing',
] as const;

const talentNames = new Set(TALENTS.map((id) => id.replaceAll('_', ' ')));

export function isStudentProfile(value: unknown): value is StudentProfile {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<StudentProfile>;
  return Number.isSafeInteger(p.revision) && (p.revision ?? -1) >= 0 &&
    typeof p.completed === 'boolean' && Array.isArray(p.selectedTalents) &&
    Array.isArray(p.customTalents);
}

export function validDateOfBirth(value: string, today = new Date().toISOString().slice(0, 10)): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] && value <= today;
}

export function normalizeCustomTalent(value: string): string {
  return value.trim().normalize('NFC');
}

export function customTalentError(value: string, existing: string[]): string | null {
  const normalized = normalizeCustomTalent(value);
  const utf8Bytes = new TextEncoder().encode(value).length;
  if (!value.trim()) return 'Type a talent to add.';
  if (value.length > 100 || [...value].length > 50 || utf8Bytes > 200) {
    return 'Keep your talent name to 50 characters or fewer.';
  }
  if (/[\p{Cc}\p{Cs}\p{Cf}]/u.test(value)) {
    return 'Remove invisible or unsupported characters and try again.';
  }
  const folded = normalized.toLocaleLowerCase();
  if (talentNames.has(folded.replaceAll('_', ' ')) || existing.some((item) => item.toLocaleLowerCase() === folded)) {
    return 'That talent is already listed.';
  }
  return null;
}

export function shouldShowStudentOnboarding(options: {
  mustChangePassword?: boolean;
  profile: StudentProfile | null;
  assessmentStatus: 'loading' | 'error' | 'success';
  hasInProgressAssessment: boolean;
  hasActiveTest: boolean;
  hasTestResult: boolean;
}): boolean {
  return !options.mustChangePassword && !!options.profile && !options.profile.completed &&
    options.assessmentStatus === 'success' && !options.hasInProgressAssessment &&
    !options.hasActiveTest && !options.hasTestResult;
}

export type OnboardingChoices = Pick<StudentProfile, 'gender' | 'dateOfBirth' | 'selectedTalents' | 'customTalents'>;
export type OnboardingSaveResult =
  | { kind: 'saved'; profile: StudentProfile }
  | { kind: 'completed_elsewhere'; profile: StudentProfile }
  | { kind: 'conflict'; profile: StudentProfile }
  | { kind: 'uncertain'; profile: StudentProfile }
  | { kind: 'validation' }
  | { kind: 'auth' }
  | { kind: 'unconfirmed' };

export async function saveStudentOnboarding(
  choices: OnboardingChoices,
  revision: number,
  fetcher: (url: string, init?: RequestInit) => Promise<Response>,
  headers: Record<string, string>,
): Promise<OnboardingSaveResult> {
  const matches = (profile: StudentProfile) => profile.completed &&
    profile.gender === choices.gender && profile.dateOfBirth === choices.dateOfBirth &&
    JSON.stringify(profile.selectedTalents) === JSON.stringify(choices.selectedTalents) &&
    JSON.stringify(profile.customTalents) === JSON.stringify(choices.customTalents);
  const reconcile = async (): Promise<OnboardingSaveResult> => {
    try {
      const result = await fetchJsonWithTimeout(fetcher, '/api/auth/me', { headers, cache: 'no-store' }, 10000);
      const data = result.body && typeof result.body === 'object' ? result.body as Record<string, unknown> : null;
      const profile = isStudentProfile(data?.studentProfile) ? data.studentProfile : null;
      if (!profile) return { kind: 'unconfirmed' };
      if (matches(profile)) return { kind: 'saved', profile };
      return { kind: profile.completed ? 'completed_elsewhere' : 'uncertain', profile };
    } catch { return { kind: 'unconfirmed' }; }
  };
  try {
    const response = await fetchJsonWithTimeout(fetcher, '/api/student/profile', {
      method: 'PUT', headers,
      body: JSON.stringify({
        gender: choices.gender ?? null,
        dateOfBirth: choices.dateOfBirth ?? null,
        selectedTalents: choices.selectedTalents,
        customTalents: choices.customTalents,
        expectedRevision: revision,
        complete: true,
      }),
    }, 15000);
    const data = response.body && typeof response.body === 'object' ? response.body as Record<string, unknown> : null;
    const profile = isStudentProfile(data?.studentProfile) ? data.studentProfile : null;
    if (response.ok) return profile?.completed ? { kind: 'saved', profile } : { kind: 'unconfirmed' };
    if (response.status === 400) return { kind: 'validation' };
    if (response.status === 401 || response.status === 403) return { kind: 'auth' };
    if (response.status === 409 && profile) return { kind: profile.completed ? 'completed_elsewhere' : 'conflict', profile };
    return reconcile();
  } catch { return reconcile(); }
}
