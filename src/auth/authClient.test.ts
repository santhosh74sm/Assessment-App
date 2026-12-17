import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthClient } from './authClient.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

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
