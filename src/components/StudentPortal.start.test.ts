import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const source = readFileSync(new URL('./StudentPortal.tsx', import.meta.url), 'utf8');
function declaration(name: string): string {
  const found = source.match(new RegExp(`  const ${name} = [\\s\\S]*?\\n  };`));
  assert.ok(found, `${name} exists`);
  return found[0];
}

const handlers = transformSync(
  `${declaration('requestAttempt')}\n${declaration('handleStartTest')}\nreturn handleStartTest;`,
  { loader: 'ts', target: 'es2022' },
).code;

function harness() {
  const pending = { current: false };
  const active = { current: null as null | object };
  const expiry = { current: 'old' as string | null };
  const attemptAbortControllersRef = { current: new Set<AbortController>() };
  const calls: Array<{
    signal: AbortSignal;
    resolve: (value: { ok: boolean; json: () => Promise<object> }) => void;
    reject: (error: Error) => void;
  }> = [];
  const timers = new Map<number, () => void>();
  const pendingStates: Array<string | null> = [];
  const errors: Array<string | null> = [];
  const opened: object[] = [];
  let timerId = 0;
  const fetch = (_url: string, options: { signal: AbortSignal }) => new Promise<{
    ok: boolean; json: () => Promise<object>;
  }>((resolve, reject) => {
    calls.push({ signal: options.signal, resolve, reject });
    options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });
  const factory = new Function(
    'authenticatedFetch', 'getClientHeaders', 'setTimeout', 'clearTimeout', 'attemptAbortControllersRef',
    'startRequestPendingRef', 'setPendingStartAssignmentId', 'activeTestRef',
    'setErrorMsg', 'setDeadlineReached', 'timerExpiryTriggeredRef',
    'applyAttempt', 'setTestResult', handlers,
  ) as (...args: unknown[]) => (id: string) => Promise<void>;
  const click = factory(
    fetch, () => ({}),
    (callback: () => void, milliseconds: number) => {
      assert.equal(milliseconds, 15000);
      timers.set(++timerId, callback);
      return timerId;
    },
    (id: number) => timers.delete(id), attemptAbortControllersRef, pending,
    (id: string | null) => pendingStates.push(id), active,
    (message: string | null) => errors.push(message), () => {}, expiry,
    (attempt: object) => { active.current = attempt; opened.push(attempt); },
    () => {},
  );
  const succeed = (index: number, assignmentId = 'assignment') => calls[index].resolve({
    ok: true, json: async () => ({ assignmentId, questions: [] }),
  });
  return { click, calls, timers, pending, pendingStates, errors, opened, active, expiry, succeed, attemptAbortControllersRef };
}

test('rapid Start clicks send one request and open the assessment once', async () => {
  const h = harness();
  const first = h.click('assignment');
  await h.click('assignment');
  await h.click('assignment');
  assert.equal(h.calls.length, 1);
  assert.equal(h.pending.current, true);
  assert.deepEqual(h.pendingStates, ['assignment']);
  h.succeed(0);
  await first;
  assert.equal(h.opened.length, 1);
  assert.equal(h.expiry.current, null);
  assert.equal(h.pending.current, false);
  assert.equal(h.pendingStates.at(-1), null);
  await h.click('assignment');
  assert.equal(h.calls.length, 1);
});

test('rapid Resume and repeated pending clicks share the same guard', async () => {
  const h = harness();
  const first = h.click('resume-assignment');
  await h.click('resume-assignment');
  await h.click('other-assignment');
  assert.equal(h.calls.length, 1);
  h.succeed(0, 'resume-assignment');
  await first;
  assert.equal(h.opened.length, 1);
});

test('failure clears pending state and permits retry', async () => {
  const h = harness();
  const first = h.click('assignment');
  h.calls[0].reject(new Error('Network failure'));
  await first;
  assert.equal(h.errors.at(-1), 'Network failure');
  assert.equal(h.pending.current, false);
  assert.equal(h.pendingStates.at(-1), null);
  const retry = h.click('assignment');
  assert.equal(h.calls.length, 2);
  h.succeed(1);
  await retry;
  assert.equal(h.opened.length, 1);
  assert.equal(h.errors.at(-1), null);
});

test('timeout and cancellation release the guard', async () => {
  const h = harness();
  const first = h.click('assignment');
  assert.equal(h.timers.size, 1);
  [...h.timers.values()][0]();
  await first;
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.pending.current, false);
  assert.equal(h.timers.size, 0);
  const retry = h.click('assignment');
  h.calls[1].reject(new DOMException('Cancelled', 'AbortError'));
  await retry;
  assert.equal(h.pending.current, false);
  assert.equal(h.pendingStates.at(-1), null);
  assert.equal(h.timers.size, 0);
});

test('unmount cancellation aborts an in-flight assessment request without opening stale content', async () => {
  const h = harness();
  const start = h.click('assignment');
  assert.equal(h.attemptAbortControllersRef.current.size, 1);
  for (const controller of h.attemptAbortControllersRef.current) controller.abort();
  await start;
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.attemptAbortControllersRef.current.size, 0);
  assert.deepEqual(h.opened, []);
});

test('cross-tab unmount aborts a pending answer write locally without replay or stale apply', async () => {
  const code = transformSync(`${declaration('requestAttempt')}\n${declaration('applyAttempt')}\nreturn { requestAttempt, applyAttempt };`,
    { loader: 'ts', target: 'es2022' }).code;
  const controllers = { current: new Set<AbortController>() };
  const unmountedRef = { current: true };
  let requests = 0;
  const actions = new Function('attemptAbortControllersRef', 'unmountedRef', 'authenticatedFetch',
    'getClientHeaders', 'setTimeout', 'clearTimeout', code)(
    controllers, unmountedRef,
    (_url: string, init: RequestInit) => {
      requests++;
      return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    }, () => ({}), setTimeout, clearTimeout,
  ) as { requestAttempt: (id: string, action: 'answer', draft: object) => Promise<unknown>; applyAttempt: (value: object) => void };
  const write = actions.requestAttempt('assignment', 'answer', { questionId: 'q', answer: 'A' });
  assert.equal(controllers.current.size, 1);
  for (const controller of controllers.current) controller.abort();
  await assert.rejects(write, /Aborted/);
  actions.applyAttempt({ assignmentId: 'assignment' });
  assert.equal(requests, 1);
  assert.equal(controllers.current.size, 0);
});

test('late success or failure cannot replace an assessment already opened', async () => {
  for (const lateFailure of [false, true]) {
    const h = harness();
    const first = h.click('assignment');
    const current = { assignmentId: 'already-open' };
    h.active.current = current;
    if (lateFailure) h.calls[0].reject(new Error('Stale failure'));
    else h.succeed(0);
    await first;
    assert.equal(h.active.current, current);
    assert.equal(h.opened.length, 0);
    assert.deepEqual(h.errors, [null]);
    assert.equal(h.pending.current, false);
  }
});

test('both dashboard buttons reflect pending state', () => {
  const listSource = readFileSync(new URL('./StudentDashboardList.tsx', import.meta.url), 'utf8');
  assert.match(source, /onStart=\{handleStartTest\}/);
  assert.match(listSource, /const action = displayStatus === 'ready' \|\| displayStatus === 'resume'/);
  assert.match(listSource, /onClick=\{\(\) => onStart\(assignmentId\)\}/);
  assert.match(listSource, /disabled=\{pendingStartAssignmentId !== null \|\| isRefreshing\}/);
});
