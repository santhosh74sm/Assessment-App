import test from 'node:test';
import assert from 'node:assert/strict';
import { customTalentError, normalizeCustomTalent, saveStudentOnboarding, shouldShowStudentOnboarding, TALENTS, validDateOfBirth } from './studentProfile.ts';

const profile = { selectedTalents: [], customTalents: [], revision: 0, completed: false };
const eligibility = (changes: Partial<Parameters<typeof shouldShowStudentOnboarding>[0]> = {}) =>
  shouldShowStudentOnboarding({ profile, assessmentStatus: 'success', hasInProgressAssessment: false,
    hasActiveTest: false, hasTestResult: false, ...changes });

test('first login is eligible after assessment loading; password change and active attempts take priority', () => {
  assert.equal(eligibility(), true);
  assert.equal(eligibility({ assessmentStatus: 'loading' }), false);
  assert.equal(eligibility({ assessmentStatus: 'error' }), false);
  assert.equal(eligibility({ mustChangePassword: true }), false);
  assert.equal(eligibility({ hasInProgressAssessment: true }), false);
  assert.equal(eligibility({ hasActiveTest: true }), false);
  assert.equal(eligibility({ hasTestResult: true }), false);
});

test('completed and missing profiles bypass onboarding', () => {
  assert.equal(eligibility({ profile: { ...profile, completed: true } }), false);
  assert.equal(eligibility({ profile: null }), false);
});

test('calendar validation follows backend UTC date contract', () => {
  assert.equal(validDateOfBirth('', '2025-01-01'), false);
  assert.equal(validDateOfBirth('2024-02-29', '2025-01-01'), true);
  assert.equal(validDateOfBirth('2023-02-29', '2025-01-01'), false);
  assert.equal(validDateOfBirth('2024-04-31', '2025-01-01'), false);
  assert.equal(validDateOfBirth('2025-01-02', '2025-01-01'), false);
  assert.equal(validDateOfBirth('0000-01-01', '2025-01-01'), false);
  assert.equal(validDateOfBirth('0555-05-04', '2025-05-04'), false);
  assert.equal(validDateOfBirth('1800-01-01', '2025-05-04'), false);
  assert.equal(validDateOfBirth('1905-05-04', '2025-05-04'), true);
  assert.equal(validDateOfBirth('1905-05-03', '2025-05-04'), false);
  assert.equal(validDateOfBirth('2025-05-04', '2025-05-04'), true);
});

test('approved talents and custom duplicate and length rules', () => {
  assert.equal(TALENTS.length, 24);
  assert.equal(normalizeCustomTalent('  Cafe\u0301  '), 'Café');
  assert.equal(customTalentError('MUSIC', []), 'That talent is already listed.');
  assert.equal(customTalentError('Problem_Solving', []), 'That talent is already listed.');
  assert.equal(customTalentError('Poetry', ['poetry']), 'That talent is already listed.');
  assert.equal(customTalentError('   ', []), 'Type a talent to add.');
  assert.equal(customTalentError('x'.repeat(51), []), 'Keep your talent name to 50 characters or fewer.');
  assert.equal(customTalentError(`${' '.repeat(49)}Art`, []), 'Keep your talent name to 50 characters or fewer.');
  assert.equal(customTalentError('Paint\u0000', []), 'Remove invisible or unsupported characters and try again.');
  assert.equal(customTalentError('Poetry', []), null);
});

const choices = { gender: undefined, dateOfBirth: undefined, selectedTalents: [], customTalents: [] };
const response = (status: number, body: unknown) => Response.json(body, { status });

test('Finish sends only the approved fields and accepts canonical completion', async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const saved = { ...profile, completed: true, completedAt: '2025-01-01T00:00:00.000Z', revision: 1 };
  const result = await saveStudentOnboarding(choices, 0, async (url, init) => {
    requests.push({ url, init }); return response(200, { studentProfile: saved });
  }, { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' });
  assert.deepEqual(result, { kind: 'saved', profile: saved });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/student/profile');
  assert.equal(requests[0].init?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
    gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [], expectedRevision: 0, complete: true,
  });
  assert.equal((requests[0].init?.headers as Record<string, string>)['X-CSRF-Token'], 'csrf');
});

test('Finish includes the acknowledged draft revision without changing existing profile fields', async () => {
  let body: Record<string, unknown> | null = null;
  const saved = { ...profile, completed: true, revision: 1 };
  const result = await saveStudentOnboarding(choices, 0, async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return response(200, { studentProfile: saved });
  }, {}, 3);
  assert.equal(result.kind, 'saved');
  assert.equal((body as Record<string, unknown> | null)?.expectedDraftRevision, 3);
  assert.equal((body as Record<string, unknown> | null)?.complete, true);
});

test('validation and auth errors preserve the attempted choices without reconciliation', async () => {
  for (const [status, kind] of [[400, 'validation'], [401, 'auth'], [403, 'auth']] as const) {
    let count = 0;
    const result = await saveStudentOnboarding(choices, 0, async () => { count++; return response(status, { error: 'failure' }); }, {});
    assert.equal(result.kind, kind);
    assert.equal(count, 1);
  }
});

test('revision conflict returns canonical revision for intentional retry', async () => {
  const current = { ...profile, revision: 2, selectedTalents: ['drawing'] };
  const result = await saveStudentOnboarding(choices, 0, async () => response(409, { studentProfile: current }), {});
  assert.deepEqual(result, { kind: 'conflict', profile: current });
});

test('uncertain outcome checks auth/me once and never replays the write', async () => {
  const calls: string[] = [];
  const saved = { ...profile, completed: true, revision: 1 };
  const result = await saveStudentOnboarding(choices, 0, async (url) => {
    calls.push(url);
    return url === '/api/student/profile' ? response(503, { error: 'uncertain' }) : response(200, { studentProfile: saved });
  }, {});
  assert.deepEqual(result, { kind: 'saved', profile: saved });
  assert.deepEqual(calls, ['/api/student/profile', '/api/auth/me']);
});

test('different completed choices after an uncertain write are not claimed as saved', async () => {
  const other = { ...profile, completed: true, revision: 1, customTalents: ['Poetry'] };
  const result = await saveStudentOnboarding(choices, 0, async (url) =>
    url === '/api/student/profile' ? Promise.reject(new Error('network')) : response(200, { studentProfile: other }), {});
  assert.deepEqual(result, { kind: 'completed_elsewhere', profile: other });
});
