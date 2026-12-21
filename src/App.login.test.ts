import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
function extract(pattern: RegExp) {
  const match = source.match(pattern);
  assert.ok(match);
  return match[0];
}
const loginCode = transformSync(
  `${extract(/  const handleLogin = async \(e: React\.FormEvent\) => \{[\s\S]*?\n  \};/)}\nreturn handleLogin;`,
  { loader: 'ts', target: 'es2022' },
).code;
const checkCode = transformSync(
  `${extract(/async function checkLoginSession\(\): Promise<LoginSession> \{[\s\S]*?\n\}/)}\nreturn checkLoginSession;`,
  { loader: 'ts', target: 'es2022' },
).code;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const user = { id: 'u1', username: 'student', role: 'student', mustChangePassword: false };
const response = (ok: boolean, status: number, body: unknown) => ({ ok, status, json: async () => body }) as Response;

function harness() {
  const transition = deferred<void>();
  const requests: Array<ReturnType<typeof deferred<Response>>> = [];
  const timers = new Map<number, () => void>();
  const storage = new Map<string, string>();
  const loading: boolean[] = [];
  const errors: Array<string | null> = [];
  const authenticated: string[] = [];
  const tokens: string[] = [];
  const pending = { current: false };
  const identity = { current: 0 };
  const cancel = { current: null as null | (() => void) };
  const mismatch: Array<string | null> = [];
  let nextTimer = 0;
  let verification: unknown = { status: 'unavailable' };
  let verificationCalls = 0;
  const names = [
    'loginPendingRef', 'loginRequestId', 'loginCancelRef', 'setError', 'setLoading',
    'authClient', 'fetch', 'username', 'password', 'localStorage',
    'isRecord', 'isAuthenticatedUser', 'setCsrfToken', 'setToken', 'setAuthenticatedSession',
    'setCurrentUser', 'setLoginAccountMismatch', 'setUsername', 'setPassword', 'setShowPassword', 'setLoginFormKey',
    'checkLoginSession', 'setTimeout', 'clearTimeout',
  ];
  const factory = new Function(...names, loginCode) as (...args: unknown[]) => (event: { preventDefault: () => void }) => Promise<void>;
  const args: unknown[] = [
    pending, identity, cancel, (value: string | null) => errors.push(value),
    (value: boolean) => loading.push(value), { beginTransition: () => transition.promise },
    () => { const call = deferred<Response>(); requests.push(call); return call.promise; },
    'student', 'password',
    { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key) },
    (value: unknown) => Boolean(value && typeof value === 'object'),
    (value: unknown) => Boolean(value && typeof value === 'object' && 'id' in value),
    () => {}, (value: string) => tokens.push(value), (id: string) => authenticated.push(id), () => {},
    (value: string | null) => mismatch.push(value),
    () => {}, () => {}, () => {}, () => {},
    async () => { verificationCalls++; return verification; },
    (callback: () => void, delay: number) => { assert.equal(delay, 15000); timers.set(++nextTimer, callback); return nextTimer; },
    (id: number) => timers.delete(id),
  ];
  const login = factory(...args);
  const submit = () => login({ preventDefault() {} });
  const expire = () => { assert.equal(timers.size, 1); [...timers.values()][0](); };
  return { submit, transition, requests, timers, storage, loading, errors, authenticated, tokens,
    get verificationCalls() { return verificationCalls; },
    pending, identity, cancel, mismatch, expire, setVerification: (value: unknown) => { verification = value; } };
}
const session = (account = user) => ({ status: 'authenticated', user: account, token: 'verified', csrfToken: 'csrf' });

test('transition timeout settles without sending login and permits retry', async () => {
  const h = harness();
  const first = h.submit();
  h.expire();
  await first;
  assert.equal(h.requests.length, 0);
  assert.equal(h.pending.current, false);
  assert.equal(h.loading.at(-1), false);
  assert.equal(h.storage.size, 0);
  h.transition.resolve();
  await Promise.resolve();
  assert.equal(h.requests.length, 0);
  const retry = h.submit();
  await Promise.resolve();
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve(response(false, 401, { error: 'Username or password is incorrect.' }));
  await retry;
});

test('duplicate submissions share one pending login', async () => {
  const h = harness();
  h.setVerification(session());
  h.transition.resolve();
  const first = h.submit();
  await h.submit();
  await Promise.resolve();
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve(response(true, 200, { user, token: 'token' }));
  await first;
  assert.deepEqual(h.authenticated, ['u1']);
  assert.deepEqual(h.tokens, ['verified']);
  assert.equal(h.verificationCalls, 1);
});

test('successful login clears the pending marker and invalid credentials permit retry', async () => {
  const h = harness();
  h.setVerification(session());
  h.transition.resolve();
  const first = h.submit();
  await Promise.resolve();
  h.requests[0].resolve(response(false, 401, { error: 'Username or password is incorrect.' }));
  await first;
  assert.equal(h.storage.size, 0);
  assert.equal(h.pending.current, false);
  const retry = h.submit();
  await Promise.resolve();
  h.requests[1].resolve(response(true, 200, { user, token: 'token' }));
  await retry;
  assert.deepEqual(h.authenticated, ['u1']);
  assert.equal(h.timers.size, 0);
});

test('stalled fetch permits network recovery and ignores a late response', async () => {
  const h = harness();
  h.transition.resolve();
  const first = h.submit();
  await Promise.resolve();
  h.expire();
  await first;
  assert.equal(h.loading.at(-1), false);
  const retry = h.submit();
  await Promise.resolve();
  assert.equal(h.requests.length, 2);
  h.requests[0].resolve(response(true, 200, { user, token: 'late' }));
  await Promise.resolve();
  assert.deepEqual(h.authenticated, []);
  h.setVerification(session());
  h.requests[1].resolve(response(true, 200, { user, token: 'new' }));
  await retry;
  assert.deepEqual(h.authenticated, ['u1']);
  assert.equal(h.timers.size, 0);
});

test('stalled response body and network loss settle with retry guidance', async () => {
  for (const stallBody of [true, false]) {
    const h = harness();
    h.transition.resolve();
    const login = h.submit();
    await Promise.resolve();
    if (stallBody) h.requests[0].resolve({ ok: true, status: 200, json: () => new Promise(() => {}) } as Response);
    else h.requests[0].reject(new Error('Failed to fetch'));
    if (stallBody) h.expire();
    await login;
    assert.match(h.errors.at(-1) || '', /try again/i);
    assert.deepEqual(h.authenticated, []);
    assert.equal(h.pending.current, false);
  }
});

test('lost login response recovers the intended cookie-backed session', async () => {
  const h = harness();
  h.setVerification(session());
  h.transition.resolve();
  const login = h.submit();
  await Promise.resolve();
  h.requests[0].reject(new Error('Failed to fetch'));
  await login;
  assert.deepEqual(h.authenticated, ['u1']);
  assert.deepEqual(h.mismatch, [null]);
  assert.equal(h.storage.size, 0);
});

test('a different verified account enters the existing sign-out path', async () => {
  const h = harness();
  h.setVerification(session({ ...user, id: 'u2', username: 'other' }));
  h.transition.resolve();
  const login = h.submit();
  await Promise.resolve();
  h.requests[0].reject(new Error('Failed to fetch'));
  await login;
  assert.deepEqual(h.authenticated, ['u2']);
  assert.deepEqual(h.mismatch, ['other']);
});

test('the removed persistent login block cannot prevent a fresh submission', () => {
  assert.doesNotMatch(source, /puzzles_login_outcome_uncertain|LOGIN_UNCERTAIN_KEY|loginBlocked/);
});

test('bounded session check returns a verified account or unavailable', async () => {
  const timers = new Map<number, () => void>();
  let next = 0;
  const factory = new Function('fetch', 'AbortController', 'setTimeout', 'clearTimeout', 'isAuthenticatedUser', 'isRecord', checkCode) as (...args: unknown[]) => () => Promise<unknown>;
  const other = { ...user, username: 'someone-else', token: 'verified', csrfToken: 'csrf' };
  const fetcher = async () => response(true, 200, other);
  const check = factory(fetcher, AbortController,
    (callback: () => void) => { timers.set(++next, callback); return next; },
    (id: number) => timers.delete(id), (value: unknown) => Boolean(value && typeof value === 'object' && 'id' in value),
    (value: unknown) => Boolean(value && typeof value === 'object'));
  assert.deepEqual(await check(), session(other));
  assert.equal(timers.size, 0);
  const stalled = deferred<Response>();
  const checkStalled = factory(() => stalled.promise, AbortController,
    (callback: () => void) => { timers.set(++next, callback); return next; },
    (id: number) => timers.delete(id), () => true, () => true);
  const result = checkStalled();
  [...timers.values()][0]();
  assert.deepEqual(await result, { status: 'unavailable' });
  assert.equal(timers.size, 0);
});

test('component cleanup invalidates a pending login without persistent storage', async () => {
  const h = harness();
  h.transition.resolve();
  const login = h.submit();
  await Promise.resolve();
  h.identity.current++;
  h.cancel.current?.();
  h.requests[0].resolve(response(true, 200, { user, token: 'late' }));
  await login;
  assert.deepEqual(h.authenticated, []);
  assert.equal(h.storage.size, 0);
  assert.equal(h.timers.size, 0);
});
