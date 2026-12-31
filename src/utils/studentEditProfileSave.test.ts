import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkStudentEditStatus, classifyStudentEditSnapshot, remainingRetrySeconds, retryAfterDeadline, saveStudentEditProfile } from './studentEditProfileSave.ts';
import type { StudentEditProfilePayload } from '../components/StudentEditProfile.tsx';

const request: StudentEditProfilePayload = { expectedRevision: 7, gender: 'female', dateOfBirth: null, selectedTalents: ['coding', 'drawing'], customTalents: ['Robotics'] };
const saved = { completed: true, revision: 8, gender: 'female', selectedTalents: ['drawing', 'coding'], customTalents: ['Robotics'] };
const account = 'student-a';
const headers = { Authorization: 'Bearer mock', 'Content-Type': 'application/json' };
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: extra });

test('PATCH sends only approved fields and accepts a matching canonical response without a GET', async () => {
  const calls: string[] = [];
  const result = await saveStudentEditProfile(request, account, async (url, init) => {
    calls.push(url);
    assert.equal(url, '/api/student/profile');
    assert.equal(init?.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init?.body)), request);
    return json({ studentProfile: saved });
  }, headers);
  assert.equal(result.kind, 'saved');
  assert.deepEqual(calls, ['/api/student/profile']);
});

test('409 conflict exposes the newer canonical profile without another write', async () => {
  const result = await saveStudentEditProfile(request, account, async () => json({ code: 'PROFILE_CONFLICT', studentProfile: { ...saved, revision: 9, gender: 'male' } }, 409), headers);
  assert.equal(result.kind, 'conflict');
  if (result.kind === 'conflict') assert.equal(result.profile.revision, 9);
});

test('rate limit preserves Retry-After and avoids reconciliation or repeat PATCH', async () => {
  let calls = 0;
  const result = await saveStudentEditProfile(request, account, async () => { calls++; return json({ code: 'RATE_LIMITED' }, 429, { 'Retry-After': '30' }); }, headers);
  assert.deepEqual(result, { kind: 'rate', retryAfter: '30' });
  assert.equal(calls, 1);
});

test('Retry-After countdown uses an absolute deadline and rejects missing or invalid values', () => {
  assert.equal(retryAfterDeadline('35', 1000), 36000);
  assert.equal(remainingRetrySeconds(36000, 1000), 35);
  assert.equal(remainingRetrySeconds(36000, 10250), 26);
  assert.equal(remainingRetrySeconds(36000, 36000), 0);
  assert.equal(retryAfterDeadline('7200', 1000), 3601000);
  for (const value of [null, '', 'abc', '0', '-2', 'Infinity']) assert.equal(retryAfterDeadline(value, 1000), null);
});

test('rate countdown stops at expiry and cleans up its single timer', () => {
  const portal = readFileSync(new URL('../components/StudentPortal.tsx', import.meta.url), 'utf8');
  const effect = portal.match(/useEffect\(\(\) => \{\s*if \(!editRateUntil \|\| editOutcome\?\.kind !== 'rate'\) return;[\s\S]*?\}, \[editRateUntil, editOutcome\?\.kind\]\);/);
  assert.ok(effect);
  assert.doesNotMatch(effect[0], /saveStudentEditProfile|authenticatedFetch|fetch\(/);
  let now = 1000;
  let tick: (() => void) | null = null;
  let clears = 0;
  let remaining = -1;
  let deadline = 36000;
  let outcome: { kind: string } | null = { kind: 'rate' };
  let cleanup: (() => void) | undefined;
  new Function('useEffect', 'editRateUntil', 'editOutcome', 'remainingRetrySeconds', 'setEditRateRemaining', 'setEditRateUntil', 'setEditOutcome', 'setInterval', 'clearInterval', 'Date', effect[0])(
    (run: () => (() => void) | undefined) => { cleanup = run(); }, deadline, outcome, remainingRetrySeconds,
    (value: number) => { remaining = value; }, (value: number) => { deadline = value; },
    (update: (current: { kind: string } | null) => { kind: string } | null) => { outcome = update(outcome); },
    (callback: () => void, ms: number) => { assert.equal(ms, 1000); tick = callback; return 1; },
    () => { clears++; }, { now: () => now },
  );
  assert.equal(remaining, 35);
  now = 11100;
  (tick as (() => void) | null)?.();
  assert.equal(remaining, 25);
  now = 36100;
  (tick as (() => void) | null)?.();
  assert.equal(remaining, 0);
  assert.equal(deadline, 0);
  assert.equal(outcome, null);
  cleanup?.();
  assert.ok(clears >= 2);
  assert.match(portal, /if \(!editRoute\) \{[\s\S]*?setEditRateUntil\(0\);\s*setEditRateRemaining\(0\)/);
  assert.match(portal, /saveBlocked=\{Date\.now\(\) < editRateUntil\}/);
  assert.match(portal, /setEditRateUntil\(deadline \?\? 0\)/);
});

test('malformed success and lost response reconcile by GET without replaying the write', async () => {
  for (const patch of [json({ studentProfile: { ...saved, revision: 7 } }), new Error('lost connection')]) {
    const paths: string[] = [];
    const result = await saveStudentEditProfile(request, account, async (url) => {
      paths.push(url);
      if (url === '/api/student/profile') { if (patch instanceof Error) throw patch; return patch; }
      return json({ id: account, role: 'student', mustChangePassword: false, studentProfile: saved });
    }, headers);
    assert.equal(result.kind, 'saved');
    assert.deepEqual(paths, ['/api/student/profile', '/api/auth/me']);
  }
});

test('an old revision and failed status read remain uncertain; a later status check can confirm', async () => {
  const old = { ...saved, revision: 7, gender: 'male' };
  const first = await saveStudentEditProfile(request, account, async (url) => url === '/api/student/profile' ? json({ code: 'PROFILE_OUTCOME_UNCERTAIN' }, 503) : json({ id: account, role: 'student', studentProfile: old }), headers);
  assert.equal(first.kind, 'uncertain');
  assert.equal((await checkStudentEditStatus(request, account, async () => json({ id: account, role: 'student', studentProfile: old }), headers)).kind, 'unchanged');
  assert.equal((await checkStudentEditStatus(request, account, async () => json({ id: account, role: 'student', studentProfile: saved }), headers)).kind, 'saved');
  assert.equal((await checkStudentEditStatus(request, account, async () => { throw new Error('offline'); }, headers)).kind, 'uncertain');
});

test('background refresh must classify a matching next revision before declaring a conflict', () => {
  const portal = readFileSync(new URL('../components/StudentPortal.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(portal, /if \(editDirtyRef\.current \|\| editOutcome\?\.kind === 'uncertain'\) \{\s*setEditOutcome\(\{ kind: 'conflict', profile: canonicalProfile \}\)/);
  assert.match(portal, /classifyStudentEditSnapshot\(editPendingRequest\.current, user\.id/);
  assert.match(portal, /if \(outcome\.kind === 'saved'\) \{ finishEditSave\(outcome\.profile\); return; \}/);
  assert.equal(classifyStudentEditSnapshot(request, account, { id: account, role: 'student', studentProfile: saved }).kind, 'saved');
  assert.equal(classifyStudentEditSnapshot(request, account, { id: account, role: 'student', studentProfile: { ...saved, gender: 'male' } }).kind, 'conflict');
  assert.equal(classifyStudentEditSnapshot(request, account, { id: account, role: 'student', studentProfile: { ...saved, revision: 7 } }).kind, 'unchanged');
  assert.equal(classifyStudentEditSnapshot(request, 'student-b', { id: account, role: 'student', studentProfile: saved }).kind, 'auth');
});

test('Retry Status Check uses only a GET and never replays the profile PATCH', async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const outcome = await checkStudentEditStatus(request, account, async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    return json({ id: account, role: 'student', studentProfile: saved });
  }, headers);
  assert.equal(outcome.kind, 'saved');
  assert.deepEqual(calls, [{ url: '/api/auth/me', method: 'GET' }]);
});

test('offline save stays uncertain, then a successful old-revision status read permits explicit retry', async () => {
  const old = { ...saved, revision: 7, gender: 'male' };
  const calls: string[] = [];
  const first = await saveStudentEditProfile(request, account, async (url) => {
    calls.push(url);
    if (url === '/api/student/profile') throw new Error('offline');
    throw new Error('offline');
  }, headers);
  assert.equal(first.kind, 'uncertain');
  assert.deepEqual(calls, ['/api/student/profile', '/api/auth/me']);
  const checked = await checkStudentEditStatus(request, account, async (url) => {
    calls.push(url);
    return json({ id: account, role: 'student', studentProfile: old });
  }, headers);
  assert.equal(checked.kind, 'unchanged');
  assert.deepEqual(calls, ['/api/student/profile', '/api/auth/me', '/api/auth/me']);
});

test('explicit retry uses original revision; either racing request can commit only once', async () => {
  for (const firstToCommit of [true, false]) {
    let revision = request.expectedRevision;
    const methods: string[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      methods.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/auth/me') return json({ id: account, role: 'student', studentProfile: { ...saved, revision } });
      if (revision === request.expectedRevision) { revision++; return json({ studentProfile: saved }); }
      return json({ code: 'PROFILE_CONFLICT', studentProfile: saved }, 409);
    };
    const status = await checkStudentEditStatus(request, account, fetcher, headers);
    assert.equal(status.kind, 'unchanged');
    if (firstToCommit) await fetcher('/api/student/profile', { method: 'PATCH' });
    const retry = await saveStudentEditProfile(request, account, fetcher, headers);
    assert.equal(retry.kind, 'saved');
    if (!firstToCommit) assert.equal((await fetcher('/api/student/profile', { method: 'PATCH' })).status, 409);
    assert.equal(revision, request.expectedRevision + 1);
    assert.equal(methods.filter((method) => method === 'GET /api/auth/me').length, 1);
  }
});

test('retry conflict returns a genuine conflict when canonical choices differ', async () => {
  const other = { ...saved, gender: 'male' };
  const outcome = await saveStudentEditProfile(request, account, async () => json({ code: 'PROFILE_CONFLICT', studentProfile: other }, 409), headers);
  assert.equal(outcome.kind, 'conflict');
});

test('explicit retry remains bounded by existing save and status timeouts', () => {
  const source = readFileSync(new URL('./studentEditProfileSave.ts', import.meta.url), 'utf8');
  assert.match(source, /'\/api\/student\/profile', \{ method: 'PATCH'[\s\S]*?15000/);
  assert.match(source, /'\/api\/auth\/me', \{ headers, cache: 'no-store' \}, 10000/);
  const portal = readFileSync(new URL('../components/StudentPortal.tsx', import.meta.url), 'utf8');
  assert.match(portal, /const retryEditSave = async \(\) => \{[\s\S]*?editOutcome\?\.kind !== 'unchanged'[\s\S]*?editBusyRef\.current[\s\S]*?saveStudentEditProfile\(payload, user\.id/);
  assert.match(portal, /editPendingRequest\.current = Object\.freeze/);
  assert.match(portal, /editPendingAccountId\.current !== user\.id/);
  assert.match(portal, /editOutcome\?\.kind === 'uncertain' \|\| editOutcome\?\.kind === 'unchanged' \? 'Your last save may still complete/);
  assert.match(portal, /editGeneration\.current[\s\S]*?controller\.signal\.aborted/);
  const backend = readFileSync(new URL('../../backend/routes/studentProfile.ts', import.meta.url), 'utf8');
  assert.match(backend, /router\.patch\('\/student\/profile', authenticate, requireRole\('student'\), editRateLimiter/);
  assert.match(backend, /'studentProfile\.revision': input\.expectedRevision/);
  assert.match(backend, /\$inc: \{ 'studentProfile\.revision': 1 \}/);
  assert.match(backend, /findOneAndUpdate\(filter, \{ \$set: set, \$unset: unset, \$inc:/);
});

test('different account, mandatory state and changed profile cannot be adopted as this save', async () => {
  assert.equal((await checkStudentEditStatus(request, account, async () => json({ id: 'student-b', role: 'student', studentProfile: saved }), headers)).kind, 'auth');
  assert.equal((await checkStudentEditStatus(request, account, async () => json({ id: account, role: 'student', mustChangePassword: true, studentProfile: saved }), headers)).kind, 'ineligible');
  const conflict = await checkStudentEditStatus(request, account, async () => json({ id: account, role: 'student', studentProfile: { ...saved, gender: 'male' } }), headers);
  assert.equal(conflict.kind, 'conflict');
  assert.equal((await saveStudentEditProfile(request, account, async () => json({ code: 'PROFILE_REVIEW_REQUIRED' }, 409), headers)).kind, 'review');
  assert.equal((await saveStudentEditProfile(request, account, async () => json({ code: 'PROFILE_INVALID' }, 400), headers)).kind, 'validation');
  assert.equal((await saveStudentEditProfile(request, account, async () => json({ code: 'RATE_LIMIT_UNAVAILABLE' }, 503), headers)).kind, 'unavailable');
});

test('portal integrates guarded edit navigation and no browser storage for choices', () => {
  const portal = readFileSync(new URL('../components/StudentPortal.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  assert.match(app, /normalized === '\/student\/profile\/edit'/);
  assert.match(app, /onRegisterEditGuard=/);
  assert.match(app, /window\.history\.go\(-delta\)/);
  assert.match(app, /allowNextPop\.current = true; window\.history\.go\(delta\)/);
  assert.match(app, /currentUser\.role !== 'student'/);
  assert.match(portal, /showEdit = editRoute && isDashboard && !!canonicalProfile\?\.completed && !!confirmedTests/);
  assert.match(portal, /if \(editBusyRef\.current\) return true/);
  assert.match(portal, /if \(!editDirtyRef\.current && editOutcome\?\.kind !== 'uncertain' && editOutcome\?\.kind !== 'unchanged'\) return false/);
  assert.match(portal, /if \(!showEdit \|\| !user\.id \|\| editBusyRef\.current/);
  assert.match(portal, /editBusyRef\.current = true;\s*setEditBusy\(true\)/);
  assert.match(portal, /editBaseProfile \?\? canonicalProfile/);
  assert.match(portal, /window\.addEventListener\('beforeunload', warn\)/);
  assert.match(portal, /Retry Status Check/);
  assert.match(portal, /Use Saved Profile/);
  assert.match(portal, /Keep My Choices/);
  assert.match(portal, /Unsaved changes/);
  assert.match(portal, /onProfileSaved\(user\.id, profile\)/);
  assert.doesNotMatch(portal, /localStorage\.setItem\([^)]*profile|sessionStorage\.setItem\([^)]*profile/);
});
