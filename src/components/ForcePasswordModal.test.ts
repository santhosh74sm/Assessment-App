import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { PASSWORD_MIN_LENGTH_ERROR, validatePassword } from '../../shared/passwordPolicy.ts';
import { fetchJsonWithTimeout as realBoundedFetch } from '../utils/studentAnswerSave.ts';

const source = readFileSync(new URL('./ForcePasswordModal.tsx', import.meta.url), 'utf8');
const names = ['isCurrent', 'markUncertain', 'reconcileSession', 'applyStatus', 'handleCheckStatus', 'handleReturnToSignIn', 'handleSubmit'];
const snippets = names.map((name) => {
  const match = source.match(name === 'isCurrent'
    ? /  const isCurrent = [^\r\n]+;/
    : new RegExp(`  const ${name} = [\\s\\S]*?\\r?\\n  };`));
  assert.ok(match, name);
  return match[0];
});
const code = transformSync(`let recovery = 'none'; const setRecovery = (value) => { recovery = value; recoverySink(value); };\n${snippets.join('\n')}\nreturn { handleSubmit, handleCheckStatus, handleReturnToSignIn };`,
  { loader: 'ts', target: 'es2022' }).code;

type BoundedResponse = { ok: boolean; status: number; body: unknown; parseFailed: boolean };
const result = (status: number, body: unknown, parseFailed = false): BoundedResponse =>
  ({ ok: status >= 200 && status < 300, status, body, parseFailed });
const acceptedPost = result(200, { success: true, token: 'new-token', csrfToken: 'new-csrf' });
const identity = (role: 'student' | 'super_admin' = 'student', mustChangePassword = false) =>
  ({ id: 'u1', username: 'student', role, mustChangePassword, token: 'verified-token', csrfToken: 'verified-csrf' });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness(options: { password?: string; confirmation?: string; username?: string;
  role?: 'student' | 'super_admin'; acceptSession?: boolean } = {}) {
  const errors: Array<string | null> = [];
  const notes: Array<string | null> = [];
  const loading: boolean[] = [];
  const checking: boolean[] = [];
  const recoveries: string[] = [];
  const cleared: string[] = [];
  const calls: Array<{ url: string; init: RequestInit; timeout: number; signal?: AbortSignal }> = [];
  const replies = new Map<string, Array<BoundedResponse | Error | ((signal?: AbortSignal) => Promise<BoundedResponse>)>>();
  const timers = new Map<number, { callback: () => void; ms: number }>();
  const sessions: unknown[] = [];
  const differentSessions: unknown[] = [];
  const refreshes: Array<Promise<unknown>> = [];
  const mountedRef = { current: true };
  const operationRef = { current: 0 };
  const activeControllerRef = { current: null as AbortController | null };
  const submitting = { current: false };
  const checkingRef = { current: false };
  let recovery = 'none';
  let returned = 0;
  let invalidations = 0;
  let timerId = 0;
  const queue = (url: string, value: BoundedResponse | Error | ((signal?: AbortSignal) => Promise<BoundedResponse>)) => {
    const items = replies.get(url) ?? [];
    items.push(value);
    replies.set(url, items);
  };
  const bounded = async (_fetcher: unknown, url: string, init: RequestInit, timeout: number, signal?: AbortSignal) => {
    calls.push({ url, init, timeout, signal });
    const next = replies.get(url)?.shift();
    assert.ok(next, `missing mocked response for ${url}`);
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(signal) : next;
  };
  const parameters = [
    'mountedRef', 'operationRef', 'activeControllerRef', 'submitting', 'checkingRef',
    'setNewPassword', 'setConfirmPassword', 'recoverySink', 'setError', 'setStatusError',
    'setChecking', 'setLoading', 'newPassword', 'confirmPassword', 'username',
    'userId', 'role', 'token', 'onSuccess', 'onDifferentAccount', 'onReturnToSignIn', 'authClient', 'fetchJsonWithTimeout',
    'fetch', 'getAuthHeaders', 'validatePassword', 'PASSWORD_MIN_LENGTH_ERROR',
    'UNCERTAIN_MESSAGE', 'SIGN_IN_MESSAGE', 'isRecord', 'setTimeout', 'clearTimeout',
  ];
  const factory = new Function(...parameters, code) as (...args: unknown[]) => {
    handleSubmit: (event: { preventDefault: () => void }) => Promise<void>;
    handleCheckStatus: () => Promise<void>;
    handleReturnToSignIn: () => void;
  };
  const built = factory(
    mountedRef, operationRef, activeControllerRef, submitting, checkingRef,
    (value: string) => cleared.push(value), (value: string) => cleared.push(value),
    (value: string) => { recovery = value; recoveries.push(value); },
    (value: string | null) => errors.push(value), (value: string | null) => notes.push(value),
    (value: boolean) => checking.push(value), (value: boolean) => loading.push(value),
    options.password ?? 'safe password', options.confirmation ?? 'safe password', options.username ?? 'student',
    'u1', options.role ?? 'student', 'old-token', (session: unknown) => { sessions.push(session); return options.acceptSession !== false; },
    (session: unknown) => { differentSessions.push(session); return false; },
    () => { returned++; }, { refresh: () => refreshes.shift() ?? Promise.resolve({ status: 'anonymous' }),
      invalidate: () => { invalidations++; } },
    bounded, () => Promise.reject(new Error('unused fetch')),
    () => ({ Authorization: 'Bearer old-token', 'X-CSRF-Token': 'csrf', 'Content-Type': 'application/json' }),
    validatePassword, PASSWORD_MIN_LENGTH_ERROR,
    "We couldn't confirm whether your password changed. Please check its status before trying again.",
    'Your password may have changed. Please sign in again using your new password.',
    (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value),
    (callback: () => void, ms: number) => { timers.set(++timerId, { callback, ms }); return timerId; },
    (id: number) => { timers.delete(id); },
  );
  return {
    submit: () => built.handleSubmit({ preventDefault() {} }), check: built.handleCheckStatus,
    returnToSignIn: built.handleReturnToSignIn, queue, calls, errors, notes, loading, checking,
    recoveries, cleared, sessions, differentSessions, timers, submitting, checkingRef, mountedRef, operationRef, activeControllerRef,
    refreshes, get recovery() { return recovery; }, get returned() { return returned; },
    get invalidations() { return invalidations; },
    unmount() { mountedRef.current = false; operationRef.current++; activeControllerRef.current?.abort(); },
  };
}

test('definitive client and server validation preserves retry without sending a second request', async () => {
  for (const [password, confirmation, message] of [
    ['short', 'short', PASSWORD_MIN_LENGTH_ERROR],
    ['safe password', 'other password', 'Passwords do not match.'],
    ['Student11', 'Student11', 'Please choose a password different from your username or ID.'],
  ]) {
    const h = harness({ password, confirmation, username: 'student11' });
    await h.submit();
    assert.equal(h.calls.length, 0);
    assert.equal(h.errors.at(-1), message);
  }
  const h = harness();
  h.queue('/api/auth/change-password', result(400, { error: 'New password must be different from your current password.' }));
  await h.submit();
  assert.equal(h.errors.at(-1), 'New password must be different from your current password.');
  assert.equal(h.recovery, 'none');
  assert.equal(h.loading.at(-1), false);
});

test('confirmed success verifies the cookie session before continuing for Student and Super Admin', async () => {
  for (const role of ['student', 'super_admin'] as const) {
    const h = harness({ role });
    h.queue('/api/auth/change-password', acceptedPost);
    h.queue('/api/auth/me', result(200, identity(role)));
    await h.submit();
    assert.deepEqual(h.calls.map((call) => [call.url, call.timeout]),
      [['/api/auth/change-password', 15000], ['/api/auth/me', 10000]]);
    assert.equal(h.calls[0].init.method, 'POST');
    assert.equal(h.calls[0].init.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(String(h.calls[0].init.body)), { newPassword: 'safe password' });
    assert.equal((h.calls[0].init.headers as Record<string, string>)['X-CSRF-Token'], 'csrf');
    assert.equal(h.calls[1].init.headers, undefined, 'status check must use cookies, not stale bearer headers');
    assert.deepEqual(h.sessions, [{ user: identity(role), token: 'verified-token', csrfToken: 'verified-csrf' }]);
    assert.equal(h.timers.size, 0);
  }
});

test('rapid duplicate submissions send one POST and release the lock', async () => {
  const h = harness();
  const pending = deferred<BoundedResponse>();
  h.queue('/api/auth/change-password', () => pending.promise);
  const first = h.submit();
  await h.submit();
  assert.equal(h.calls.length, 1);
  pending.resolve(result(400, { error: 'Try another password.' }));
  await first;
  assert.equal(h.submitting.current, false);
  assert.deepEqual(h.loading, [true, false]);
});

test('timeout, body stall, network loss, 503, unknown commit, and malformed 200 remain uncertain without replay', async () => {
  for (const response of [
    new Error('Request timed out'), new Error('Response body timed out'), new Error('network'),
    result(503, { error: 'unavailable' }), result(503, { code: 'PASSWORD_CHANGE_OUTCOME_UNCERTAIN' }),
    result(200, {}), result(200, null, true),
  ]) {
    const h = harness();
    h.queue('/api/auth/change-password', response);
    await h.submit();
    assert.equal(h.recovery, 'uncertain');
    assert.match(h.errors.at(-1) ?? '', /couldn't confirm whether your password changed/);
    assert.equal(h.loading.at(-1), false);
    assert.equal(h.submitting.current, false);
    assert.deepEqual(h.calls.map((call) => call.url), ['/api/auth/change-password']);
    await h.submit();
    assert.equal(h.calls.length, 1, 'uncertain write must not be resent');
    assert.deepEqual(h.cleared, ['', '']);
  }
});

test('lost response with new cookies reconciles; without cookies offers sign-in recovery', async () => {
  const recovered = harness();
  recovered.queue('/api/auth/change-password', new Error('response lost'));
  recovered.queue('/api/auth/me', result(200, identity()));
  await recovered.submit();
  await recovered.check();
  assert.equal(recovered.sessions.length, 1);
  assert.deepEqual(recovered.calls.map((call) => call.url), ['/api/auth/change-password', '/api/auth/me']);

  const missing = harness();
  missing.queue('/api/auth/change-password', new Error('response lost'));
  missing.queue('/api/auth/me', result(401, { error: 'Session invalidated' }));
  await missing.submit();
  await missing.check();
  assert.equal(missing.recovery, 'invalid');
  assert.equal(missing.errors.at(-1), 'Your password may have changed. Please sign in again using your new password.');
  missing.returnToSignIn();
  assert.equal(missing.returned, 1);
  assert.equal(missing.sessions.length, 0);
});

test('status still required does not authorize retry; a later commit can be confirmed by another check', async () => {
  const h = harness();
  h.queue('/api/auth/change-password', new Error('lost before commit'));
  h.queue('/api/auth/me', result(200, identity('student', true)));
  h.queue('/api/auth/me', result(200, identity('student', false)));
  await h.submit();
  await h.check();
  assert.equal(h.recovery, 'uncertain');
  await h.submit();
  assert.equal(h.calls.filter((call) => call.url === '/api/auth/change-password').length, 1);
  await h.check();
  assert.equal(h.sessions.length, 1);
});

test('repeated status clicks share one check; timeout releases the check lock for retry', async () => {
  const h = harness();
  h.queue('/api/auth/change-password', new Error('lost'));
  const pending = deferred<BoundedResponse>();
  h.queue('/api/auth/me', (signal) => new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    void pending.promise.then(resolve, reject);
  }));
  await h.submit();
  const first = h.check();
  await h.check();
  assert.equal(h.calls.filter((call) => call.url === '/api/auth/me').length, 1);
  assert.equal([...h.timers.values()][0].ms, 10000);
  [...h.timers.values()][0].callback();
  await first;
  assert.equal(h.checkingRef.current, false);
  assert.equal(h.checking.at(-1), false);
  assert.equal(h.timers.size, 0);
  h.queue('/api/auth/me', result(200, identity()));
  await h.check();
  assert.equal(h.sessions.length, 1);
});

test('different account, malformed session, and failed check never complete the original account', async () => {
  for (const me of [result(200, { ...identity(), id: 'u2' }), result(200, {}), result(503, { error: 'offline' })]) {
    const h = harness();
    h.queue('/api/auth/change-password', acceptedPost);
    h.queue('/api/auth/me', me);
    await h.submit();
    assert.equal(h.sessions.length, 0);
    assert.equal(h.recovery, me.body && typeof me.body === 'object' && 'id' in me.body && me.body.id === 'u2' ? 'different' : 'uncertain');
    if (h.recovery === 'different') assert.equal(h.differentSessions.length, 1);
    assert.equal(h.timers.size, 0);
  }
});

test('expired access may use guarded refresh, while an invalid old session does not', async () => {
  const h = harness();
  h.queue('/api/auth/change-password', new Error('lost'));
  h.queue('/api/auth/me', result(401, { code: 'ACCESS_TOKEN_EXPIRED' }));
  h.queue('/api/auth/me', result(200, identity()));
  h.refreshes.push(Promise.resolve({ status: 'authenticated', user: identity() }));
  await h.submit();
  await h.check();
  assert.equal(h.sessions.length, 1);
  assert.deepEqual(h.calls.map((call) => call.url), ['/api/auth/change-password', '/api/auth/me', '/api/auth/me']);
});

test('timed-out guarded refresh releases status checking and sign-in recovery', async () => {
  const h = harness();
  h.queue('/api/auth/change-password', new Error('lost'));
  h.queue('/api/auth/me', result(401, { code: 'ACCESS_TOKEN_EXPIRED' }));
  h.refreshes.push(new Promise(() => {}));
  await h.submit();
  const check = h.check();
  for (let attempt = 0; attempt < 4 && h.timers.size === 0; attempt++) await Promise.resolve();
  assert.equal([...h.timers.values()][0].ms, 10000);
  [...h.timers.values()][0].callback();
  await check;
  assert.equal(h.invalidations, 1);
  assert.equal(h.checkingRef.current, false);
  h.returnToSignIn();
  assert.equal(h.returned, 1);
});

test('unmount cancels pending work and ignores late success after account change or logout', async () => {
  const h = harness();
  const pending = deferred<BoundedResponse>();
  h.queue('/api/auth/change-password', () => pending.promise);
  const work = h.submit();
  h.unmount();
  assert.equal(h.calls[0].signal?.aborted, true);
  pending.resolve(acceptedPost);
  await work;
  assert.equal(h.sessions.length, 0);
  assert.equal(h.calls.length, 1);
});

test('bounded helper settles both never-ending fetch and response body', async () => {
  await assert.rejects(realBoundedFetch(() => new Promise<Response>(() => {}), '/api/auth/change-password', {}, 15), /timed out/i);
  await assert.rejects(realBoundedFetch(async () => ({ json: () => new Promise(() => {}) }) as Response,
    '/api/auth/change-password', {}, 15), /timed out/i);
});

test('App only accepts verified same-account completion and isolates a different account', () => {
  const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const completion = appSource.match(/  const handlePasswordChangeComplete = \(session: VerifiedPasswordSession\): boolean => \{[\s\S]*?\n  };/);
  const mismatch = appSource.match(/  const handlePasswordDifferentAccount = \(expectedId: string, session: VerifiedPasswordSession\): boolean => \{[\s\S]*?\n  };/);
  assert.ok(completion); assert.ok(mismatch);
  const appCode = transformSync(`${completion[0]}\n${mismatch[0]}\nreturn { handlePasswordChangeComplete, handlePasswordDifferentAccount };`,
    { loader: 'ts', target: 'es2022' }).code;
  const events: string[] = [];
  const currentUserRef = { current: identity('student', true) };
  const factory = new Function('currentUserRef', 'isLogoutPending', 'setToken', 'setAuthenticatedSession',
    'setCsrfToken', 'setCurrentUser', 'setLoginAccountMismatch', appCode) as (...args: unknown[]) => {
      handlePasswordChangeComplete: (session: unknown) => boolean;
      handlePasswordDifferentAccount: (expectedId: string, session: unknown) => boolean;
    };
  const app = factory(currentUserRef, () => false, () => events.push('token'), () => events.push('auth'),
    () => events.push('csrf'), () => events.push('user'), () => events.push('mismatch'));
  const verified = { user: identity(), token: 'verified-token', csrfToken: 'verified-csrf' };
  assert.equal(app.handlePasswordChangeComplete({ ...verified, user: identity('student', true) }), false);
  assert.deepEqual(events, []);
  assert.equal(app.handlePasswordChangeComplete(verified), true);
  assert.deepEqual(events, ['token', 'auth', 'csrf', 'user']);
  events.length = 0;
  assert.equal(app.handlePasswordDifferentAccount('wrong-id', { ...verified, user: { ...identity(), id: 'u2' } }), false);
  assert.deepEqual(events, []);
  assert.equal(app.handlePasswordDifferentAccount('u1', { ...verified, user: { ...identity(), id: 'u2' } }), true);
  assert.deepEqual(events, ['token', 'auth', 'csrf', 'user', 'mismatch']);
});
