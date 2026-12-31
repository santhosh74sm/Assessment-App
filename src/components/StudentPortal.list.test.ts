import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FlameMiniGameCanvas, containDialogFocus, inertOutsideDialog } from './FlameMiniGameCanvas.tsx';
import {
  classifySubmitResponse,
  fetchJsonWithTimeout,
  formatIncompleteMessage,
  reconcileSubmissionStatus,
  type SubmissionPhase,
} from '../utils/studentAnswerSave.ts';

const source = readFileSync(new URL('./StudentPortal.tsx', import.meta.url), 'utf8');
const flameSource = readFileSync(new URL('./FlameMiniGameCanvas.tsx', import.meta.url), 'utf8');
const assessmentStyles = readFileSync(new URL('./StudentDashboard.css', import.meta.url), 'utf8');
function declaration(name: string): string {
  const found = source.match(new RegExp(`  const ${name} = [\\s\\S]*?\\n  };`));
  assert.ok(found, `${name} exists`);
  return found[0];
}
const handlers = transformSync(
  `${declaration('loadStudentTests')}\n${declaration('cancelAssessmentListRequest')}\nreturn { loadStudentTests, cancelAssessmentListRequest };`,
  { loader: 'ts', target: 'es2022' },
).code;

type Reply = { ok: boolean; status?: number; json: () => Promise<unknown> };
function harness() {
  const pending = { current: false };
  const request = { current: 0 };
  const cancel = { current: null as (() => void) | null };
  const states: Array<{ status: string; tests?: unknown[] }> = [];
  const calls: Array<{
    signal: AbortSignal;
    resolve: (reply: Reply) => void;
    reject: (error: Error) => void;
  }> = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  let authenticated = true;
  const fetch = (_url: string, options: { signal: AbortSignal }) => new Promise<Reply>((resolve, reject) => {
    calls.push({ signal: options.signal, resolve, reject });
  });
  const factory = new Function(
    'assessmentListPending', 'assessmentListRequest', 'assessmentListCancel',
    'setAssessmentList', 'authenticatedFetch', 'getClientHeaders', 'setTimeout', 'clearTimeout', 'hasAuthenticatedSession',
    handlers,
  ) as (...args: unknown[]) => {
    loadStudentTests: () => Promise<void>;
    cancelAssessmentListRequest: () => void;
  };
  const actions = factory(
    pending, request, cancel, (state: { status: string; tests?: unknown[] }) => states.push(state),
    fetch, () => ({}),
    (callback: () => void, milliseconds: number) => {
      assert.equal(milliseconds, 15000);
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    (id: number) => timers.delete(id), () => authenticated,
  );
  const expire = () => { assert.equal(timers.size, 1); [...timers.values()][0](); };
  const succeed = (index: number, tests: unknown[] = [{ id: 'assessment' }]) => {
    calls[index].resolve({ ok: true, json: async () => tests });
  };
  return { ...actions, pending, request, cancel, states, calls, timers, expire, succeed,
    setAuthenticated: (value: boolean) => { authenticated = value; } };
}

test('normal list loading succeeds, releases the guard, and clears its timer', async () => {
  const h = harness();
  const loading = h.loadStudentTests();
  assert.equal(h.states.at(-1)?.status, 'loading');
  assert.equal(h.pending.current, true);
  h.succeed(0);
  await loading;
  assert.deepEqual(h.states.at(-1), { status: 'success', tests: [{ id: 'assessment' }] });
  assert.equal(h.pending.current, false);
  assert.equal(h.timers.size, 0);
});

test('definitive session invalidation does not show a retryable assessment error before unmount', async () => {
  const h = harness();
  const load = h.loadStudentTests();
  h.setAuthenticated(false);
  h.calls[0].resolve({ ok: false, status: 401, json: async () => ({}) });
  await load;
  assert.deepEqual(h.states, [{ status: 'loading' }]);
  assert.equal(h.pending.current, false);
});

test('a fetch that never settles times out and permits a successful retry', async () => {
  const h = harness();
  const stalled = h.loadStudentTests();
  h.expire();
  await stalled;
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.states.at(-1)?.status, 'error');
  assert.equal(h.pending.current, false);
  assert.equal(h.timers.size, 0);
  const retry = h.loadStudentTests();
  assert.equal(h.calls.length, 2);
  h.succeed(1, [{ id: 'retried' }]);
  await retry;
  assert.deepEqual(h.states.at(-1), { status: 'success', tests: [{ id: 'retried' }] });
});

test('authentication waiting indefinitely is bounded by the same deadline', async () => {
  const h = harness();
  const waiting = h.loadStudentTests(); // The authenticated fetch has not yielded a response.
  h.expire();
  await waiting;
  assert.equal(h.states.at(-1)?.status, 'error');
  assert.equal(h.pending.current, false);
});

test('a response body that never settles is bounded by the same deadline', async () => {
  const h = harness();
  const loading = h.loadStudentTests();
  h.calls[0].resolve({ ok: true, json: () => new Promise(() => {}) });
  await Promise.resolve();
  h.expire();
  await loading;
  assert.equal(h.states.at(-1)?.status, 'error');
  assert.equal(h.pending.current, false);
  assert.equal(h.timers.size, 0);
});

test('late responses after timeout cannot overwrite a newer result', async () => {
  const h = harness();
  const old = h.loadStudentTests();
  h.expire();
  await old;
  const fresh = h.loadStudentTests();
  h.succeed(1, [{ id: 'new' }]);
  await fresh;
  h.succeed(0, [{ id: 'old' }]);
  await Promise.resolve();
  assert.deepEqual(h.states.at(-1), { status: 'success', tests: [{ id: 'new' }] });
  assert.equal(h.pending.current, false);
});

test('network failure clears loading; repeated calls while pending do not overlap', async () => {
  const h = harness();
  const loading = h.loadStudentTests();
  await h.loadStudentTests();
  assert.equal(h.calls.length, 1);
  h.calls[0].reject(new Error('Offline'));
  await loading;
  assert.equal(h.states.at(-1)?.status, 'error');
  assert.equal(h.pending.current, false);
  assert.equal(h.timers.size, 0);
});

test('component cleanup aborts and invalidates the request without stale UI changes', async () => {
  const h = harness();
  const old = h.loadStudentTests();
  h.cancelAssessmentListRequest();
  const fresh = h.loadStudentTests(); // StrictMode effect replay can start immediately.
  await old;
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.pending.current, true);
  assert.equal(h.states.at(-1)?.status, 'loading');
  h.succeed(1);
  await fresh;
  assert.equal(h.states.at(-1)?.status, 'success');
  assert.equal(h.timers.size, 0);
});

function expressionDeclaration(name: string): string {
  const found = source.match(new RegExp(`  const ${name} = [\\s\\S]*?;`));
  assert.ok(found, `${name} exists`);
  return found[0];
}

const submissionHandlers = transformSync(
  [
    expressionDeclaration('getSubmissionPhase'),
    declaration('updateSubmissionPhase'),
    declaration('setSubmissionNeedsCheckState'),
    expressionDeclaration('isAssessmentDeadlineReached'),
    declaration('stopAssessmentTimers'),
    declaration('cancelSubmissionRecovery'),
    expressionDeclaration('fetchBoundedStatus'),
    declaration('applyCompletedSubmission'),
    declaration('applyTerminalIncomplete'),
    declaration('runSubmissionStatusCheck'),
    declaration('handleRetrySubmissionStatus'),
    declaration('performLogout'),
    declaration('handleAutoAdvanceOnTimerExpire'),
    declaration('submitFullTest'),
  ].join('\n') +
  '\nreturn { applyCompletedSubmission, handleRetrySubmissionStatus, performLogout, handleAutoAdvanceOnTimerExpire, submitFullTest, cancelSubmissionRecovery };',
  { loader: 'ts', target: 'es2022' },
).code;
const pendingSaveWaitCode = transformSync(
  `${declaration('waitForPendingAnswerSaves')}\nreturn waitForPendingAnswerSaves;`,
  { loader: 'ts', target: 'es2022' },
).code;
const createPendingSaveWait = new Function(
  'pendingAnswerSavesRef', 'pendingAnswerRef', 'answerSaveFailureMessage', pendingSaveWaitCode,
) as (...args: unknown[]) => () => Promise<void>;

function submissionHarness(options: {
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  waitForPendingAnswerSaves?: () => Promise<void>;
  useActualPendingSaveWait?: boolean;
  onLogout?: () => void | Promise<void>;
  initialPhase?: SubmissionPhase;
  deadlineReached?: boolean;
  showEdit?: boolean;
  requestEditLeave?: (proceed: () => void) => boolean;
}) {
  const attempt = {
    assignmentId: 'assign-1',
    id: 'assign-1',
    totalQuestions: 1,
    questions: [{ questionId: 'q1', studentAnswer: null as string | null, writtenExplanation: '', timeTakenSeconds: 0 }],
  };
  const activeTestRef = { current: attempt as typeof attempt | null };
  const activeTest = attempt;
  const isSubmittingRef = { current: options.initialPhase === 'submitting' };
  const submissionPhaseRef = { current: (options.initialPhase ?? 'idle') as SubmissionPhase };
  const submissionNeedsCheckRef = { current: false };
  const submissionGenRef = { current: 0 };
  const submissionAbortRef = { current: null as AbortController | null };
  const deadlineReachedRef = { current: Boolean(options.deadlineReached) };
  const deadlineMonotonicAtRef = { current: null as number | null };
  const logoutInProgressRef = { current: false };
  const unmountedRef = { current: false };
  const timerIntervalRef = { current: 123 as number | null };
  const pendingExpiryRef = { current: null as typeof attempt | null };
  const pendingAnswerRef = { current: { questionId: 'q1', answer: 'A', writtenExplanation: 'Keep me' } as { questionId: string; answer: string; writtenExplanation: string } | null };
  const pendingAnswerSavesRef = { current: new Set<Promise<unknown>>() };
  const currentSelectedAnswerRef = { current: 'A' };
  const handleAutoAdvanceOnTimerExpireRef = { current: () => {} };
  const phases: SubmissionPhase[] = [];
  const errors: Array<string | null> = [];
  const notices: Array<string | null> = [];
  const results: Array<Record<string, unknown>> = [];
  let confettiCalls = 0;
  let loadCalls = 0;
  let logoutCalls = 0;
  let advanceCalls = 0;
  let clearedTimer = false;
  let answerSaveFailed = false;
  const factory = new Function(
    'submissionPhaseRef', 'setSubmissionPhase', 'isSubmittingRef', 'setIsSubmitting',
    'submissionNeedsCheckRef', 'setSubmissionNeedsCheck', 'deadlineReachedRef', 'deadlineMonotonicAtRef',
    'performance', 'timerIntervalRef', 'clearInterval', 'submissionGenRef', 'submissionAbortRef',
    'pendingExpiryRef', 'fetchJsonWithTimeout', 'authenticatedFetch', 'getClientHeaders',
    'unmountedRef', 'logoutInProgressRef', 'activeTestRef', 'pendingAnswerRef', 'setAnswerSaveFailed',
    'setSubmissionNotice', 'setErrorMsg', 'setTestResult', 'setActiveTest', 'window', 'confetti',
    'loadStudentTests', 'reconcileSubmissionStatus', 'waitForPendingAnswerSaves', 'answerSaveFailureMessage',
    'onLogout', 'recordAndAdvance', 'currentSelectedAnswerRef', 'activeTest', 'classifySubmitResponse',
    'handleAutoAdvanceOnTimerExpireRef', 'console', 'showEdit', 'requestEditLeave',
    submissionHandlers,
  ) as (...args: unknown[]) => {
    applyCompletedSubmission: (testId: string, result: Record<string, unknown>, celebrate: boolean) => void;
    handleRetrySubmissionStatus: () => Promise<void>;
    performLogout: () => Promise<void>;
    handleAutoAdvanceOnTimerExpire: () => void;
    submitFullTest: (finalAnswers: Record<string, { answer: string; writtenExplanation?: string; timeTaken: number }>) => Promise<void>;
    cancelSubmissionRecovery: (resetPhase?: boolean) => void;
  };
  const api = factory(
    submissionPhaseRef, (phase: SubmissionPhase) => phases.push(phase),
    isSubmittingRef, () => {},
    submissionNeedsCheckRef, () => {},
    deadlineReachedRef, deadlineMonotonicAtRef,
    { now: () => 0 }, timerIntervalRef, () => { clearedTimer = true; },
    submissionGenRef, submissionAbortRef, pendingExpiryRef,
    fetchJsonWithTimeout, options.fetchImpl, () => ({}),
    unmountedRef, logoutInProgressRef, activeTestRef, pendingAnswerRef, (failed: boolean) => { answerSaveFailed = failed; },
    (notice: string | null) => notices.push(notice), (err: string | null) => errors.push(err),
    (res: Record<string, unknown>) => results.push(res),
    (next: typeof attempt | null) => { activeTestRef.current = next; },
    { matchMedia: () => ({ matches: false }) }, () => { confettiCalls++; },
    () => { loadCalls++; }, reconcileSubmissionStatus,
    options.waitForPendingAnswerSaves ?? (options.useActualPendingSaveWait
      ? createPendingSaveWait(pendingAnswerSavesRef, pendingAnswerRef, 'Answer save failed')
      : async () => {}), 'Answer save failed',
    async () => { logoutCalls++; await options.onLogout?.(); },
    () => { advanceCalls++; }, currentSelectedAnswerRef, activeTest, classifySubmitResponse,
    handleAutoAdvanceOnTimerExpireRef, { error() {} }, options.showEdit ?? false, options.requestEditLeave ?? (() => false),
  );
  handleAutoAdvanceOnTimerExpireRef.current = api.handleAutoAdvanceOnTimerExpire;
  const finalAnswers = { q1: { answer: 'A', writtenExplanation: 'Keep me', timeTaken: 5 } };
  return {
    ...api, attempt, finalAnswers, activeTestRef, isSubmittingRef, submissionPhaseRef, submissionNeedsCheckRef,
    pendingExpiryRef, pendingAnswerRef, pendingAnswerSavesRef, unmountedRef, logoutInProgressRef, phases, errors, notices, results,
    get confettiCalls() { return confettiCalls; },
    get loadCalls() { return loadCalls; },
    get logoutCalls() { return logoutCalls; },
    get advanceCalls() { return advanceCalls; },
    get clearedTimer() { return clearedTimer; },
    get answerSaveFailed() { return answerSaveFailed; },
  };
}

test('SA-03 normal submission confirms completion once and stops timers', async () => {
  const sent: Array<{ url: string; body: string }> = [];
  const h = submissionHarness({
    fetchImpl: async (url, init) => {
      sent.push({ url, body: String(init?.body || '') });
      return new Response(JSON.stringify({ status: 'COMPLETED', scoreOutOf100: 100 }), { status: 200 });
    },
  });
  await Promise.all([h.submitFullTest(h.finalAnswers), h.submitFullTest(h.finalAnswers)]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, '/api/student/tests/assign-1/submit');
  assert.deepEqual(JSON.parse(sent[0].body), {
    answers: [{ questionId: 'q1', answer: 'A', writtenExplanation: 'Keep me' }],
  });
  assert.deepEqual(h.results, [{ status: 'COMPLETED', scoreOutOf100: 100 }]);
  assert.equal(h.activeTestRef.current, null);
  assert.equal(h.clearedTimer, true);
  assert.equal(h.confettiCalls, 1);
  assert.equal(h.loadCalls, 1);
});

test('SA-03 lost response, parse failure, and already-completed 400 reconcile via status without re-submitting', async () => {
  for (const scenario of ['lost', 'bad_json', 'already_completed'] as const) {
    const calls: string[] = [];
    const h = submissionHarness({
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.endsWith('/submit')) {
          if (scenario === 'lost') throw new Error('Network dropped');
          if (scenario === 'bad_json') return { ok: true, status: 200, json: async () => { throw new SyntaxError('truncated'); } } as unknown as Response;
          return new Response(JSON.stringify({ error: 'Assessment has already been completed.' }), { status: 400 });
        }
        return new Response(JSON.stringify({ status: 'COMPLETED', scoreOutOf100: 75 }), { status: 200 });
      },
    });
    h.pendingExpiryRef.current = h.attempt;
    await h.submitFullTest(h.finalAnswers);
    assert.deepEqual(calls, ['/api/student/tests/assign-1/submit', '/api/student/tests/assign-1/status'], scenario);
    assert.deepEqual(h.results, [{ status: 'COMPLETED', scoreOutOf100: 75 }], scenario);
    assert.equal(h.pendingExpiryRef.current, null);
    assert.equal(h.advanceCalls, 0);
    assert.equal(h.confettiCalls, 1);
    assert.equal(h.loadCalls, 1);
  }
});

test('SA-03 losing submit conflict reconciles automatic completion without a second submit', async () => {
  let resolveSubmit!: (response: Response) => void;
  let submitStarted!: () => void;
  const started = new Promise<void>((resolve) => { submitStarted = resolve; });
  const calls: string[] = [];
  const h = submissionHarness({
    fetchImpl: (url) => {
      calls.push(url);
      if (url.endsWith('/submit')) {
        submitStarted();
        return new Promise<Response>((resolve) => { resolveSubmit = resolve; });
      }
      return Promise.resolve(new Response(JSON.stringify({
        status: 'COMPLETED', scoreOutOf100: 0, autoSubmittedAt: '2026-12-01T00:00:00.000Z',
      }), { status: 200 }));
    },
  });
  const pending = h.submitFullTest(h.finalAnswers);
  await started;
  resolveSubmit(new Response(JSON.stringify({ error: 'The assessment changed in another session.' }), { status: 409 }));
  await pending;
  assert.deepEqual(calls, ['/api/student/tests/assign-1/submit', '/api/student/tests/assign-1/status']);
  assert.deepEqual(h.results, [{ status: 'COMPLETED', scoreOutOf100: 0,
    autoSubmittedAt: '2026-12-01T00:00:00.000Z' }]);
  assert.equal(h.activeTestRef.current, null);
  assert.equal(h.clearedTimer, true);
  assert.equal(h.loadCalls, 1);
});

test('SA-03 active status preserves draft and checks status before retrying submit', async () => {
  const calls: string[] = [];
  let statusReply = { status: 'IN_PROGRESS' };
  const h = submissionHarness({
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith('/submit') && calls.length === 1) {
        return new Response(JSON.stringify({ error: 'Upstream failure' }), { status: 500 });
      }
      if (url.endsWith('/status')) {
        return new Response(JSON.stringify(statusReply), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'COMPLETED', scoreOutOf100: 80 }), { status: 200 });
    },
  });
  h.pendingExpiryRef.current = h.attempt;
  await h.submitFullTest(h.finalAnswers);
  assert.deepEqual(calls, ['/api/student/tests/assign-1/submit', '/api/student/tests/assign-1/status']);
  assert.equal(h.submissionPhaseRef.current, 'idle');
  assert.equal(h.submissionNeedsCheckRef.current, true);
  assert.equal(h.pendingAnswerRef.current?.writtenExplanation, 'Keep me');
  assert.equal(h.advanceCalls, 0, 'must not auto-replay uncertain submit on timer expiry');
  h.handleAutoAdvanceOnTimerExpire();
  assert.equal(h.advanceCalls, 0);
  // Manual retry checks status first; if completed meanwhile, no second POST /submit is sent.
  statusReply = { status: 'COMPLETED' };
  await h.submitFullTest(h.finalAnswers);
  assert.deepEqual(calls, [
    '/api/student/tests/assign-1/submit',
    '/api/student/tests/assign-1/status',
    '/api/student/tests/assign-1/status',
  ]);
  assert.equal(h.results.length, 1);
});

test('SA-03 unavailable status transitions to unconfirmed and supports manual status recovery', async () => {
  let statusOnline = false;
  let submitCalls = 0;
  const h = submissionHarness({
    fetchImpl: async (url) => {
      if (url.endsWith('/submit')) {
        submitCalls++;
        throw new Error('offline');
      }
      if (!statusOnline) return new Response('down', { status: 503 });
      return new Response(JSON.stringify({ status: 'COMPLETED', scoreOutOf100: 60 }), { status: 200 });
    },
  });
  await h.submitFullTest(h.finalAnswers);
  assert.equal(submitCalls, 1);
  assert.equal(h.submissionPhaseRef.current, 'unconfirmed');
  assert.ok(h.notices.includes('Checking your submission status...'));
  assert.equal(h.results.length, 0);
  assert.equal(h.pendingAnswerRef.current?.writtenExplanation, 'Keep me');
  statusOnline = true;
  await h.handleRetrySubmissionStatus();
  assert.equal(submitCalls, 1);
  assert.deepEqual(h.results, [{ status: 'COMPLETED', scoreOutOf100: 60 }]);
});

test('SA-03 definitive validation and auth errors do not poll status', async () => {
  for (const status of [400, 401, 403]) {
    const calls: string[] = [];
    const h = submissionHarness({
      fetchImpl: async (url) => {
        calls.push(url);
        return new Response(JSON.stringify({ error: `Err ${status}` }), { status });
      },
    });
    await h.submitFullTest(h.finalAnswers);
    assert.deepEqual(calls, ['/api/student/tests/assign-1/submit']);
    assert.equal(h.errors.at(-1), `Err ${status}`);
    assert.equal(h.submissionNeedsCheckRef.current, false);
    assert.equal(h.results.length, 0);
  }
});

test('SA-03 concurrent automatic completion prevents stale submit response from overwriting result', async () => {
  let resolveSubmit!: (res: Response) => void;
  const h = submissionHarness({
    fetchImpl: () => new Promise<Response>((resolve) => { resolveSubmit = resolve; }),
  });
  const pending = h.submitFullTest(h.finalAnswers);
  await Promise.resolve();
  h.applyCompletedSubmission('assign-1', { status: 'COMPLETED', scoreOutOf100: 95, autoSubmittedAt: '2026-12-01T00:00:00.000Z' }, false);
  resolveSubmit(new Response(JSON.stringify({ status: 'COMPLETED', scoreOutOf100: 10 }), { status: 200 }));
  await pending;
  assert.deepEqual(h.results, [{ status: 'COMPLETED', scoreOutOf100: 95, autoSubmittedAt: '2026-12-01T00:00:00.000Z' }]);
  assert.equal(h.confettiCalls, 0);
});

test('SA-03 unmount cancels submission recovery without stale state updates', async () => {
  let resolveStatus!: (res: Response) => void;
  let markStatusRequested!: () => void;
  const statusRequested = new Promise<void>((resolve) => { markStatusRequested = resolve; });
  const h = submissionHarness({
    fetchImpl: (url) => {
      if (url.endsWith('/submit')) return Promise.reject(new Error('lost'));
      markStatusRequested();
      return new Promise<Response>((resolve) => { resolveStatus = resolve; });
    },
  });
  const pending = h.submitFullTest(h.finalAnswers);
  await statusRequested;
  h.unmountedRef.current = true;
  h.cancelSubmissionRecovery(false);
  resolveStatus(new Response(JSON.stringify({ status: 'COMPLETED', scoreOutOf100: 100 }), { status: 200 }));
  await pending;
  assert.equal(h.results.length, 0);
  assert.equal(h.loadCalls, 0);
});

test('SA-05 StudentPortal delegates logout once without direct student logout or pre-logout exit calls', async () => {
  assert.doesNotMatch(source, /\/api\/student\/logout/);
  const logoutFn = declaration('performLogout');
  assert.doesNotMatch(logoutFn, /\/exit/);
  let releaseLogout!: () => void;
  const h = submissionHarness({
    fetchImpl: async () => { throw new Error('StudentPortal must not call logout API directly'); },
    onLogout: () => new Promise<void>((resolve) => { releaseLogout = resolve; }),
  });
  const first = h.performLogout();
  await h.performLogout();
  assert.equal(h.logoutCalls, 1);
  assert.equal(h.clearedTimer, true);
  releaseLogout();
  await first;
});

test('dirty edit navigation gates logout before the existing logout flow', async () => {
  let proceed: (() => void) | null = null;
  let first = true;
  const h = submissionHarness({ fetchImpl: async () => { throw new Error('No request expected'); }, showEdit: true,
    requestEditLeave: (next) => { if (!first) return false; first = false; proceed = next; return true; } });
  await h.performLogout();
  assert.equal(h.logoutCalls, 0);
  assert.ok(proceed);
  (proceed as () => void)();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.logoutCalls, 1);
});

test('SA-05 logout respects pending save failure and blocks racing against submitting or checking', async () => {
  const failedSave = submissionHarness({
    fetchImpl: async () => new Response('{}'),
    waitForPendingAnswerSaves: async () => { throw new Error('unsaved'); },
  });
  await failedSave.performLogout();
  assert.equal(failedSave.logoutCalls, 0);
  assert.equal(failedSave.errors.at(-1), 'Answer save failed');

  for (const phase of ['submitting', 'checking'] as const) {
    const busy = submissionHarness({ fetchImpl: async () => new Response('{}'), initialPhase: phase });
    await busy.performLogout();
    assert.equal(busy.logoutCalls, 0, phase);
    assert.ok(busy.errors.at(-1), phase);
  }

  // When status is unconfirmed, student is not trapped: recovery is cancelled before single logout delegation.
  const unconfirmed = submissionHarness({ fetchImpl: async () => new Response('{}'), initialPhase: 'unconfirmed' });
  await unconfirmed.performLogout();
  assert.equal(unconfirmed.logoutCalls, 1);
  assert.equal(unconfirmed.clearedTimer, true);

  const profileSource = readFileSync(new URL('./ProfileMenu.tsx', import.meta.url), 'utf8');
  assert.match(profileSource, /if \(logoutTriggeredRef\.current\) return;/);
});

test('SA-05 logout waits for a pending answer save before delegating once', async () => {
  let finishSave!: () => void;
  const save = new Promise<void>((resolve) => { finishSave = resolve; });
  const calls: string[] = [];
  const h = submissionHarness({
    fetchImpl: async (url) => { calls.push(url); throw new Error('Portal must not send logout or exit'); },
    useActualPendingSaveWait: true,
  });
  h.pendingAnswerSavesRef.current.add(save);
  const first = h.performLogout();
  await h.performLogout();
  assert.equal(h.logoutCalls, 0);
  assert.deepEqual(calls, []);
  assert.equal(h.logoutInProgressRef.current, true);
  assert.equal(h.attempt.questions[0].studentAnswer, null);

  h.attempt.questions[0].studentAnswer = 'A';
  h.pendingAnswerRef.current = null;
  finishSave();
  await first;
  assert.equal(h.logoutCalls, 1);
  assert.deepEqual(calls, []);
  assert.equal(h.attempt.questions[0].studentAnswer, 'A');
  assert.equal(h.clearedTimer, true);
  assert.equal(h.logoutInProgressRef.current, false);
});

test('SA-07 renders named image zoom buttons without nested buttons and labels text answers', () => {
  const images = [
    { id: 'a', url: '/a', s3Key: '', order: 0, role: 'question' as const, label: 'Picture A' },
    { id: 'b', url: '/b', s3Key: '', order: 1, role: 'question' as const, label: 'Picture B' },
    { id: 'option', url: '/option', s3Key: '', order: 2, role: 'option' as const, optionIndex: 0 },
  ];
  const markup = renderToStaticMarkup(createElement(FlameMiniGameCanvas, {
    content: 'Choose', options: ['A'], images, selectedAnswer: null,
    onAnswerSubmit: () => {}, disabled: false,
  }));
  assert.match(markup, /<button[^>]*type="button"[^>]*aria-label="Enlarge Picture A"/);
  assert.match(markup, /<button[^>]*type="button"[^>]*aria-label="Enlarge option A image"/);
  let buttonDepth = 0;
  for (const [tag] of markup.matchAll(/<\/?button\b[^>]*>/g)) {
    buttonDepth += tag.startsWith('</') ? -1 : 1;
    assert.ok(buttonDepth <= 1, 'image zoom must not nest a button inside an answer button');
  }
  assert.equal(buttonDepth, 0);
  const textMarkup = renderToStaticMarkup(createElement(FlameMiniGameCanvas, {
    content: 'Explain', selectedAnswer: '', onAnswerSubmit: () => {}, disabled: false,
  }));
  assert.match(textMarkup, /<label[^>]*for="student-text-answer"[^>]*>Your Answer<\/label>/);
  assert.match(textMarkup, /<input[^>]*id="student-text-answer"/);
  assert.match(source, /<label htmlFor="student-explanation"/);
  assert.match(source, /<textarea[\s\S]*?id="student-explanation"/);
});

test('SA-07 ranking controls retain the answer format and support keyboard buttons with 44px targets', () => {
  const markup = renderToStaticMarkup(createElement(FlameMiniGameCanvas, {
    content: 'Order these', options: ['First', 'Second'], isRanking: true,
    selectedAnswer: null, onAnswerSubmit: () => {}, disabled: false,
  }));
  assert.match(markup, /aria-label="Move First down from rank 1"/);
  assert.match(markup, /min-w-11 min-h-11/);
  assert.match(markup, /focus-visible:ring-2/);
  assert.match(markup, /disabled=""[^>]*aria-label="Move First up from rank 1"|aria-label="Move First up from rank 1"[^>]*disabled=""/);
  const moveSource = flameSource.match(/  const moveRankingItem = \(fromIndex: number, toIndex: number\) => \{[\s\S]*?\n  \};/)?.[0];
  assert.ok(moveSource);
  const moveCode = transformSync(`${moveSource}\nreturn moveRankingItem;`, { loader: 'ts', target: 'es2022' }).code;
  const items = [{ id: 'stmt-0', text: 'First' }, { id: 'stmt-1', text: 'Second' }];
  let reordered: typeof items = [];
  let answer: unknown;
  const move = new Function('rankingItems', 'disabled', 'setRankingItems', 'onAnswerSubmit', moveCode)(
    items, false, (value: typeof items) => { reordered = value; }, (value: unknown) => { answer = value; },
  ) as (from: number, to: number) => void;
  move(1, 0);
  assert.deepEqual(reordered.map((item) => item.text), ['Second', 'First']);
  assert.deepEqual(answer, [
    { id: 'stmt-1', text: 'Second', rank: 1 },
    { id: 'stmt-0', text: 'First', rank: 2 },
  ]);
  const disabledMove = new Function('rankingItems', 'disabled', 'setRankingItems', 'onAnswerSubmit', moveCode)(
    items, true, () => assert.fail('disabled ranking must not change'), () => assert.fail('disabled ranking must not submit'),
  ) as (from: number, to: number) => void;
  disabledMove(1, 0);
  assert.doesNotMatch(flameSource, /\bgridCells\b/);
});

test('SA-07 modal helpers contain Tab focus and restore background interaction', () => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  class FakeElement {
    inert = false;
    parentElement: FakeElement | null = null;
    children: FakeElement[] = [];
    focus() { (globalThis.document as any).activeElement = this; }
  }
  const root = new FakeElement();
  const dialog = new FakeElement();
  const background = new FakeElement();
  root.children = [background, dialog];
  dialog.parentElement = background.parentElement = root;
  const first = new FakeElement();
  const last = new FakeElement();
  (dialog as any).querySelectorAll = () => [first, last];
  (dialog as any).contains = (element: unknown) => element === first || element === last;
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: FakeElement });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: first } });
  try {
    let prevented = 0;
    const tab = (shiftKey: boolean) => ({ key: 'Tab', shiftKey, preventDefault() { prevented++; } }) as KeyboardEvent;
    containDialogFocus(dialog as unknown as HTMLElement, tab(true));
    assert.equal((globalThis.document as any).activeElement, last);
    containDialogFocus(dialog as unknown as HTMLElement, tab(false));
    assert.equal((globalThis.document as any).activeElement, first);
    (globalThis.document as any).activeElement = background;
    containDialogFocus(dialog as unknown as HTMLElement, tab(false));
    assert.equal((globalThis.document as any).activeElement, first);
    assert.equal(prevented, 3);
    const restore = inertOutsideDialog(dialog as unknown as HTMLElement);
    assert.equal(background.inert, true);
    restore();
    assert.equal(background.inert, false);
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete (globalThis as any).document;
    if (originalElement) Object.defineProperty(globalThis, 'HTMLElement', originalElement);
    else delete (globalThis as any).HTMLElement;
  }
  assert.match(flameSource, /zoomCloseRef\.current\?\.focus\(\)/);
  assert.match(flameSource, /zoomTriggerRef\.current\?\.isConnected/);
  assert.match(flameSource, /e\.key === 'Escape'/);
  assert.match(source, /exitCancelRef\.current\?\.focus\(\)/);
  assert.match(source, /exitTriggerRef\.current\?\.isConnected/);
  assert.match(source, /aria-describedby="exit-test-description"/);
  assert.match(source, /if \(!exitPendingRef\.current && !exitCancelRef\.current\?\.disabled\) setShowExitConfirmModal\(false\)/);
});

test('SA-08 decorative canvas caches its grid and runs one visible animation loop', () => {
  const effectSource = flameSource.match(/  \/\/ Cache the decorative grid;[\s\S]*?  }, \[isDark\]\);/)?.[0];
  assert.ok(effectSource);
  const effectCode = transformSync(effectSource, { loader: 'ts', target: 'es2022' }).code;
  const createAnimation = (initialReduced: boolean) => {
    let strokes = 0;
    let arcs = 0;
    let gridCopies = 0;
    let cancelled = 0;
    let disconnected = false;
    let observerCallback: (() => void) | undefined;
    let frameId = 0;
    let cleanup!: () => void;
    const frames = new Map<number, () => void>();
    const documentListeners = new Map<string, () => void>();
    const windowListeners = new Map<string, () => void>();
    let motionListener: ((event: { matches: boolean }) => void) | undefined;
    const gridContext = { clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { strokes++; } };
    const mainContext = { clearRect() {}, drawImage() { gridCopies++; }, beginPath() {},
      arc() { arcs++; }, fill() {} };
    const gridCanvas = { width: 300, height: 150, getContext: () => gridContext };
    const bounds = { width: 200, height: 100 };
    const canvas = { width: 800, height: 320, clientWidth: 200, clientHeight: 100,
      getBoundingClientRect: () => bounds, getContext: () => mainContext };
    const documentMock = { hidden: false, documentElement: { classList: { contains: () => false } },
      createElement: () => gridCanvas,
      addEventListener: (name: string, listener: () => void) => documentListeners.set(name, listener),
      removeEventListener: (name: string) => documentListeners.delete(name) };
    const media = { matches: initialReduced,
      addEventListener: (_name: string, listener: (event: { matches: boolean }) => void) => { motionListener = listener; },
      removeEventListener: () => { motionListener = undefined; } };
    const windowMock = { devicePixelRatio: 2, matchMedia: () => media,
      addEventListener: (name: string, listener: () => void) => windowListeners.set(name, listener),
      removeEventListener: (name: string) => windowListeners.delete(name) };
    class MockResizeObserver {
      constructor(callback: () => void) { observerCallback = callback; }
      observe() {}
      disconnect() { disconnected = true; }
    }
    new Function('useEffect', 'canvasRef', 'document', 'window', 'requestAnimationFrame',
      'cancelAnimationFrame', 'ResizeObserver', 'isDark', effectCode)(
      (effect: () => () => void) => { cleanup = effect(); }, { current: canvas }, documentMock, windowMock,
      (callback: () => void) => { frames.set(++frameId, callback); return frameId; },
      (id: number) => { frames.delete(id); cancelled++; }, MockResizeObserver, true,
    );
    return { canvas, bounds, frames, documentMock, documentListeners, windowListeners, media,
      get strokes() { return strokes; }, get arcs() { return arcs; }, get gridCopies() { return gridCopies; },
      get cancelled() { return cancelled; }, get disconnected() { return disconnected; },
      tick() {
        const entry = frames.entries().next().value;
        assert.ok(entry, 'an animation frame must be scheduled');
        const [id, callback] = entry;
        frames.delete(id);
        callback();
      },
      visibility() { documentListeners.get('visibilitychange')?.(); },
      motion(matches: boolean) { motionListener?.({ matches }); },
      resize() { observerCallback?.(); }, cleanup: () => cleanup(),
    };
  };

  const normal = createAnimation(false);
  assert.equal(normal.canvas.width, 400);
  assert.equal(normal.canvas.height, 200);
  assert.equal(normal.strokes, 8);
  assert.equal(normal.arcs, 24);
  assert.equal(normal.frames.size, 1);
  normal.tick();
  assert.equal(normal.strokes, 8, 'static grid strokes must not repeat each frame');
  assert.equal(normal.arcs, 48);
  assert.equal(normal.gridCopies, 2);
  assert.equal(normal.frames.size, 1);
  const cancelledCallback = normal.frames.values().next().value as () => void;
  normal.documentMock.hidden = true;
  normal.visibility();
  assert.equal(normal.frames.size, 0);
  normal.documentMock.hidden = false;
  normal.visibility();
  normal.visibility();
  assert.equal(normal.frames.size, 1, 'repeated visibility events must not duplicate frames');
  const resumedArcs = normal.arcs;
  cancelledCallback();
  assert.equal(normal.arcs, resumedArcs, 'a stale cancelled callback must not draw');
  assert.equal(normal.frames.size, 1, 'a stale cancelled callback must not create another loop');
  normal.motion(true);
  assert.equal(normal.frames.size, 0);
  const staticArcs = normal.arcs;
  normal.visibility();
  assert.equal(normal.arcs, staticArcs);
  normal.bounds.width = 250;
  normal.resize();
  assert.equal(normal.canvas.width, 500);
  assert.ok(normal.strokes > 8);
  normal.motion(false);
  assert.equal(normal.frames.size, 1);
  normal.cleanup();
  assert.equal(normal.frames.size, 0);
  assert.equal(normal.documentListeners.size, 0);
  assert.equal(normal.windowListeners.size, 0);
  assert.equal(normal.disconnected, true);
  const reduced = createAnimation(true);
  assert.equal(reduced.frames.size, 0);
  assert.equal(reduced.arcs, 0);
  assert.equal(reduced.gridCopies, 1);
  reduced.cleanup();
});

test('SA-06 keeps active answer states and hides point values in the redesigned question card', () => {
  const single = renderToStaticMarkup(createElement(FlameMiniGameCanvas, {
    content: 'Read this question', points: 10, options: ['A long first answer', 'Second answer'],
    selectedAnswer: 'A long first answer', onAnswerSubmit: () => {}, disabled: false,
  }));
  assert.match(single, /student-assessment-question/);
  assert.match(single, /Read this question/);
  assert.match(single, /role="radiogroup"/);
  assert.match(single, /aria-checked="true"[^>]*class="[^"]*student-assessment-option[^"]*selected-answer-option/);
  assert.doesNotMatch(single, /10 Points|10 points/);
  const multiple = renderToStaticMarkup(createElement(FlameMiniGameCanvas, {
    content: 'Select both', options: ['First', 'Second'], answerType: 'multiple',
    selectedAnswer: ['First', 'Second'], onAnswerSubmit: () => {}, disabled: true,
  }));
  assert.match(multiple, /role="group" aria-label="Answer choices - multiple selection"/);
  assert.equal((multiple.match(/aria-checked="true"/g) || []).length, 2);
  assert.equal((multiple.match(/disabled=""/g) || []).length, 2);
  assert.match(source, /<PuzzleMark \/>/);
  assert.match(source, /aria-label="Current question position"/);
  assert.match(source, /aria-valuetext=\{`Question /);
});

test('UI-01 keeps option text on its selection surface while preserving image backgrounds', () => {
  assert.doesNotMatch(assessmentStyles, /\.student-assessment-option\s*>\s*div:first-child/);
  assert.match(assessmentStyles, /\.student-assessment-option\.selected-answer-option\s*\{[^}]*background:\s*var\(--sd-accent\)/);
  assert.match(assessmentStyles, /\.student-assessment-option\.selected-answer-option \.student-assessment-option-label\s*\{[^}]*color:\s*var\(--sd-button-ink\)/);
  assert.match(assessmentStyles, /\.student-assessment-option:not\(\.selected-answer-option\) \.student-assessment-option-label\s*\{[^}]*color:\s*var\(--sd-ink\)/);
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-option\.selected-answer-option :is\(span, div\)\[aria-hidden="true"\]\s*\{[^}]*background:\s*var\(--sd-surface\)/);
  assert.match(flameSource, /\{optImg && \(\s*<div className="w-full h-32 rounded-lg bg-slate-100 dark:bg-slate-900\/60/);
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-rank-item\s*\{[^}]*background:\s*var\(--sd-surface\)/);
});

test('UI-02 and UI-03 keep exit sizing separate from zoom and use a contrasting destructive color', () => {
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-zoom-panel\s*\{ max-width: min\(100%, 56rem\)/);
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-exit-dialog > div\s*\{ width: min\(100%, 27rem\); max-width: 27rem; box-sizing: border-box/);
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-exit-dialog\s*\{ overflow-y: auto/);
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-exit-actions\s*\{ flex-direction: column/);
  const buttonColor = assessmentStyles.match(/\.student-assessment \.student-assessment-exit-confirm\s*\{ background: #(\w{6}); color: #fff/);
  assert.ok(buttonColor);
  const channels = buttonColor[1].match(/\w\w/g)!.map((channel) => parseInt(channel, 16) / 255);
  const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  assert.ok(1.05 / (luminance + 0.05) >= 4.5, 'enabled destructive text must meet AA contrast');
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-exit-confirm:hover:not\(:disabled\)/);
  assert.match(assessmentStyles, /\.student-assessment \.student-assessment-exit-confirm:active:not\(:disabled\)/);
  assert.match(source, /ref=\{exitCancelRef\}[\s\S]*?student-assessment-exit-cancel/);
  assert.match(source, /student-assessment-exit-confirm/);
});
