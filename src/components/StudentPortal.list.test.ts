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
  `${declaration('loadStudentTests')}\n${declaration('cancelAssessmentListRequest')}\nreturn { loadStudentTests, cancelAssessmentListRequest };`,
  { loader: 'ts', target: 'es2022' },
).code;

type Reply = { ok: boolean; json: () => Promise<unknown> };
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
  const fetch = (_url: string, options: { signal: AbortSignal }) => new Promise<Reply>((resolve, reject) => {
    calls.push({ signal: options.signal, resolve, reject });
  });
  const factory = new Function(
    'assessmentListPending', 'assessmentListRequest', 'assessmentListCancel',
    'setAssessmentList', 'authenticatedFetch', 'getClientHeaders', 'setTimeout', 'clearTimeout',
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
    (id: number) => timers.delete(id),
  );
  const expire = () => { assert.equal(timers.size, 1); [...timers.values()][0](); };
  const succeed = (index: number, tests: unknown[] = [{ id: 'assessment' }]) => {
    calls[index].resolve({ ok: true, json: async () => tests });
  };
  return { ...actions, pending, request, cancel, states, calls, timers, expire, succeed };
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
