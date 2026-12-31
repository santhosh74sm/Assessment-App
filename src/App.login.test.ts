import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('./index.css', import.meta.url), 'utf8');
function extract(pattern: RegExp) {
  const match = source.match(pattern);
  assert.ok(match);
  return match[0];
}
const loginCode = transformSync(
  `${extract(/  const handleLogin = async \(e: React\.FormEvent\) => \{[\s\S]*?\n  \};/)}\nreturn handleLogin;`,
  { loader: 'ts', target: 'es2022' },
).code;
const navigateHomeCode = transformSync(
  `${extract(/  const handleNavigateHome = \(\) => \{[\s\S]*?\n  \};/)}\nreturn handleNavigateHome;`,
  { loader: 'ts', target: 'es2022' },
).code;
const checkCode = transformSync(
  `${extract(/async function checkLoginSession\(\): Promise<LoginSession> \{[\s\S]*?\n\}/)}\nreturn checkLoginSession;`,
  { loader: 'ts', target: 'es2022' },
).code;

test('shared sign-out recovery keeps retry and busy states accessible and isolated', () => {
  const branch = extract(/  if \(logoutPending\) \{[\s\S]*?\n  \}/);
  const code = transformSync(`${branch}\nreturn null;`, { loader: 'tsx', target: 'es2022', jsx: 'transform' }).code;
  const Icon = (props: React.SVGProps<SVGSVGElement>) => React.createElement('svg', props);
  const render = new Function('React', 'LogOut', 'RotateCcw', 'LoaderCircle', 'logoutPending', 'logoutBusy', 'handleLogout', code) as (...args: unknown[]) => React.ReactNode;
  const idle = renderToStaticMarkup(render(React, Icon, Icon, Icon, true, false, () => {}));
  const busy = renderToStaticMarkup(render(React, Icon, Icon, Icon, true, true, () => {}));
  assert.match(idle, /Sign-out incomplete/);
  assert.match(idle, /Retry Sign Out/);
  assert.match(idle, /role="status" aria-live="polite"/);
  assert.doesNotMatch(idle, /disabled=""|Back to Dashboard|Cancel/);
  assert.match(busy, /Signing out/);
  assert.match(busy, /disabled=""/);
  assert.match(busy, /signout-recovery-spinner/);
  assert.match(branch, /onClick=\{\(\) => void handleLogout\(\)\}/);
  assert.match(styles, /html\.dark \.signout-recovery/);
  assert.match(styles, /\.signout-recovery-retry:focus-visible/);
});

test('mandatory password change does not mount StudentPortal or start protected student requests', () => {
  const branch = extract(/currentUser\.role === 'student'(?: && !currentUser\.mustChangePassword)? && \([\s\S]*?<StudentPortal[\s\S]*?\n          \)/);
  const code = transformSync(`return ${branch};`, { loader: 'tsx', target: 'es2022', jsx: 'transform' }).code;
  const mount = new Function('React', 'currentUser', 'StudentPortal', 'getAuthenticatedSessionKey',
    'token', 'handleLogout', 'currentPath', 'handleNavigateProfile', 'handleBackFromProfile', 'handleNavigateEditProfile', 'handleBackFromEditProfile', 'handleNavigateHome', code) as (...args: unknown[]) => React.ReactNode;
  const requests: string[] = [];
  const StudentPortal = () => { requests.push('/api/student/tests'); return React.createElement('div', null, 'Student portal'); };
  const render = (mustChangePassword: boolean) => renderToStaticMarkup(mount(
    React, { id: 'u1', role: 'student', mustChangePassword }, StudentPortal,
    () => 'session', 'token', () => undefined, '/', () => undefined, () => undefined,
    () => undefined, () => undefined, () => undefined,
  ));

  assert.equal(render(true), '');
  assert.deepEqual(requests, []);
  assert.equal(render(false), '<div>Student portal</div>');
  assert.deepEqual(requests, ['/api/student/tests']);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const user = { id: 'u1', username: 'student', role: 'student', mustChangePassword: false };
const response = (ok: boolean, status: number, body: unknown) => ({ ok, status, json: async () => body }) as Response;

function harness(startPath = '/') {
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
  const scrolls: number[] = [];
  let currentPath = startPath;
  let browserPath = startPath;
  let historyState: unknown = { fromStudentDashboard: true };
  const browser = {
    scrollTo: (_x: number, y: number) => scrolls.push(y),
    history: { replaceState: (state: unknown, _unused: string, path: string) => { historyState = state; browserPath = path; } },
  };
  const navigateHome = new Function('window', 'setCurrentPath', navigateHomeCode)(
    browser, (path: string) => { currentPath = path; },
  ) as () => void;
  let discardedScroll = 0;
  let nextTimer = 0;
  let verification: unknown = { status: 'unavailable' };
  let verificationCalls = 0;
  const names = [
    'loginPendingRef', 'loginRequestId', 'loginCancelRef', 'sessionIdentityRef', 'setError', 'setLoading',
    'authClient', 'fetch', 'username', 'password', 'localStorage',
    'isRecord', 'isAuthenticatedUser', 'setCsrfToken', 'setToken', 'setAuthenticatedSession',
    'setCurrentUser', 'setLoginAccountMismatch', 'setUsername', 'setPassword', 'setShowPassword', 'setLoginFormKey',
    'checkLoginSession', 'setTimeout', 'clearTimeout', 'discardAllStudentScrollSnapshots', 'window', 'handleNavigateHome',
  ];
  const factory = new Function(...names, loginCode) as (...args: unknown[]) => (event: { preventDefault: () => void }) => Promise<void>;
  const args: unknown[] = [
    pending, identity, cancel, { current: 0 }, (value: string | null) => errors.push(value),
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
    () => { discardedScroll++; }, browser, navigateHome,
  ];
  const login = factory(...args);
  const submit = () => login({ preventDefault() {} });
  const expire = () => { assert.equal(timers.size, 1); [...timers.values()][0](); };
  return { submit, transition, requests, timers, storage, loading, errors, authenticated, tokens, scrolls,
    get currentPath() { return currentPath; }, get browserPath() { return browserPath; }, get historyState() { return historyState; },
    get discardedScroll() { return discardedScroll; },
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
  assert.deepEqual(h.scrolls, [0]);
  assert.equal(h.discardedScroll, 1);
});

test('fresh student login leaves stale Profile and Edit URLs for Dashboard after logout', async () => {
  for (const path of ['/student/profile', '/student/profile/edit']) for (const account of [user, { ...user, id: 'u2', username: 'other' }]) {
    const h = harness(path);
    h.setVerification(session(account));
    h.transition.resolve();
    const login = h.submit();
    await Promise.resolve();
    h.requests[0].resolve(response(true, 200, { user, token: 'token' }));
    await login;
    assert.equal(h.currentPath, '/');
    assert.equal(h.browserPath, '/');
    assert.equal(h.historyState, null);
    assert.deepEqual(h.scrolls, [0]);
    assert.deepEqual(h.authenticated, [account.id]);
    assert.deepEqual(h.mismatch, [account === user ? null : 'other']);
    assert.equal(h.requests.length, 1);
  }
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

const logoutCode = transformSync(
  `${extract(/  const handleLogout = async \(\) => \{[\s\S]*?\n  \};/)}\nreturn handleLogout;`,
  { loader: 'ts', target: 'es2022' },
).code;

function logoutHarness(role: 'student' | 'super_admin', fetcher: (url: string, init?: RequestInit) => Promise<Response>) {
  const logoutBusyRef = { current: false };
  let stage: 'student' | 'auth' | null = null;
  let clearedPending = 0;
  let clearedCsrf = 0;
  const authenticatedSessions: unknown[] = [];
  const tokens: unknown[] = [];
  const users: unknown[] = [];
  const removedStorageKeys: string[] = [];
  const published: string[] = [];
  const pendingStates: boolean[] = [];
  const busyStates: boolean[] = [];
  const scrolls: number[] = [];
  let discardedScroll = 0;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const factory = new Function(
    'logoutBusyRef', 'setLogoutBusy', 'setLogoutPending', 'getLogoutPendingStage', 'setLogoutPendingStage',
    'currentUser', 'token', 'setAuthenticatedSession', 'setToken', 'setCurrentUser', 'authClient', 'sessionIdentityRef', 'loginRequestId', 'loginCancelRef',
    'getCsrfToken', 'setCsrfToken', 'fetch', 'AbortController', 'setTimeout', 'clearTimeout', 'isRecord',
    'clearLogoutPending', 'localStorage', 'setUsername', 'setPassword', 'setShowPassword', 'setError',
    'setLoginAccountMismatch', 'setLoginFormKey', 'publishConfirmedLogout', 'console', 'discardAllStudentScrollSnapshots', 'window',
    logoutCode,
  ) as (...args: unknown[]) => () => Promise<void>;
  const run = factory(
    logoutBusyRef, (v: boolean) => busyStates.push(v), (v: boolean) => pendingStates.push(v),
    () => stage, (next: 'student' | 'auth') => { stage = next; },
    { id: 'u1', username: role, role, mustChangePassword: false }, 'access-token',
    (value: unknown) => authenticatedSessions.push(value), (value: unknown) => tokens.push(value),
    (value: unknown) => users.push(value), { beginTransition: async () => {} }, { current: 0 }, { current: 0 }, { current: null },
    () => 'csrf-token', (value: string | null) => { if (value === null) clearedCsrf++; },
    fetcher, AbortController,
    (cb: () => void, ms: number) => { assert.equal(ms, 15000); timers.set(++timerId, cb); return timerId; },
    (id: number) => timers.delete(id),
    (value: unknown) => Boolean(value && typeof value === 'object' && !Array.isArray(value)),
    () => { clearedPending++; stage = null; },
    { removeItem(key: string) { removedStorageKeys.push(key); } },
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => { published.push('logout'); }, { error() {} },
    () => { discardedScroll++; }, { scrollTo: (_x: number, y: number) => scrolls.push(y) },
  );
  return {
    run,
    logoutBusyRef,
    pendingStates,
    busyStates,
    timers,
    authenticatedSessions, tokens, users, removedStorageKeys, published, scrolls,
    get discardedScroll() { return discardedScroll; },
    get stage() { return stage; },
    get clearedPending() { return clearedPending; },
    get clearedCsrf() { return clearedCsrf; },
  };
}

test('SA-05 normal student logout calls /api/student/logout once and ignores duplicate clicks', async () => {
  const calls: string[] = [];
  const pending = deferred<Response>();
  const h = logoutHarness('student', (url) => {
    calls.push(url);
    return pending.promise;
  });
  const first = h.run();
  await h.run();
  await Promise.resolve();
  assert.deepEqual(calls, ['/api/student/logout']);
  pending.resolve(response(true, 200, { success: true, markedIncompleteCount: 0 }));
  await first;
  assert.deepEqual(calls, ['/api/student/logout']);
  assert.equal(h.clearedPending, 1);
  assert.deepEqual(h.published, ['logout']);
  assert.equal(h.clearedCsrf, 1);
  assert.deepEqual(h.scrolls, [0]);
  assert.equal(h.discardedScroll, 1);
  assert.equal(h.pendingStates.at(-1), false);
  assert.equal(h.timers.size, 0);
});

test('SA-05 Retry Sign Out succeeds after a failed student logout without automatic replay', async () => {
  const calls: string[] = [];
  let online = false;
  const h = logoutHarness('student', async (url) => {
    calls.push(url);
    return online
      ? response(true, 200, { success: true, markedIncompleteCount: 0 })
      : response(false, 503, { error: 'unavailable' });
  });
  await h.run();
  assert.deepEqual(calls, ['/api/student/logout']);
  assert.equal(h.stage, 'student');
  assert.equal(h.pendingStates.at(-1), true);
  assert.equal(h.clearedPending, 0);
  assert.deepEqual(h.published, []);
  assert.equal(h.clearedCsrf, 0);
  assert.deepEqual(h.authenticatedSessions, [null]);
  assert.deepEqual(h.tokens, [null]);
  assert.deepEqual(h.users, [null]);
  await Promise.resolve();
  assert.equal(calls.length, 1, 'failure must not trigger an automatic retry');

  online = true;
  await h.run();
  assert.deepEqual(calls, ['/api/student/logout', '/api/student/logout']);
  assert.equal(h.stage, null);
  assert.equal(h.pendingStates.at(-1), false);
  assert.equal(h.clearedPending, 1);
  assert.deepEqual(h.published, ['logout']);
  assert.equal(h.clearedCsrf, 1);
  assert.deepEqual(h.removedStorageKeys, ['puzzles_token', 'puzzles_user']);
  assert.equal(h.logoutBusyRef.current, false);
  assert.equal(h.timers.size, 0);
});

test('SA-05 uncertain, failing, malformed, or timed-out student logout does not claim revocation succeeded', async () => {
  for (const mode of ['network', '503', 'bad_json', 'timeout'] as const) {
    const h = logoutHarness('student', () => {
      if (mode === 'network') return Promise.reject(new Error('offline'));
      if (mode === '503') return Promise.resolve(response(false, 503, { error: 'unavailable' }));
      if (mode === 'bad_json') return Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('cut'); } } as unknown as Response);
      return new Promise<Response>(() => {});
    });
    const run = h.run();
    if (mode === 'timeout') {
      await Promise.resolve();
      assert.equal(h.timers.size, 1);
      [...h.timers.values()][0]();
    }
    await run;
    assert.equal(h.clearedPending, 0, mode);
    assert.deepEqual(h.published, [], mode);
    assert.equal(h.pendingStates.at(-1), true, mode);
    assert.equal(h.logoutBusyRef.current, false, mode);
    assert.equal(h.timers.size, 0, mode);
  }
});

test('SA-05 student logout 401 refreshes once and falls back to /api/auth/logout if still unauthorized', async () => {
  const calls: string[] = [];
  const h = logoutHarness('student', async (url) => {
    calls.push(url);
    if (url === '/api/student/logout') return response(false, 401, { error: 'expired' });
    if (url === '/api/auth/refresh') return response(true, 200, { token: 'new', csrfToken: 'new-csrf' });
    return response(true, 200, { success: true });
  });
  await h.run();
  assert.deepEqual(calls, ['/api/student/logout', '/api/auth/refresh', '/api/student/logout', '/api/auth/logout']);
  assert.equal(h.clearedPending, 1);
  assert.deepEqual(h.published, ['logout']);
});

test('SA-05 super_admin logout calls /api/auth/logout once without student logout', async () => {
  const calls: string[] = [];
  const h = logoutHarness('super_admin', async (url) => {
    calls.push(url);
    return response(true, 200, { success: true });
  });
  await h.run();
  assert.deepEqual(calls, ['/api/auth/logout']);
  assert.equal(h.clearedPending, 1);
  assert.deepEqual(h.published, ['logout']);
  assert.equal(h.clearedCsrf, 1);
});

const verificationEffectCode = transformSync(
  `${extract(/  useEffect\(\(\) => \{\r?\n    let mounted = true;[\s\S]*?\r?\n  \}, \[\]\);/)}\nreturn undefined;`,
  { loader: 'ts', target: 'es2022' },
).code;

function verificationHarness(initial: unknown, check: () => Promise<unknown>, refresh: () => Promise<unknown>) {
  const sessionIdentityRef = { current: 0 };
  const verificationRef = { current: null };
  const loginRequestId = { current: 0 };
  const loginCancelRef = { current: null };
  const currentUserRef = { current: initial };
  const calls: Array<[string, unknown]> = [];
  const windowTarget = Object.assign(new EventTarget(), { scrollTo: (_x: number, y: number) => calls.push(['scroll', y]) });
  const documentTarget = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  let logoutListener: (() => void) | null = null;
  let invalidationListener: (() => void) | null = null;
  let cleanup: (() => void) | undefined;
  let checkCalls = 0;
  const names = [
    'useEffect', 'currentUserRef', 'verificationRef', 'sessionIdentityRef', 'loginRequestId', 'loginCancelRef',
    'isLogoutPending', 'getAuthenticatedTokenVersion', 'checkLoginSession', 'authClient',
    'setAuthenticatedSession', 'setCsrfToken', 'setToken', 'setCurrentUser', 'setLoginAccountMismatch',
    'setIsSessionChecking', 'subscribeConfirmedLogout', 'subscribePossibleSessionInvalidation',
    'window', 'document', 'setTimeout', 'clearTimeout', 'discardAllStudentScrollSnapshots',
  ];
  const factory = new Function(...names, verificationEffectCode) as (...args: unknown[]) => void;
  factory(
    (effect: () => () => void) => { cleanup = effect(); }, currentUserRef, verificationRef,
    sessionIdentityRef, loginRequestId, loginCancelRef,
    () => false, () => 0, () => { checkCalls++; return check(); },
    { refresh, invalidate: () => calls.push(['invalidate', null]) },
    (value: unknown) => calls.push(['session', value]),
    (value: unknown) => calls.push(['csrf', value]),
    (value: unknown) => calls.push(['token', value]),
    (value: unknown) => calls.push(['user', value]),
    (value: unknown) => calls.push(['mismatch', value]),
    (value: unknown) => calls.push(['checking', value]),
    (listener: () => void) => { logoutListener = listener; return () => { logoutListener = null; }; },
    (listener: () => void) => { invalidationListener = listener; return () => { invalidationListener = null; }; },
    windowTarget, documentTarget, setTimeout, clearTimeout, () => calls.push(['discardScroll', null]),
  );
  return { calls, sessionIdentityRef, get checkCalls() { return checkCalls; },
    logout: () => logoutListener?.(), invalidate: () => invalidationListener?.(),
    focus: () => windowTarget.dispatchEvent(new Event('focus')),
    cleanup: () => cleanup?.(), get listenersActive() { return Boolean(logoutListener && invalidationListener); } };
}

test('confirmed cross-tab logout clears Student and Super Admin locally after authoritative rejection', async () => {
  for (const role of ['student', 'super_admin']) {
    const h = verificationHarness({ ...user, role }, async () => ({ status: 'anonymous' }), async () => ({ status: 'anonymous' }));
    h.logout();
    h.invalidate();
    await new Promise(setImmediate);
    assert.equal(h.checkCalls, 1, 'concurrent hints share one verification');
    assert.deepEqual(h.calls.filter(([name]) => name === 'user'), [['user', null]]);
    assert.deepEqual(h.calls.filter(([name]) => name === 'invalidate'), [['invalidate', null]]);
    assert.equal(h.calls.some(([name, value]) => name === 'session' && value === null), true);
    h.cleanup();
    assert.equal(h.listenersActive, false);
  }
});

test('a delayed logout hint preserves a newer verified account and ignores stale verification', async () => {
  const newer = { ...user, id: 'u2', username: 'other', role: 'super_admin' };
  const h = verificationHarness(user, async () => session(newer), async () => ({ status: 'anonymous' }));
  h.logout();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls.filter(([name]) => name === 'user'), [['user', newer]]);
  assert.equal(h.calls.some(([name]) => name === 'invalidate'), false);
  h.cleanup();

  const pending = deferred<unknown>();
  const stale = verificationHarness(user, () => pending.promise, async () => ({ status: 'anonymous' }));
  stale.logout();
  stale.sessionIdentityRef.current++;
  pending.resolve({ status: 'anonymous' });
  await new Promise(setImmediate);
  assert.deepEqual(stale.calls, []);
  stale.cleanup();
});

test('switching to a different student starts at the top', async () => {
  const other = { ...user, id: 'u2', username: 'other' };
  const h = verificationHarness(user, async () => session(other), async () => ({ status: 'anonymous' }));
  h.focus();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls.filter(([name]) => name === 'scroll'), [['scroll', 0]]);
  h.cleanup();
});

test('temporary verification failure preserves the mounted session and focus offers bounded recovery', async () => {
  let available = false;
  const h = verificationHarness(user, async () => available ? { status: 'anonymous' } : { status: 'unavailable' }, async () => ({ status: 'anonymous' }));
  h.logout();
  await new Promise(setImmediate);
  assert.equal(h.calls.length, 0);
  available = true;
  h.focus();
  await new Promise(setImmediate);
  assert.deepEqual(h.calls.filter(([name]) => name === 'user'), [['user', null]]);
  h.cleanup();
});

test('recoverable expiry refreshes and rechecks the current session before keeping protected UI', async () => {
  let checks = 0;
  const h = verificationHarness(user,
    async () => ++checks === 1 ? { status: 'anonymous' } : session(user),
    async () => ({ status: 'authenticated', user, token: 'renewed', csrfToken: 'csrf' }));
  h.invalidate();
  await new Promise(setImmediate);
  assert.equal(h.checkCalls, 2);
  assert.deepEqual(h.calls.filter(([name]) => name === 'user'), [['user', user]]);
  assert.equal(h.calls.some(([name]) => name === 'invalidate'), false);
  h.cleanup();
});

test('both existing loading conditions use the accessible splash without adding an auth request', () => {
  const splashCode = transformSync(
    `${extract(/function DashboardLoadingFallback\(\) \{[\s\S]*?\n\}/)}\nreturn DashboardLoadingFallback;`,
    { loader: 'tsx', target: 'es2022' },
  ).code;
  const createFallback = new Function('React', 'useState', 'puzzleSplash', splashCode) as
    (react: typeof React, state: (initial: boolean) => [boolean, (value: boolean) => void], image: string) => () => React.ReactElement;
  const renderFallback = (failed: boolean) => {
    const Fallback = createFallback(React, () => [failed, () => {}], '/puzzle-splash-no-dots.webp');
    return renderToStaticMarkup(React.createElement(Fallback));
  };
  const image = renderFallback(false);
  assert.match(image, /role="status"/);
  assert.match(image, /aria-label="Loading workspace"/);
  assert.match(image, /src="\/puzzle-splash-no-dots.webp"/);
  assert.match(image, /alt=""/);
  assert.equal(image.match(/class="puzzle-splash__dot"/g)?.length, 3);
  assert.match(image, /class="puzzle-splash__dots" aria-hidden="true"/);
  assert.doesNotMatch(image, /Loading workspace\.\.\./);
  const failedImage = renderFallback(true);
  assert.match(failedImage, /Loading workspace\.\.\./);
  assert.doesNotMatch(failedImage, /<img/);
  assert.doesNotMatch(failedImage, /class="puzzle-splash__dot"/);
  assert.equal(source.match(/<DashboardLoadingFallback\s*\/>/g)?.length, 2);
  assert.match(source, /if \(isSessionChecking && !currentUser\)/);
  assert.match(styles, /prefers-reduced-motion: reduce/);
  assert.match(styles, /animation: puzzle-splash-dot 1s ease-in-out infinite/);
  assert.match(styles, /\.puzzle-splash__dot \{ animation: none; opacity: 1; \}/);
  assert.doesNotMatch(splashCode, /fetch\(|setTimeout\(|setInterval\(/);
});
