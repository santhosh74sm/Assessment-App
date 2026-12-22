import test from 'node:test';
import assert from 'node:assert/strict';
import type { StudentAssignmentView } from '../types.ts';
import {
  classifySubmitResponse,
  fetchJsonWithTimeout,
  formatIncompleteMessage,
  getAttemptPosition,
  reconcileSubmissionStatus,
  saveStudentAnswer,
} from './studentAnswerSave.ts';

const pending = { questionId: 'q1', answer: 'A', writtenExplanation: 'Reason' };
const now = '2026-12-01T12:00:00.000Z';
const deadline = '2026-12-01T12:01:00.000Z';
const initial = {
  assignmentId: 'attempt', activeQuestionId: 'q1', timerVersion: 1,
  activeQuestionStartedAt: now, serverNow: now, activeQuestionDeadlineAt: deadline,
  activeQuestionIndex: 0, totalQuestions: 2,
  questions: [{ questionId: 'q1', timeAllowedSeconds: 60 }],
} as StudentAssignmentView;
const saved = {
  ...initial, activeQuestionId: 'q2', timerVersion: 2, activeQuestionIndex: 1,
  questions: [{ questionId: 'q2', timeAllowedSeconds: 60 }],
};
const success = {
  success: true, questionId: 'q1', timeTakenSeconds: 7, activeQuestionId: 'q2', timerVersion: 2,
  activeQuestionStartedAt: now, serverNow: now, activeQuestionDeadlineAt: deadline,
  activeQuestionIndex: 1, totalQuestions: 2, questions: saved.questions,
};

test('failed answer save retains the same server position and safely retries the original draft', async () => {
  const calls: string[] = [];
  const result = await saveStudentAnswer(initial, pending, false, async action => {
    calls.push(action);
    if (action === 'answer') throw new Error('write rejected');
    return initial;
  });
  assert.deepEqual(calls, ['answer', 'start']);
  assert.equal(result.stillPending, true);
  assert.equal(getAttemptPosition(result.attempt).index, 0);
  assert.equal(result.attempt.questions[0].questionId, 'q1');

  calls.length = 0;
  const retried = await saveStudentAnswer(result.attempt, pending, true, async (action, draft) => {
    calls.push(action);
    if (action === 'start') return initial;
    assert.deepEqual(draft, pending);
    return success;
  });
  assert.deepEqual(calls, ['start', 'answer']);
  assert.equal(retried.stillPending, false);
  assert.equal(getAttemptPosition(retried.attempt).index, 1);
  assert.deepEqual(retried.attempt.questions, saved.questions);
  assert.equal(retried.attempt.activeQuestionDeadlineAt, deadline);
});

test('lost, stale or incomplete answer response restores the committed answer and timer', async () => {
  for (const reply of [new Error('network'), new Error('409 conflict'), { success: true }]) {
    const calls: string[] = [];
    const result = await saveStudentAnswer(initial, pending, false, async action => {
      calls.push(action);
      if (action === 'start') return saved;
      if (reply instanceof Error) throw reply;
      return reply;
    });
    assert.deepEqual(calls, ['answer', 'start']);
    assert.equal(result.stillPending, false);
    assert.equal(getAttemptPosition(result.attempt).index, 1);
    assert.equal(result.attempt.questions[0].questionId, 'q2');
    assert.equal(result.attempt.timerVersion, 2);
    assert.equal(result.attempt.activeQuestionDeadlineAt, deadline);
  }
});

test('a retry checks for a prior commit even if the first reconciliation failed', async () => {
  await assert.rejects(saveStudentAnswer(initial, pending, false, async action => {
    throw new Error(action === 'answer' ? 'response lost' : 'paused');
  }), /paused/);
  const restored = await saveStudentAnswer(initial, pending, true, async action => {
    assert.equal(action, 'start');
    return saved;
  });
  assert.equal(restored.stillPending, false);
  assert.equal(getAttemptPosition(restored.attempt).index, 1);
  await assert.rejects(saveStudentAnswer(initial, pending, true, async action => {
    assert.equal(action, 'start');
    throw new Error('still paused');
  }), /still paused/);
});

test('expiry advances without treating the pending answer as saved', async () => {
  const result = await saveStudentAnswer(initial, pending, false, async action => {
    assert.equal(action, 'answer');
    return { ...success, expired: true, expiredQuestionId: 'q1', answerAccepted: false };
  });
  assert.equal(result.stillPending, false);
  assert.equal(result.attempt.questions[0].questionId, 'q2');
  assert.equal(getAttemptPosition(result.attempt).index, 1);
});

test('resume rejects an unknown active question or missing timed deadline', () => {
  assert.throws(() => getAttemptPosition({ ...initial, activeQuestionId: 'missing' }), /position/);
  assert.throws(() => getAttemptPosition({ ...initial, activeQuestionDeadlineAt: undefined }), /timer/);
  assert.throws(() => getAttemptPosition({ ...initial, questions: [initial.questions[0], { questionId: 'future' } as any] }), /position/);
});

test('uncommitted or stale next-question replies are reconciled with authoritative Resume', async () => {
  for (const reply of [
    { ...success, activeQuestionIndex: 0 },
    { ...success, timerVersion: 1 },
    { ...success, questions: [{ questionId: 'q2' }, { questionId: 'q3' }] },
  ]) {
    const result = await saveStudentAnswer(initial, pending, false, async action => action === 'answer' ? reply : initial);
    assert.equal(result.stillPending, true);
    assert.equal(result.attempt.activeQuestionId, 'q1');
    assert.equal(result.attempt.timerVersion, 1);
  }
});

test('SA-03 classifySubmitResponse separates confirmed, uncertain, and definitive outcomes', () => {
  assert.deepEqual(
    classifySubmitResponse({ ok: true, status: 200, body: { status: 'COMPLETED', scoreOutOf100: 85 }, parseFailed: false }),
    { kind: 'completed', result: { status: 'COMPLETED', scoreOutOf100: 85 } },
  );
  // Malformed or unexpected 2xx responses are uncertain, never silently assumed failed or succeeded.
  for (const response of [
    { ok: true, status: 200, body: null, parseFailed: true },
    { ok: true, status: 200, body: {}, parseFailed: false },
    { ok: true, status: 200, body: { status: 'IN_PROGRESS' }, parseFailed: false },
    { ok: false, status: 408, body: { error: 'Timeout' }, parseFailed: false },
    { ok: false, status: 409, body: { error: 'The assessment changed in another session.' }, parseFailed: false },
    { ok: false, status: 500, body: { error: 'Server error' }, parseFailed: false },
    { ok: false, status: 503, body: null, parseFailed: true },
    { ok: false, status: 400, body: null, parseFailed: true },
    { ok: false, status: 400, body: { error: 'Assessment has already been completed.' }, parseFailed: false },
    { ok: false, status: 400, body: { error: 'Assessment has expired and can no longer be submitted.' }, parseFailed: false },
    { ok: false, status: 400, body: { error: 'Assessment was exited and cannot be submitted.' }, parseFailed: false },
  ]) {
    assert.equal(classifySubmitResponse(response).kind, 'uncertain');
  }
  assert.deepEqual(
    classifySubmitResponse({ ok: false, status: 400, body: { error: 'Invalid answer format.' }, parseFailed: false }),
    { kind: 'definitive_error', status: 400, reason: 'validation', message: 'Invalid answer format.' },
  );
  assert.deepEqual(
    classifySubmitResponse({ ok: false, status: 401, body: { error: 'Unauthorized' }, parseFailed: false }),
    { kind: 'definitive_error', status: 401, reason: 'auth', message: 'Unauthorized' },
  );
  assert.deepEqual(
    classifySubmitResponse({ ok: false, status: 403, body: { error: 'Access denied' }, parseFailed: false }),
    { kind: 'definitive_error', status: 403, reason: 'forbidden', message: 'Access denied' },
  );
  assert.deepEqual(
    classifySubmitResponse({ ok: false, status: 403, body: { error: 'This test is temporarily paused.' }, parseFailed: false }),
    { kind: 'definitive_error', status: 403, reason: 'paused', message: 'This test is temporarily paused.' },
  );
  assert.deepEqual(
    classifySubmitResponse({ ok: false, status: 404, body: { error: 'Assessment not found' }, parseFailed: false }),
    { kind: 'definitive_error', status: 404, reason: 'not_found', message: 'Assessment not found' },
  );
});

test('SA-03 fetchJsonWithTimeout bounds fetch and body parsing and flags malformed JSON', async () => {
  const okRes = await fetchJsonWithTimeout(
    async () => ({ ok: true, status: 200, json: async () => ({ status: 'COMPLETED' }) }) as Response,
    '/submit', {}, 500,
  );
  assert.deepEqual(okRes, { ok: true, status: 200, body: { status: 'COMPLETED' }, parseFailed: false });

  const badJson = await fetchJsonWithTimeout(
    async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end'); } }) as unknown as Response,
    '/submit', {}, 500,
  );
  assert.deepEqual(badJson, { ok: true, status: 200, body: null, parseFailed: true });

  await assert.rejects(
    fetchJsonWithTimeout(() => new Promise(() => {}), '/submit', {}, 15),
    /timed out/i,
  );
  await assert.rejects(
    fetchJsonWithTimeout(
      async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }) as Response,
      '/submit', {}, 15,
    ),
    /timed out/i,
  );

  const external = new AbortController();
  const pendingAbort = fetchJsonWithTimeout(
    (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }),
    '/submit', {}, 5000, external.signal,
  );
  external.abort();
  await assert.rejects(pendingAbort, /abort/i);
});

test('SA-03 reconcileSubmissionStatus handles completed, active, terminal, auth, unavailable, and cancel', async () => {
  const controller = new AbortController();
  let calls = 0;
  const transientThenDone = await reconcileSubmissionStatus({
    signal: controller.signal,
    isCancelled: () => false,
    delaysMs: [10, 20],
    wait: async () => {},
    fetchStatus: async () => {
      calls++;
      if (calls === 1) throw new Error('offline');
      if (calls === 2) return { ok: true, status: 200, body: null, parseFailed: true };
      return { ok: true, status: 200, body: { status: 'COMPLETED', scoreOutOf100: 90 }, parseFailed: false };
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(transientThenDone, { kind: 'completed', result: { status: 'COMPLETED', scoreOutOf100: 90 } });

  assert.deepEqual(
    await reconcileSubmissionStatus({
      signal: controller.signal, isCancelled: () => false, delaysMs: [10], wait: async () => {},
      fetchStatus: async () => ({ ok: true, status: 200, body: { status: 'IN_PROGRESS' }, parseFailed: false }),
    }),
    { kind: 'active', status: 'IN_PROGRESS' },
  );

  assert.deepEqual(
    await reconcileSubmissionStatus({
      signal: controller.signal, isCancelled: () => false, delaysMs: [10], wait: async () => {},
      fetchStatus: async () => ({ ok: true, status: 200, body: { status: 'INCOMPLETE', exitType: 'EXIT' }, parseFailed: false }),
    }),
    { kind: 'incomplete', exitType: 'EXIT', message: formatIncompleteMessage('EXIT') },
  );

  assert.deepEqual(
    await reconcileSubmissionStatus({
      signal: controller.signal, isCancelled: () => false, delaysMs: [10], wait: async () => {},
      fetchStatus: async () => ({ ok: true, status: 200, body: { status: 'LOCKED_INCOMPLETE', exitType: 'LOGOUT' }, parseFailed: false }),
    }),
    { kind: 'incomplete', exitType: 'LOGOUT', message: formatIncompleteMessage('LOGOUT') },
  );

  assert.equal(
    (await reconcileSubmissionStatus({
      signal: controller.signal, isCancelled: () => false, delaysMs: [10], wait: async () => {},
      fetchStatus: async () => ({ ok: true, status: 200, body: { status: 'NOT_STARTED' }, parseFailed: false }),
    }))?.kind,
    'not_started',
  );

  for (const status of [401, 403, 404]) {
    let authCalls = 0;
    const outcome = await reconcileSubmissionStatus({
      signal: controller.signal, isCancelled: () => false, delaysMs: [10, 20], wait: async () => {},
      fetchStatus: async () => {
        authCalls++;
        return { ok: false, status, body: { error: `err-${status}` }, parseFailed: false };
      },
    });
    assert.equal(authCalls, 1, `HTTP ${status} must stop polling immediately`);
    assert.deepEqual(outcome, { kind: 'auth_error', status, message: `err-${status}` });
  }

  let unavailableCalls = 0;
  const unavailable = await reconcileSubmissionStatus({
    signal: controller.signal, isCancelled: () => false, delaysMs: [10, 20], wait: async () => {},
    fetchStatus: async () => {
      unavailableCalls++;
      return { ok: false, status: 503, body: null, parseFailed: true };
    },
  });
  assert.equal(unavailableCalls, 3);
  assert.equal(unavailable?.kind, 'unconfirmed');

  const cancelController = new AbortController();
  let cancelCalls = 0;
  const cancelled = await reconcileSubmissionStatus({
    signal: cancelController.signal,
    isCancelled: () => false,
    delaysMs: [1000, 2000],
    fetchStatus: async () => {
      cancelCalls++;
      cancelController.abort();
      throw new DOMException('Aborted', 'AbortError');
    },
  });
  assert.equal(cancelCalls, 1);
  assert.equal(cancelled, null);
});
