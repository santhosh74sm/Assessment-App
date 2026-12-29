import assert from 'node:assert/strict';
import { test } from 'node:test';
import { enqueueDraftWrite, onboardingRecoveryPanel, readOnboardingDraft, reconcileOnboardingDraft, restoredOnboardingStep, runDraftSaveSafely, writeOnboardingDraft } from './onboardingDraft.ts';
import type { DraftAttempt } from './onboardingDraft.ts';

const draft = { schemaVersion: 1, step: 3, gender: 'female', selectedTalents: ['drawing'], customTalents: ['Robotics'], revision: 2, updatedAt: '2025-01-01T00:00:00.000Z', writeId: '7e9b63dd-f95e-4b57-a2e8-a4f273a66b93' } as const;
const attempt: DraftAttempt = { snapshot: { step: 3, gender: 'female', dateOfBirth: undefined, selectedTalents: ['drawing'], customTalents: ['Robotics'] }, expectedRevision: 1, writeId: draft.writeId };
const response = (status: number, body: unknown) => Response.json(body, { status });

test('navigation supersedes waiting auto-save while an in-flight write finishes first', async () => {
  const tail = { current: Promise.resolve() as Promise<unknown> };
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let firstStarted!: () => void;
  const started = new Promise<void>((resolve) => { firstStarted = resolve; });
  let epoch = 0;
  const writes: string[] = [];
  const first = enqueueDraftWrite(tail, async () => { writes.push('started auto'); firstStarted(); await firstGate; return true; }, () => epoch, epoch);
  await started;
  const superseded = enqueueDraftWrite(tail, async () => { writes.push('stale auto'); return true; }, () => epoch, epoch);
  epoch++;
  const destination = enqueueDraftWrite(tail, async () => { writes.push('latest choices + destination'); return true; }, () => epoch);
  assert.deepEqual(writes, ['started auto']);
  releaseFirst();
  assert.deepEqual(await Promise.all([first, superseded, destination]), [true, false, true]);
  assert.deepEqual(writes, ['started auto', 'latest choices + destination']);
});

test('queued write failure releases the queue for a later retry', async () => {
  const tail = { current: Promise.resolve() as Promise<unknown> };
  const failed = enqueueDraftWrite(tail, async () => { throw new Error('offline'); }, () => 0);
  const retry = enqueueDraftWrite(tail, async () => true, () => 0);
  await assert.rejects(failed, /offline/);
  assert.equal(await retry, true);
});

test('draft save wrapper catches pre-request and asynchronous failures, then allows Retry', async () => {
  const failures: unknown[] = [];
  assert.equal(await runDraftSaveSafely(() => { throw new Error('before PUT'); }, (error) => failures.push(error)), false);
  assert.equal(await runDraftSaveSafely(() => Promise.reject(new Error('after PUT')), (error) => failures.push(error)), false);
  assert.equal(failures.length, 2);
  assert.equal(await runDraftSaveSafely(async () => true, (error) => failures.push(error)), true);
  assert.equal(failures.length, 2);
});

test('legacy out-of-range draft birthday returns to Birthday without losing other choices', () => {
  const old = { ...draft, selectedTalents: [...draft.selectedTalents], customTalents: [...draft.customTalents], dateOfBirth: '0555-05-04' };
  assert.equal(restoredOnboardingStep(old, '2025-05-04'), 2);
  assert.equal(restoredOnboardingStep({ ...old, dateOfBirth: '1905-05-04' }, '2025-05-04'), 3);
  assert.equal(restoredOnboardingStep({ ...old, dateOfBirth: undefined }, '2025-05-04'), 3);
  assert.deepEqual(old.selectedTalents, draft.selectedTalents);
});

test('restores saved step and choices or starts from no draft; rejects failed restore', async () => {
  assert.deepEqual(await readOnboardingDraft(async () => response(200, { completed: false, draft }), {}), { kind: 'ready', draft });
  assert.deepEqual(await readOnboardingDraft(async () => response(200, { completed: false, draft: null }), {}), { kind: 'ready', draft: null });
  assert.deepEqual(await readOnboardingDraft(async () => response(200, { completed: true, draft: null }), {}), { kind: 'completed' });
  assert.deepEqual(await readOnboardingDraft(async () => response(403, {}), {}), { kind: 'auth' });
  assert.deepEqual(await readOnboardingDraft(async () => Promise.reject(new Error('offline')), {}), { kind: 'error' });
});

test('refresh, re-login and another device receive the same saved step for all four pages', async () => {
  for (let step = 0; step <= 3; step++) {
    const saved = { ...draft, step, gender: step > 0 ? 'female' : undefined, selectedTalents: step > 2 ? ['drawing'] : [], customTalents: step > 2 ? ['Robotics'] : [] };
    const server = async () => response(200, { completed: false, draft: saved });
    for (const session of ['refresh', 're-login', 'other-device']) {
      const restored = await readOnboardingDraft(server, { 'X-Session-Test': session });
      assert.equal(restored.kind, 'ready');
      if (restored.kind === 'ready') {
        assert.equal(restored.draft?.step, step);
        assert.deepEqual(restored.draft?.customTalents, saved.customTalents);
      }
    }
  }
});

test('removed Review drafts are rejected by the client draft reader', async () => {
  assert.deepEqual(await readOnboardingDraft(async () => response(200, { completed: false, draft: { ...draft, step: 4 } }), {}), { kind: 'error' });
});

test('writes destination step with full snapshot and no account identifier', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const result = await writeOnboardingDraft(attempt, async (url, init) => { calls.push({ url, init }); return response(200, { draft }); }, { 'X-CSRF-Token': 'csrf' });
  assert.deepEqual(result, { kind: 'saved', draft });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/student/onboarding-draft');
  assert.equal(calls[0].init?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    step: 3, gender: 'female', dateOfBirth: null, selectedTalents: ['drawing'], customTalents: ['Robotics'], expectedRevision: 1, writeId: draft.writeId,
  });
});

test('uncertain write reconciles once and never blindly replays PUT', async () => {
  const calls: string[] = [];
  const result = await writeOnboardingDraft(attempt, async (url) => {
    calls.push(url);
    return url.endsWith('onboarding-draft') && calls.length === 1 ? response(503, {}) : response(200, { completed: false, draft });
  }, {});
  assert.deepEqual(result, { kind: 'saved', draft });
  assert.deepEqual(calls, ['/api/student/onboarding-draft', '/api/student/onboarding-draft']);
});

test('offline Retry must reconcile before a new write', async () => {
  const unconfirmed = await writeOnboardingDraft(attempt, async () => Promise.reject(new Error('offline')), {});
  assert.deepEqual(unconfirmed, { kind: 'unconfirmed', attempt });
  const retry = await reconcileOnboardingDraft(attempt, async () => response(200, { completed: false, draft: { ...draft, revision: 1, writeId: 'other' } }), {});
  assert.deepEqual(retry, { kind: 'retry' });
  const conflict = await reconcileOnboardingDraft(attempt, async () => response(200, { completed: false, draft: { ...draft, revision: 3, writeId: 'other' } }), {});
  assert.equal(conflict.kind, 'conflict');
});

test('first and second offline Talent attempts show one draft recovery without replaying an uncertain write', async () => {
  const requests: string[] = [];
  const offline = async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    throw new Error('offline');
  };
  assert.equal(onboardingRecoveryPanel(3, true, 'idle', false), 'assessment');
  assert.equal(onboardingRecoveryPanel(3, true, 'saving', false), 'none');
  const first = await writeOnboardingDraft(attempt, offline, {});
  assert.equal(first.kind, 'unconfirmed');
  assert.equal(onboardingRecoveryPanel(3, true, 'unconfirmed', false), 'draft');
  const second = await reconcileOnboardingDraft(attempt, offline, {});
  assert.equal(second.kind, 'unconfirmed');
  assert.equal(onboardingRecoveryPanel(3, true, 'unconfirmed', false), 'draft');
  assert.deepEqual(requests, [
    'PUT /api/student/onboarding-draft',
    'GET /api/student/onboarding-draft',
    'GET /api/student/onboarding-draft',
  ]);
});

test('assessment recovery is deferred to Talent and follows draft recovery', () => {
  for (let step = 0; step < 3; step++) {
    assert.equal(onboardingRecoveryPanel(step, true, 'idle', false), 'none');
    assert.equal(onboardingRecoveryPanel(step, true, 'error', false), 'draft');
  }
  assert.equal(onboardingRecoveryPanel(3, true, 'idle', false), 'assessment');
  assert.equal(onboardingRecoveryPanel(3, true, 'error', false), 'draft');
  assert.equal(onboardingRecoveryPanel(3, true, 'unconfirmed', false), 'draft');
  assert.equal(onboardingRecoveryPanel(3, true, 'idle', true), 'conflict');
  assert.equal(onboardingRecoveryPanel(3, true, 'saving', false), 'none');
  assert.equal(onboardingRecoveryPanel(3, true, 'auth', false), 'none');
  assert.equal(onboardingRecoveryPanel(3, false, 'idle', false), 'none');
});

test('auth, validation, completion and conflicting tabs do not retry writes', async () => {
  for (const [status, kind] of [[400, 'validation'], [401, 'auth'], [403, 'auth']] as const) {
    assert.equal((await writeOnboardingDraft(attempt, async () => response(status, {}), {})).kind, kind);
  }
  assert.equal((await writeOnboardingDraft(attempt, async () => response(409, { code: 'DRAFT_CONFLICT', draft: { ...draft, revision: 3, writeId: 'other' } }), {})).kind, 'conflict');
  assert.equal((await writeOnboardingDraft(attempt, async () => response(409, { code: 'DRAFT_COMPLETED' }), {})).kind, 'completed');
});
