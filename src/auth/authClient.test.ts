import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticatedFetch, createAuthClient, getAuthenticatedSessionKey, hasAuthenticatedSession, publishConfirmedLogout, setAuthenticatedSession, subscribeConfirmedLogout, subscribePossibleSessionInvalidation } from './authClient.ts';

function replaceGlobal(name: string, value: unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => original
    ? Object.defineProperty(globalThis, name, original)
    : Reflect.deleteProperty(globalThis, name);
}

function accessToken(userId = 'u', sid = 'session'): string {
  return `header.${Buffer.from(JSON.stringify({ userId, sid })).toString('base64url')}.signature`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test('authentication transition cancels a stalled guarded refresh and releases waiting callers', async () => {
  for (const mode of ['fetch', 'body', 'lock'] as const) {
    let requestSignal: AbortSignal | undefined;
    const client = createAuthClient({
      locks: mode === 'lock' ? { request: () => new Promise<never>(() => {}) } : null,
      fetcher: (_url, init) => {
        requestSignal = init?.signal as AbortSignal | undefined;
        return mode === 'body'
          ? Promise.resolve({ ok: true, status: 200, json: () => new Promise<never>(() => {}) } as unknown as Response)
          : new Promise<Response>(() => {});
      },
    });
    const refresh = client.refresh();
    await Promise.resolve();
    const transition = client.beginTransition();
    await Promise.race([transition, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${mode} transition stuck`)), 250))]);
    const outcome = await refresh;
    assert.ok(outcome.status === 'stale' || outcome.status === 'unavailable');
    if (mode !== 'lock') assert.equal(requestSignal?.aborted, true);
  }
});

function fixture() {
  let access = false;
  let refreshVersion = 1;
  let refreshCalls = 0;
  let meCalls = 0;
  let rejectRefresh = false;
  let failNetwork = false;
  const user = { id: 'u', username: 'user', role: 'student', mustChangePassword: false };
  const fetcher = async (url: string): Promise<Response> => {
    if (failNetwork) throw new Error('network');
    if (url === '/api/auth/me') {
      meCalls++;
      return new Response(access ? JSON.stringify(user) : '', { status: access ? 200 : 401 });
    }
    refreshCalls++;
    if (rejectRefresh || refreshVersion !== 1) return new Response('', { status: 401 });
    refreshVersion++;
    access = true;
    return new Response(JSON.stringify({ user, token: 'mock', csrfToken: 'mock' }), { status: 200 });
  };
  return { fetcher, user, get refreshCalls() { return refreshCalls; }, get meCalls() { return meCalls; }, expire() { access = false; }, reject() { rejectRefresh = true; }, network(value: boolean) { failNetwork = value; }, login() { access = true; } };
}

test('StrictMode double initialization shares one request and refresh', async () => {
  const f = fixture();
  const client = createAuthClient({ fetcher: f.fetcher, locks: null });
  const [a, b] = await Promise.all([client.initialize(), client.initialize()]);
  assert.equal(a.status, 'authenticated');
  assert.equal(b.status, 'authenticated');
  assert.equal(f.meCalls, 1);
  assert.equal(f.refreshCalls, 1);
});

test('concurrent refresh callers share one rotation', async () => {
  const f = fixture();
  const client = createAuthClient({ fetcher: f.fetcher });
  const [a, b] = await Promise.all([client.refresh(), client.refresh()]);
  assert.equal(a.status, 'authenticated');
  assert.equal(b.status, 'authenticated');
  assert.equal(f.refreshCalls, 1);
});

test('tabs sharing cookies serialize refresh with Web Locks', async () => {
  const f = fixture();
  let tail = Promise.resolve();
  const locks = { request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
    const next = tail.then(callback);
    tail = next.then(() => undefined, () => undefined);
    return next;
  } };
  const tabA = createAuthClient({ fetcher: f.fetcher, locks });
  const tabB = createAuthClient({ fetcher: f.fetcher, locks });
  const [a, b] = await Promise.all([tabA.initialize(), tabB.initialize()]);
  assert.equal(a.status, 'authenticated');
  assert.equal(b.status, 'authenticated');
  assert.equal(f.refreshCalls, 1);
});

test('unsupported lock API recovers from a stale rejection after another tab succeeds', async () => {
  const f = fixture();
  const tabA = createAuthClient({ fetcher: f.fetcher, locks: null });
  const tabB = createAuthClient({ fetcher: f.fetcher, locks: null });
  const [a, b] = await Promise.all([tabA.refresh(), tabB.refresh()]);
  assert.equal(a.status, 'authenticated');
  assert.equal(b.status, 'authenticated');
});

test('a rejected refresh rechecks a session another tab restored', async () => {
  const f = fixture();
  f.reject();
  const client = createAuthClient({ fetcher: async (url) => { if (url === '/api/auth/refresh') f.login(); return f.fetcher(url); } });
  assert.equal((await client.refresh()).status, 'authenticated');
});

test('genuine replay and invalid session remain anonymous', async () => {
  const f = fixture();
  f.reject();
  const client = createAuthClient({ fetcher: f.fetcher });
  assert.equal((await client.refresh()).status, 'anonymous');
  assert.equal(f.refreshCalls, 1);
});

test('network failure is bounded and a later attempt can succeed', async () => {
  const f = fixture();
  f.network(true);
  const client = createAuthClient({ fetcher: f.fetcher });
  assert.equal((await client.initialize()).status, 'unavailable');
  f.network(false);
  assert.equal((await client.initialize()).status, 'authenticated');
});

test('logout invalidates pending initialization and waits for refresh', async () => {
  const pending = deferred<Response>();
  let logoutStarted = false;
  const client = createAuthClient({ fetcher: async (url) => url === '/api/auth/me' ? new Response('', { status: 401 }) : pending.promise });
  const initialization = client.initialize();
  await Promise.resolve();
  const transition = client.beginTransition().then(() => { logoutStarted = true; });
  assert.equal(logoutStarted, false);
  pending.resolve(new Response(JSON.stringify({ user: { id: 'u', username: 'x', role: 'student', mustChangePassword: false } }), { status: 200 }));
  await transition;
  assert.equal((await initialization).status, 'stale');
});

test('login invalidates an older initialization result', async () => {
  const pending = deferred<Response>();
  const client = createAuthClient({ fetcher: async () => pending.promise });
  const initialization = client.initialize();
  const transition = client.beginTransition();
  pending.resolve(new Response('', { status: 401 }));
  await transition;
  assert.equal((await initialization).status, 'stale');
});

test('normal login and logout transitions preserve current session state', async () => {
  let signedIn = false;
  const user = { id: 'u', username: 'user', role: 'student', mustChangePassword: false, token: 'mock', csrfToken: 'mock' };
  const client = createAuthClient({
    locks: null,
    pause: async () => {},
    fetcher: async (url) => url === '/api/auth/me'
      ? new Response(signedIn ? JSON.stringify(user) : '', { status: signedIn ? 200 : 401 })
      : new Response('', { status: 401 }),
  });
  await client.beginTransition();
  signedIn = true;
  const afterLogin = await client.initialize();
  assert.equal(afterLogin.status, 'authenticated');
  if (afterLogin.status === 'authenticated') assert.equal(afterLogin.token, 'mock');
  await client.beginTransition();
  signedIn = false;
  assert.equal((await client.initialize()).status, 'anonymous');
});

test('confirmed logout reaches BroadcastChannel subscribers once with an opaque event', () => {
  class Channel {
    static peers = new Set<Channel>();
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor() { Channel.peers.add(this); }
    postMessage(data: unknown) { for (const peer of Channel.peers) if (peer !== this) peer.onmessage?.({ data }); }
    close() { Channel.peers.delete(this); }
  }
  const writes: string[] = [];
  const restoreChannel = replaceGlobal('BroadcastChannel', Channel);
  const restoreWindow = replaceGlobal('window', new EventTarget());
  const restoreStorage = replaceGlobal('localStorage', { setItem(_key: string, value: string) { writes.push(value); } });
  try {
    let received = 0;
    const cleanup = subscribeConfirmedLogout(() => { received++; });
    publishConfirmedLogout();
    assert.equal(received, 1);
    assert.deepEqual(Object.keys(JSON.parse(writes[0])).sort(), ['id', 'type']);
    const event = new Event('storage');
    Object.assign(event, { key: 'puzzles_confirmed_logout', newValue: writes[0] });
    window.dispatchEvent(event);
    assert.equal(received, 1, 'BroadcastChannel and storage delivery must deduplicate');
    cleanup();
    publishConfirmedLogout();
    assert.equal(received, 1, 'cleanup removes the channel and storage listener');
    assert.equal(Channel.peers.size, 0);
  } finally { restoreStorage(); restoreWindow(); restoreChannel(); }
});

test('storage fallback works when BroadcastChannel is unavailable and ignores malformed events', () => {
  const restoreChannel = replaceGlobal('BroadcastChannel', class { constructor() { throw new Error('unavailable'); } });
  const restoreWindow = replaceGlobal('window', new EventTarget());
  const writes: string[] = [];
  const restoreStorage = replaceGlobal('localStorage', { setItem(_key: string, value: string) { writes.push(value); } });
  try {
    let received = 0;
    const cleanup = subscribeConfirmedLogout(() => { received++; });
    publishConfirmedLogout();
    const event = new Event('storage');
    Object.assign(event, { key: 'puzzles_confirmed_logout', newValue: writes[0] });
    window.dispatchEvent(event);
    window.dispatchEvent(event);
    const malformed = new Event('storage');
    Object.assign(malformed, { key: 'puzzles_confirmed_logout', newValue: '{bad' });
    window.dispatchEvent(malformed);
    assert.equal(received, 1);
    cleanup();
  } finally { restoreStorage(); restoreWindow(); restoreChannel(); }
});

test('restricted storage does not prevent confirmed logout publication', () => {
  let posted: unknown = null;
  const restoreChannel = replaceGlobal('BroadcastChannel', class {
    postMessage(value: unknown) { posted = value; }
    close() {}
  });
  const restoreStorage = replaceGlobal('localStorage', { setItem() { throw new Error('blocked'); } });
  try {
    assert.doesNotThrow(publishConfirmedLogout);
    assert.deepEqual(Object.keys(posted as object).sort(), ['id', 'type']);
  } finally { restoreStorage(); restoreChannel(); }
});

test('session key changes for another account or session, and token expiry refreshes without invalidation', async () => {
  const original = accessToken();
  const refreshed = accessToken('u', 'session');
  assert.notEqual(getAuthenticatedSessionKey('u', original), getAuthenticatedSessionKey('other', original));
  assert.notEqual(getAuthenticatedSessionKey('u', original), getAuthenticatedSessionKey('u', accessToken('u', 'new')));
  let calls = 0;
  const restoreFetch = replaceGlobal('fetch', async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/api/auth/me') return new Response('', { status: 401 });
    if (path === '/api/auth/refresh') return Response.json({ user: { id: 'u', username: 'user', role: 'student', mustChangePassword: false }, token: refreshed, csrfToken: 'csrf' });
    calls++;
    return calls === 1 ? Response.json({ code: 'ACCESS_TOKEN_EXPIRED' }, { status: 401 }) : Response.json({ ok: true });
  });
  let invalidations = 0;
  const cleanup = subscribePossibleSessionInvalidation(() => { invalidations++; });
  try {
    setAuthenticatedSession('u', original);
    assert.equal((await authenticatedFetch('/api/student/tests')).status, 200);
    assert.equal(calls, 2);
    assert.equal(invalidations, 0);
  } finally { setAuthenticatedSession(null); cleanup(); restoreFetch(); }
});

test('definitive 401 requests verification while 403, 429, 503, aborts and stale responses do not', async () => {
  let status = 401;
  const pending = deferred<Response>();
  let delayed = false;
  const restoreFetch = replaceGlobal('fetch', async () => delayed ? pending.promise : new Response('', { status }));
  let invalidations = 0;
  const cleanup = subscribePossibleSessionInvalidation(() => { invalidations++; });
  try {
    setAuthenticatedSession('u', accessToken());
    for (status of [403, 429, 503]) await authenticatedFetch('/api/student/tests');
    assert.equal(invalidations, 0);
    status = 401;
    await authenticatedFetch('/api/student/tests');
    assert.equal(invalidations, 1);
    const controller = new AbortController();
    controller.abort();
    await authenticatedFetch('/api/student/tests', { signal: controller.signal });
    assert.equal(invalidations, 1);
    delayed = true;
    const stale = authenticatedFetch('/api/student/tests');
    setAuthenticatedSession(null);
    pending.resolve(new Response('', { status: 401 }));
    await stale;
    assert.equal(invalidations, 1);
  } finally { setAuthenticatedSession(null); cleanup(); restoreFetch(); }
});

test('definitive refresh rejection requests verification; network failure does not', async () => {
  let failNetwork = false;
  const restoreFetch = replaceGlobal('fetch', async (input: RequestInfo | URL) => {
    if (failNetwork) throw new Error('network');
    const path = String(input);
    return path === '/api/student/tests'
      ? Response.json({ code: 'ACCESS_TOKEN_EXPIRED' }, { status: 401 })
      : new Response('', { status: 401 });
  });
  let invalidations = 0;
  const cleanup = subscribePossibleSessionInvalidation(() => { invalidations++; });
  try {
    setAuthenticatedSession('u', accessToken());
    await authenticatedFetch('/api/student/tests');
    assert.equal(invalidations, 1);
    failNetwork = true;
    await assert.rejects(authenticatedFetch('/api/student/tests'), /network/);
    assert.equal(invalidations, 1);
  } finally { setAuthenticatedSession(null); cleanup(); restoreFetch(); }
});

test('a definitive 401 waits for session reconciliation before reaching the assessment loader', async () => {
  const gate = deferred<void>();
  const restoreFetch = replaceGlobal('fetch', async () => new Response('', { status: 401 }));
  const cleanup = subscribePossibleSessionInvalidation(async () => {
    await gate.promise;
    setAuthenticatedSession(null);
  });
  try {
    setAuthenticatedSession('u', accessToken());
    let settled = false;
    const request = authenticatedFetch('/api/student/tests').then((response) => { settled = true; return response; });
    await new Promise(setImmediate);
    assert.equal(settled, false);
    gate.resolve();
    assert.equal((await request).status, 401);
    assert.equal(hasAuthenticatedSession(), false);
  } finally { setAuthenticatedSession(null); cleanup(); restoreFetch(); }
});
