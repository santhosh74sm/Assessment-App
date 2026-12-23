import '../testRuntime.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { AuthSessionModel, SchoolModel, UserModel } from '../../database/models.ts';
import { authenticate, generateAccessToken, generateRefreshToken, getJwtSecret } from './auth.ts';
import { createAuthenticationRouter } from '../routes/auth.ts';
import { sharedStore } from '../services/sharedStore.ts';
import { createSchoolsStudentsRouter } from '../routes/schoolsStudents.ts';
import { apiIngressRateLimiter, generateSecureTemporaryPassword, loginRateLimiter } from '../routes/support.ts';
import { createRateLimiter } from './rateLimiter.ts';
import { PASSWORD_MAX_BYTES_ERROR, PASSWORD_MIN_LENGTH_ERROR, validatePassword } from '../../shared/passwordPolicy.ts';

async function withServer<T>(app: express.Express, run: (url: string) => Promise<T>): Promise<T> {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No test server address');
  try { return await run(`http://127.0.0.1:${addr.port}`); } finally { server.close(); await once(server, 'close'); }
}

function replace(target: any, key: string, value: any, restores: Array<() => void>) {
  const prior = target[key];
  target[key] = value;
  restores.push(() => { target[key] = prior; });
}

test('login failure buckets follow canonical accounts, not a shared IP or identifier spelling', async () => {
  const restores: Array<() => void> = [];
  const student = { _id: new mongoose.Types.ObjectId(), username: 'Student-1', uniqueStudentId: 'S-1', role: 'student', passwordHash: await bcrypt.hash('correct', 4), tokenVersion: 0, mustChangePassword: false };
  const admin = { ...student, _id: new mongoose.Types.ObjectId(), username: 'admin', uniqueStudentId: undefined, role: 'super_admin' };
  let now = Date.now();
  replace(Date, 'now', () => now, restores);
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findOne', async (query: any) => {
    const value = query.$or[0].username.$regex.source.slice(1, -1).toLowerCase();
    return ['student-1', 's-1'].includes(value) ? student : value === 'admin' ? admin : null;
  }, restores);
  replace(AuthSessionModel, 'create', async () => ({ _id: 'session' }), restores);
  const app = express();
  app.use(express.json());
  app.use(createAuthenticationRouter({ parseJson1MiB: (_req, _res, next) => next(), loginRateLimiter: (_req, _res, next) => next(), refreshRateLimiter: (_req, _res, next) => next(), forgotPasswordRateLimiter: (_req, _res, next) => next(), escapeRegExp: (value) => value }));
  try {
    await withServer(app, async (url) => {
      const login = (username: string, password: string) => fetch(`${url}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ username, password }) });
      for (const name of [' student-1 ', 'STUDENT-1', 's-1', 'S-1', 'Student-1']) assert.equal((await login(name, 'wrong')).status, 401);
      const blocked = await login('S-1', 'wrong');
      assert.equal(blocked.status, 429);
      assert.equal(Number(blocked.headers.get('retry-after')), 900);
      assert.equal(((await blocked.json()) as any).retryAfterSeconds, 900);
      assert.equal((await login('admin', 'correct')).status, 200);
      assert.equal((await login('nobody', 'wrong')).status, 401);
      now += 900_001;
      assert.equal((await login('Student-1', 'wrong')).status, 401);
    });
  } finally { for (const restore of restores.reverse()) restore(); }
});

test('school-size shared IP passes login network guards; excess traffic is rejected', async () => {
  const restores: Array<() => void> = [];
  const counts = new Map<string, number>();
  replace(sharedStore, 'checkRateLimit', async (key: string, max: number, windowMs: number) => {
    assert.ok(windowMs === 60_000 || windowMs === 900_000);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return { allowed: count <= max, count, retryAfterSeconds: Math.ceil(windowMs / 1000) };
  }, restores);
  const request = () => new Promise<{ allowed: boolean; status?: number; retry?: string }>((resolve, reject) => {
    const headers = new Map<string, string>();
    const res: any = {
      setHeader(name: string, value: string) { headers.set(name, value); },
      status(code: number) { this.statusCode = code; return this; },
      json() { resolve({ allowed: false, status: this.statusCode, retry: headers.get('Retry-After') }); return this; },
    };
    void loginRateLimiter({ ip: '192.0.2.1', socket: { remoteAddress: '192.0.2.1' } } as any, res, (err: unknown) => err ? reject(err) : resolve({ allowed: true }));
  });
  try {
    for (let i = 0; i < 300; i++) assert.equal((await request()).allowed, true);
    for (let i = 300; i < 1200; i++) assert.equal((await request()).allowed, true);
    assert.deepEqual(await request(), { allowed: false, status: 429, retry: '60' });
    assert.equal(counts.get('login_sustained:192.0.2.1'), 1200);
  } finally { for (const restore of restores.reverse()) restore(); }
});

test('general API ingress admits school initial load and rejects request 3001 with retry metadata', async () => {
  const restores: Array<() => void> = [];
  let count = 0;
  replace(sharedStore, 'checkRateLimit', async (key: string, max: number, windowMs: number) => {
    assert.equal(key, 'api_ingress:192.0.2.1');
    assert.equal(max, 3000);
    assert.equal(windowMs, 60_000);
    return { allowed: ++count <= max, count, retryAfterSeconds: 42 };
  }, restores);
  const request = () => new Promise<{ allowed: boolean; status?: number; retry?: string; seconds?: number }>((resolve, reject) => {
    const headers = new Map<string, string>();
    const res: any = {
      setHeader(name: string, value: string) { headers.set(name, value); },
      status(code: number) { this.statusCode = code; return this; },
      json(body: any) { resolve({ allowed: false, status: this.statusCode, retry: headers.get('Retry-After'), seconds: body.retryAfterSeconds }); return this; },
    };
    void apiIngressRateLimiter({ ip: '192.0.2.1', socket: { remoteAddress: '192.0.2.1' } } as any, res, (err: unknown) => err ? reject(err) : resolve({ allowed: true }));
  });
  try {
    for (let i = 0; i < 3000; i++) assert.equal((await request()).allowed, true);
    assert.deepEqual(await request(), { allowed: false, status: 429, retry: '42', seconds: 42 });
  } finally { for (const restore of restores.reverse()) restore(); }
});

test('atomic memory login reservations bound parallel guesses and finalize once', async () => {
  const account = `parallel-${new mongoose.Types.ObjectId()}`;
  const pair = `${account}:ip`;
  const admissions = await Promise.all(Array.from({ length: 8 }, (_, i) => sharedStore.reserveLoginAttempt(account, pair, `parallel-${i}`)));
  assert.equal(admissions.filter((entry) => entry.allowed).length, 6);
  assert.equal(admissions.filter((entry) => !entry.allowed).length, 2);
  const admitted = admissions.filter((entry): entry is Extract<typeof entry, { allowed: true }> => entry.allowed);
  const results = await Promise.all(admitted.map((entry) => sharedStore.finalizeLoginAttempt(entry.reservation, 'failure')));
  assert.deepEqual(results.map((entry) => entry.pairCount).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.equal((await sharedStore.finalizeLoginAttempt(admitted[0].reservation, 'failure')).finalized, false);
  assert.equal((await sharedStore.reserveLoginAttempt(account, pair, 'extra')).allowed, false);
  const other = await sharedStore.reserveLoginAttempt(`${account}:other`, `${pair}:other`, 'other');
  assert.equal(other.allowed, true);
  if (other.allowed) {
    assert.equal((await sharedStore.finalizeLoginAttempt(other.reservation, 'release')).finalized, true);
    assert.equal((await sharedStore.finalizeLoginAttempt(other.reservation, 'release')).finalized, false);
  }
});

test('distributed-risk memory policy grants one restricted trial per thirty-second slot', async () => {
  const account = `risk-${new mongoose.Types.ObjectId()}`;
  for (let i = 0; i < 30; i++) {
    const admission = await sharedStore.reserveLoginAttempt(account, `${account}:ip:${i}`, `risk-${i}`);
    assert.equal(admission.allowed, true);
    if (admission.allowed) assert.equal((await sharedStore.finalizeLoginAttempt(admission.reservation, 'failure')).finalized, true);
  }
  const trials = await Promise.all(Array.from({ length: 4 }, (_, i) => sharedStore.reserveLoginAttempt(account, `${account}:new:${i}`, `trial-${i}`)));
  assert.equal(trials.filter((entry) => entry.allowed).length, 1);
  assert.equal(trials.filter((entry) => !entry.allowed).length, 3);
  const permitted = trials.find((entry): entry is Extract<typeof entry, { allowed: true }> => entry.allowed);
  if (permitted) assert.equal((await sharedStore.finalizeLoginAttempt(permitted.reservation, 'release')).finalized, true);
});

test('production login admission fails closed without Redis while general limiter remains available', async () => {
  const prior = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await assert.rejects(sharedStore.reserveLoginAttempt('production-test', 'production-test:ip', 'production-test'), /LOGIN_SECURITY_STORE_UNAVAILABLE/);
    const general = await sharedStore.checkRateLimit(`general-test:${new mongoose.Types.ObjectId()}`, 1, 1000);
    assert.equal(general.allowed, true);
  } finally {
    if (prior === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prior;
  }
});

test('expired and duplicate reservations cannot complete authentication accounting', async () => {
  const restores: Array<() => void> = [];
  let now = Date.now();
  replace(Date, 'now', () => now, restores);
  const account = `expiry-${new mongoose.Types.ObjectId()}`;
  try {
    const old = await sharedStore.reserveLoginAttempt(account, `${account}:ip`, 'abandoned');
    assert.equal(old.allowed, true);
    now += 120_001;
    if (old.allowed) assert.equal((await sharedStore.finalizeLoginAttempt(old.reservation, 'release')).finalized, false);
    const fresh = await sharedStore.reserveLoginAttempt(account, `${account}:ip`, 'fresh');
    assert.equal(fresh.allowed, true);
    if (fresh.allowed) {
      assert.equal((await sharedStore.finalizeLoginAttempt(fresh.reservation, 'failure')).pairCount, 1);
      assert.equal((await sharedStore.finalizeLoginAttempt(fresh.reservation, 'failure')).finalized, false);
    }
  } finally { for (const restore of restores.reverse()) restore(); }
});

test('production login never creates a session when Redis security admission is unavailable', async () => {
  const restores: Array<() => void> = [];
  const prior = process.env.NODE_ENV;
  let sessions = 0;
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findOne', async () => ({ _id: new mongoose.Types.ObjectId(), username: 'ready', role: 'student', passwordHash: await bcrypt.hash('correct', 4) }), restores);
  replace(AuthSessionModel, 'create', async () => { sessions++; return {}; }, restores);
  const app = express();
  app.use(express.json());
  app.use(createAuthenticationRouter({ parseJson1MiB: (_req, _res, next) => next(), loginRateLimiter: (_req, _res, next) => next(), refreshRateLimiter: (_req, _res, next) => next(), forgotPasswordRateLimiter: (_req, _res, next) => next(), escapeRegExp: (value) => value }));
  process.env.NODE_ENV = 'production';
  try {
    await withServer(app, async (url) => {
      const response = await fetch(`${url}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ready', password: 'correct' }) });
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(sessions, 0);
    });
  } finally {
    if (prior === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prior;
    for (const restore of restores.reverse()) restore();
  }
});

test('mocked Redis login reservation stays on Redis and fails closed on uncertain finalization', async () => {
  const restores: Array<() => void> = [];
  const calls: Array<{ count: number; keys: string[] }> = [];
  let failFinalize = false;
  replace(sharedStore, 'isRedisActive', () => true, restores);
  replace(sharedStore as any, 'redisClient', {
    status: 'ready',
    async eval(_script: string, count: number, ...args: string[]) {
      calls.push({ count, keys: args.slice(0, count) });
      if (count === 4 && failFinalize) throw new Error('uncertain write');
      return count === 5 ? [1, 0] : [1, 0, 0];
    },
  }, restores);
  try {
    const admission = await sharedStore.reserveLoginAttempt('mock-account', 'mock-pair', 'mock-token');
    assert.equal(admission.allowed, true);
    if (admission.allowed) {
      assert.equal(admission.reservation.backend, 'redis');
      assert.equal(calls[0].count, 5);
      failFinalize = true;
      await assert.rejects(sharedStore.finalizeLoginAttempt(admission.reservation, 'release'), /LOGIN_SECURITY_STORE_UNAVAILABLE/);
      failFinalize = false;
      assert.equal((await sharedStore.finalizeLoginAttempt(admission.reservation, 'release')).finalized, true);
    }
  } finally { for (const restore of restores.reverse()) restore(); }
});

test('uncertain successful-password reconciliation never issues a session', async () => {
  const restores: Array<() => void> = [];
  let sessions = 0;
  const user = { _id: new mongoose.Types.ObjectId(), username: 'verified', role: 'student', passwordHash: await bcrypt.hash('correct', 4), tokenVersion: 0, mustChangePassword: false };
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findOne', async () => user, restores);
  replace(AuthSessionModel, 'create', async () => { sessions++; return {}; }, restores);
  replace(sharedStore, 'reserveLoginAttempt', async (accountKey: string, pairKey: string, token: string) => ({ allowed: true, reservation: { backend: 'redis', accountKey, pairKey, token } }), restores);
  replace(sharedStore, 'finalizeLoginAttempt', async () => { throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE'); }, restores);
  const app = express();
  app.use(express.json());
  app.use(createAuthenticationRouter({ parseJson1MiB: (_req, _res, next) => next(), loginRateLimiter: (_req, _res, next) => next(), refreshRateLimiter: (_req, _res, next) => next(), forgotPasswordRateLimiter: (_req, _res, next) => next(), escapeRegExp: (value) => value }));
  try {
    await withServer(app, async (url) => {
      const response = await fetch(`${url}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'verified', password: 'correct' }) });
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(sessions, 0);
    });
  } finally { for (const restore of restores.reverse()) restore(); }
});

test('limiter uses Express trusted IP and ignores untrusted forwarded headers', async () => {
  const restores: Array<() => void> = [];
  const keys: string[] = [];
  replace(sharedStore, 'checkRateLimit', async (key: string) => {
    keys.push(key);
    return { allowed: true, count: 1, retryAfterSeconds: 60 };
  }, restores);
  const makeApp = (trustProxy: boolean) => {
    const app = express();
    app.set('trust proxy', trustProxy);
    app.get('/limit', createRateLimiter({ prefix: 'proxy-test', max: 10, windowMs: 60_000 }), (_req, res) => res.sendStatus(204));
    return app;
  };
  try {
    await withServer(makeApp(false), async (url) => assert.equal((await fetch(`${url}/limit`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 204));
    await withServer(makeApp(true), async (url) => assert.equal((await fetch(`${url}/limit`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 204));
    assert.equal(keys.length, 2);
    assert.notEqual(keys[0], 'proxy-test:203.0.113.9');
    assert.equal(keys[1], 'proxy-test:203.0.113.9');
  } finally { for (const restore of restores.reverse()) restore(); }
});

async function withAuthStubs<T>(currentRole: string, run: (url: string, userId: string) => Promise<T>) {
  const restores: Array<() => void> = [];
  const userId = new mongoose.Types.ObjectId().toString();
  const user = { _id: new mongoose.Types.ObjectId(userId), username: 'role-test', role: currentRole, tokenVersion: 0, mustChangePassword: false, passwordHash: await bcrypt.hash('test-password', 4) };
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findById', (id: string) => {
    assert.equal(String(id), userId);
    const query: any = { select() { return query; }, lean: async () => user, then(resolve: (value: typeof user) => void) { resolve(user); } };
    return query;
  }, restores);
  replace(UserModel, 'findOne', async () => user, restores);
  replace(AuthSessionModel, 'findOne', () => {
    const query: any = { select() { return query; }, lean: async () => ({ _id: 'active-session' }) };
    return query;
  }, restores);
  replace(AuthSessionModel, 'findOneAndUpdate', async () => ({ _id: 'active-session' }), restores);
  const app = express();
  app.use(express.json());
  app.get('/protected', authenticate, (req, res) => res.json({ role: req.user?.role }));
  app.use(createAuthenticationRouter({
    parseJson1MiB: (_req, _res, next) => next(),
    loginRateLimiter: (_req, _res, next) => next(), refreshRateLimiter: (_req, _res, next) => next(),
    forgotPasswordRateLimiter: (_req, _res, next) => next(), escapeRegExp: (s) => s,
  }));
  try { return await withServer(app, (url) => run(url, userId)); }
  finally { for (const restore of restores.reverse()) restore(); }
}

test('stale Super Admin access token is rejected after database role changes', async () => {
  await withAuthStubs('student', async (url, userId) => {
    const token = generateAccessToken({ userId, sid: 'sid', username: 'role-test', role: 'super_admin' }).token;
    const response = await fetch(`${url}/protected`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 401);
  });
});

test('matching database and token roles retain authorized access for supported roles', async () => {
  for (const role of ['super_admin', 'student'] as const) {
    await withAuthStubs(role, async (url, userId) => {
      const token = generateAccessToken({ userId, sid: 'sid', username: 'role-test', role }).token;
      const response = await fetch(`${url}/protected`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).role, role);
    });
  }
});

test('refresh issues database role when presented refresh token has stale admin role', async () => {
  await withAuthStubs('student', async (url, userId) => {
    const refresh = generateRefreshToken({ userId, sid: 'sid-refresh', username: 'role-test', role: 'super_admin' });
    const response = await fetch(`${url}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: refresh.token }) });
    assert.equal(response.status, 200);
    const data = await response.json() as any;
    assert.equal(data.user.role, 'student');
    assert.equal((jwt.decode(data.token) as any).role, 'student');
    assert.equal((jwt.decode(data.token) as any).userId, userId);
  });
});

test('unsupported legacy role cannot use protected requests, login, or refresh', async () => {
  await withAuthStubs('school_admin', async (url, userId) => {
    const legacyIdentity = { userId, sid: 'legacy-sid', username: 'role-test', role: 'school_admin', tokenVersion: 0 };
    const access = jwt.sign({ ...legacyIdentity, type: 'access' }, getJwtSecret());
    const protectedResponse = await fetch(`${url}/protected`, { headers: { authorization: `Bearer ${access}` } });
    assert.equal(protectedResponse.status, 401);

    const loginResponse = await fetch(`${url}/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'role-test', password: 'test-password' }),
    });
    assert.equal(loginResponse.status, 401);

    const refresh = jwt.sign({ ...legacyIdentity, type: 'refresh', jti: 'legacy-jti' }, getJwtSecret());
    const refreshResponse = await fetch(`${url}/auth/refresh`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: refresh }),
    });
    assert.equal(refreshResponse.status, 401);
  });
});

test('obsolete public setup endpoints are no longer accessible', async () => {
  await withAuthStubs('super_admin', async (url) => {
    const statusRes = await fetch(`${url}/auth/setup-status`);
    assert.equal(statusRes.status, 404);

    const setupRes = await fetch(`${url}/auth/setup-first-admin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'attacker', password: 'password123' }),
    });
    assert.equal(setupRes.status, 404);
  });
});

test('change-password enforces AUTH-03 without trimming or complexity rules and preserves exact value', async () => {
  const restores: Array<() => void> = [];
  const userId = new mongoose.Types.ObjectId().toString();
  let savedHash = await bcrypt.hash('current-pass', 4);
  let saves = 0;
  let sessionsCreated = 0;
  let sessionsRevoked = 0;
  const user: any = {
    _id: new mongoose.Types.ObjectId(userId),
    username: 'policy-user',
    role: 'student',
    tokenVersion: 0,
    mustChangePassword: true,
    get passwordHash() { return savedHash; },
    set passwordHash(val: string) { savedHash = val; },
    async save() { saves++; },
  };
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(mongoose, 'startSession', async () => ({
    withTransaction: async (work: () => Promise<unknown>) => work(),
    endSession: async () => {},
  }), restores);
  replace(UserModel, 'findById', () => {
    const q: any = { select() { return q; }, session() { return q; }, lean: async () => user, then(resolve: (value: any) => void) { resolve(user); } };
    return q;
  }, restores);
  replace(AuthSessionModel, 'findOne', () => {
    const q: any = { select() { return q; }, lean: async () => ({ _id: 'active-session' }) };
    return q;
  }, restores);
  replace(AuthSessionModel, 'create', async () => { sessionsCreated++; return { _id: 'new-session' }; }, restores);
  replace(AuthSessionModel, 'deleteMany', async () => ({ deletedCount: 1 }), restores);
  replace(AuthSessionModel, 'deleteOne', async () => { sessionsRevoked++; return { deletedCount: 1 }; }, restores);

  const app = express();
  app.use(express.json());
  app.use('/api', createAuthenticationRouter({
    parseJson1MiB: (_req, _res, next) => next(),
    loginRateLimiter: (_req, _res, next) => next(),
    refreshRateLimiter: (_req, _res, next) => next(),
    forgotPasswordRateLimiter: (_req, _res, next) => next(),
    escapeRegExp: (s) => s,
  }));

  try {
    await withServer(app, async (url) => {
      const token = generateAccessToken({ userId, sid: 'sid', username: 'policy-user', role: 'student', tokenVersion: 0 }).token;
      const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };

      const shortRes = await fetch(`${url}/api/auth/change-password`, {
        method: 'POST', headers, body: JSON.stringify({ newPassword: 'abcdefg' }),
      });
      assert.equal(shortRes.status, 400);
      assert.equal(((await shortRes.json()) as any).error, PASSWORD_MIN_LENGTH_ERROR);

      const longRes = await fetch(`${url}/api/auth/change-password`, {
        method: 'POST', headers, body: JSON.stringify({ newPassword: 'a'.repeat(73) }),
      });
      assert.equal(longRes.status, 400);
      assert.equal(((await longRes.json()) as any).error, PASSWORD_MAX_BYTES_ERROR);

      const sameRes = await fetch(`${url}/api/auth/change-password`, {
        method: 'POST', headers, body: JSON.stringify({ newPassword: 'POLICY-USER' }),
      });
      assert.equal(sameRes.status, 400);

      const originalHash = savedHash;
      for (const forced of [true, false]) {
        user.mustChangePassword = forced;
        const reuseRes = await fetch(`${url}/api/auth/change-password`, {
          method: 'POST', headers, body: JSON.stringify({ newPassword: 'current-pass' }),
        });
        assert.equal(reuseRes.status, 400);
        assert.deepEqual(await reuseRes.json(), {
          error: 'New password must be different from your current password.',
          code: 'PASSWORD_REUSE_FORBIDDEN',
        });
        assert.equal(savedHash, originalHash);
        assert.equal(user.mustChangePassword, forced);
        assert.equal(user.tokenVersion, 0);
        assert.equal(saves, 0);
        assert.equal(sessionsCreated, 0);
        assert.equal(sessionsRevoked, 0);
      }
      user.mustChangePassword = true;

      for (const [index, validPass] of ['abcdefgh', '12345678', 'ABCDEFGH', '!!!!!!!!', '  abcd  '].entries()) {
        assert.equal(user.mustChangePassword, index === 0);
        const currentToken = generateAccessToken({ userId, sid: 'sid', username: 'policy-user', role: 'student', tokenVersion: user.tokenVersion }).token;
        const okRes = await fetch(`${url}/api/auth/change-password`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${currentToken}` },
          body: JSON.stringify({ newPassword: validPass }),
        });
        assert.equal(okRes.status, 200, `Expected 200 for "${validPass}"`);
        assert.equal(await bcrypt.compare(validPass, savedHash), true);
        assert.equal(user.mustChangePassword, false);
      }
      // Verify leading/trailing spaces were preserved verbatim
      assert.equal(await bcrypt.compare('abcd', savedHash), false);
    });
  } finally {
    for (const restore of restores.reverse()) restore();
  }
});

test('password change commits account and session together or preserves both on failure', async () => {
  const restores: Array<() => void> = [];
  const userId = new mongoose.Types.ObjectId().toString();
  const originalHash = await bcrypt.hash('previous-valid-password', 4);
  const concurrentHash = await bcrypt.hash('other-concurrent-password', 4);
  const state = { hash: originalHash, forced: true, version: 0, sessions: [{ sid: 'old-sid', tokenVersion: 0 }] };
  let mode = 'success';
  let attempts = 0;
  let activeTransaction: any;

  replace(mongoose.connection, 'readyState', 1, restores);
  replace(mongoose, 'startSession', async () => {
    const session: any = {
      staged: null,
      async withTransaction(work: () => Promise<unknown>) {
        if (mode === 'unsupported') {
          const error: any = new Error('Transaction numbers are only allowed on a replica set member or mongos');
          error.code = 20;
          throw error;
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          attempts++;
          session.staged = { hash: state.hash, forced: state.forced, version: state.version, sessions: [...state.sessions] };
          activeTransaction = session;
          try {
            const result = await work();
            Object.assign(state, session.staged);
            if (mode === 'uncertain') {
              const error: any = new Error('Commit confirmation unavailable');
              error.hasErrorLabel = (label: string) => label === 'UnknownTransactionCommitResult';
              throw error;
            }
            return result;
          } catch (error: any) {
            if (error?.hasErrorLabel?.('TransientTransactionError') && attempt === 0) continue;
            throw error;
          }
        }
      },
      async endSession() {},
    };
    return session;
  }, restores);
  replace(UserModel, 'findById', () => {
    let transaction: any;
    const query: any = {
      select() { return query; },
      session(value: any) { transaction = value; return query; },
      lean: async () => ({ role: 'student', tokenVersion: state.version, mustChangePassword: state.forced }),
      then(resolve: (value: any) => void) {
        const snapshot = transaction.staged;
        const doc: any = {
          _id: new mongoose.Types.ObjectId(userId), username: 'change-user', role: 'student',
          passwordHash: snapshot.hash, mustChangePassword: snapshot.forced, tokenVersion: snapshot.version,
          async save(options: any) {
            assert.equal(options.session, transaction);
            if (mode === 'save-failure') throw new Error('Mock save failed');
            snapshot.hash = doc.passwordHash;
            snapshot.forced = doc.mustChangePassword;
            snapshot.version = doc.tokenVersion;
            if (mode === 'concurrent' && attempts === 1) {
              state.hash = concurrentHash;
              state.forced = false;
              state.version = 1;
              state.sessions = [{ sid: 'winner-sid', tokenVersion: 1 }];
              const error: any = new Error('Mock concurrent write conflict');
              error.hasErrorLabel = (label: string) => label === 'TransientTransactionError';
              throw error;
            }
            if (mode === 'transient' && attempts === 1) {
              const error: any = new Error('Mock write conflict');
              error.hasErrorLabel = (label: string) => label === 'TransientTransactionError';
              throw error;
            }
          },
        };
        resolve(doc);
      },
    };
    return query;
  }, restores);
  replace(AuthSessionModel, 'findOne', (filter: any) => {
    const query: any = {
      select() { return query; },
      lean: async () => state.sessions.some(s => s.sid === filter.sid && s.tokenVersion === filter.tokenVersion) ? { _id: 'active' } : null,
    };
    return query;
  }, restores);
  replace(AuthSessionModel, 'deleteMany', async (_filter: any, options: any) => {
    assert.equal(options.session, activeTransaction);
    if (mode === 'revoke-failure') throw new Error('Mock revocation failed');
    activeTransaction.staged.sessions = [];
    return { deletedCount: 1 };
  }, restores);
  replace(AuthSessionModel, 'create', async (docs: any[], options: any) => {
    assert.equal(options.session, activeTransaction);
    if (mode === 'create-failure') throw new Error('Mock session creation failed');
    activeTransaction.staged.sessions.push({ sid: docs[0].sid, tokenVersion: docs[0].tokenVersion });
    return docs;
  }, restores);

  const app = express();
  app.use(express.json());
  app.use('/api', createAuthenticationRouter({
    parseJson1MiB: (_req, _res, next) => next(),
    loginRateLimiter: (_req, _res, next) => next(),
    refreshRateLimiter: (_req, _res, next) => next(),
    forgotPasswordRateLimiter: (_req, _res, next) => next(),
    escapeRegExp: (s) => s,
  }));
  try {
    await withServer(app, async (url) => {
      for (const forced of [true, false]) {
        for (const failure of ['create-failure', 'save-failure', 'revoke-failure']) {
          state.hash = originalHash; state.forced = forced; state.version = 0;
          state.sessions = [{ sid: 'old-sid', tokenVersion: 0 }];
          mode = failure; attempts = 0;
          const token = generateAccessToken({ userId, sid: 'old-sid', username: 'change-user', role: 'student', tokenVersion: 0 }).token;
          const response = await fetch(`${url}/api/auth/change-password`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: JSON.stringify({ newPassword: 'different-valid-password' }),
          });
          assert.ok(response.status >= 500);
          assert.equal(response.headers.get('set-cookie'), null);
          assert.equal(state.hash, originalHash);
          assert.equal(await bcrypt.compare('previous-valid-password', state.hash), true);
          assert.equal(await bcrypt.compare('different-valid-password', state.hash), false);
          assert.equal(state.forced, forced);
          assert.equal(state.version, 0);
          assert.deepEqual(state.sessions, [{ sid: 'old-sid', tokenVersion: 0 }]);
        }
        state.hash = originalHash; state.forced = forced; state.version = 0;
        state.sessions = [{ sid: 'old-sid', tokenVersion: 0 }];
        mode = 'success'; attempts = 0;
        const token = generateAccessToken({ userId, sid: 'old-sid', username: 'change-user', role: 'student', tokenVersion: 0 }).token;
        const response = await fetch(`${url}/api/auth/change-password`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ newPassword: 'different-valid-password' }),
        });
        assert.equal(response.status, 200);
        assert.equal(await bcrypt.compare('different-valid-password', state.hash), true);
        assert.equal(await bcrypt.compare('previous-valid-password', state.hash), false);
        assert.equal(state.forced, false);
        assert.equal(state.version, 1);
        assert.equal(state.sessions.length, 1);
        assert.notEqual(state.sessions[0].sid, 'old-sid');
        assert.ok(response.headers.get('set-cookie'));
      }
      state.hash = originalHash; state.forced = true; state.version = 0;
      state.sessions = [{ sid: 'old-sid', tokenVersion: 0 }];
      mode = 'transient'; attempts = 0;
      const token = generateAccessToken({ userId, sid: 'old-sid', username: 'change-user', role: 'student', tokenVersion: 0 }).token;
      const transient = await fetch(`${url}/api/auth/change-password`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ newPassword: 'different-valid-password' }),
      });
      assert.equal(transient.status, 200);
      assert.equal(attempts, 2);
      state.hash = originalHash; state.forced = true; state.version = 0;
      state.sessions = [{ sid: 'old-sid', tokenVersion: 0 }];
      mode = 'concurrent'; attempts = 0;
      const concurrent = await fetch(`${url}/api/auth/change-password`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ newPassword: 'different-valid-password' }),
      });
      assert.equal(concurrent.status, 409);
      assert.equal(attempts, 2);
      assert.equal(state.hash, concurrentHash);
      assert.equal(state.version, 1);
      assert.deepEqual(state.sessions, [{ sid: 'winner-sid', tokenVersion: 1 }]);
      assert.equal(concurrent.headers.get('set-cookie'), null);
      state.hash = originalHash; state.forced = true; state.version = 0;
      state.sessions = [{ sid: 'old-sid', tokenVersion: 0 }];
      mode = 'uncertain'; attempts = 0;
      const uncertain = await fetch(`${url}/api/auth/change-password`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ newPassword: 'different-valid-password' }),
      });
      assert.equal(uncertain.status, 503);
      assert.equal((await uncertain.json()).code, 'PASSWORD_CHANGE_OUTCOME_UNCERTAIN');
      assert.equal(uncertain.headers.get('set-cookie'), null);
      assert.equal(await bcrypt.compare('different-valid-password', state.hash), true);
      assert.equal(state.version, 1);
      state.hash = originalHash; state.forced = true; state.version = 0;
      state.sessions = [{ sid: 'old-sid', tokenVersion: 0 }];
      mode = 'unsupported'; attempts = 0;
      const unsupported = await fetch(`${url}/api/auth/change-password`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ newPassword: 'different-valid-password' }),
      });
      assert.equal(unsupported.status, 503);
      assert.equal((await unsupported.json()).code, 'PASSWORD_CHANGE_TRANSACTION_UNAVAILABLE');
      assert.equal(state.hash, originalHash);
      assert.equal(state.version, 0);
      assert.deepEqual(state.sessions, [{ sid: 'old-sid', tokenVersion: 0 }]);
      assert.equal(unsupported.headers.get('set-cookie'), null);
    });
  } finally {
    for (const restore of restores.reverse()) restore();
  }
});

test('login continues verifying legacy short hashes without trimming or silently truncating >72 bytes', async () => {
  const restores: Array<() => void> = [];
  const userId = new mongoose.Types.ObjectId().toString();
  const user: any = {
    _id: new mongoose.Types.ObjectId(userId),
    username: 'legacy-user',
    role: 'super_admin',
    tokenVersion: 0,
    mustChangePassword: false,
    passwordHash: await bcrypt.hash('old4', 4),
  };
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findOne', async () => user, restores);
  replace(AuthSessionModel, 'create', async () => ({ _id: 'new-session' }), restores);

  const app = express();
  app.use(express.json());
  app.use(createAuthenticationRouter({
    parseJson1MiB: (_req, _res, next) => next(),
    loginRateLimiter: (_req, _res, next) => next(),
    refreshRateLimiter: (_req, _res, next) => next(),
    forgotPasswordRateLimiter: (_req, _res, next) => next(),
    escapeRegExp: (s) => s,
  }));

  try {
    await withServer(app, async (url) => {
      // Legacy 4-char password still authenticates
      const okRes = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'legacy-user', password: 'old4' }),
      });
      assert.equal(okRes.status, 200);

      // Trailing space is NOT silently trimmed
      const spaceRes = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'legacy-user', password: 'old4 ' }),
      });
      assert.equal(spaceRes.status, 401);

      // >72-byte password is rejected explicitly instead of truncating
      user.passwordHash = await bcrypt.hash('a'.repeat(72), 4);
      const overRes = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'legacy-user', password: 'a'.repeat(73) }),
      });
      assert.equal(overRes.status, 400);
    });
  } finally {
    for (const restore of restores.reverse()) restore();
  }
});

test('student creation and password reset generate AUTH-03 compliant hashed temporary passwords', async () => {
  const restores: Array<() => void> = [];
  const adminId = new mongoose.Types.ObjectId().toString();
  const studentId = new mongoose.Types.ObjectId().toString();
  const schoolId = new mongoose.Types.ObjectId().toString();
  let createdStudentDoc: any = null;
  let resetUserDoc: any = {
    _id: new mongoose.Types.ObjectId(studentId),
    username: 'STU-5A-1000',
    studentName: 'Test Student',
    role: 'student',
    tokenVersion: 0,
    mustChangePassword: false,
    passwordResetRequested: false,
    passwordHash: '',
    async save() {},
  };

  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findById', (id: string) => {
    const record = String(id) === adminId
      ? { _id: new mongoose.Types.ObjectId(adminId), role: 'super_admin', tokenVersion: 0, mustChangePassword: false }
      : resetUserDoc;
    const q: any = { select() { return q; }, lean: async () => record, then(resolve: (value: any) => void) { resolve(record); } };
    return q;
  }, restores);
  replace(UserModel, 'findOne', () => {
    const q: any = { lean: async () => null, then(resolve: (value: any) => void) { resolve(null); } };
    return q;
  }, restores);
  replace(UserModel, 'create', async (doc: any) => {
    createdStudentDoc = { ...doc, _id: new mongoose.Types.ObjectId() };
    return createdStudentDoc;
  }, restores);
  replace(SchoolModel, 'findById', async () => ({ _id: new mongoose.Types.ObjectId(schoolId), name: 'Test School' }), restores);
  replace(AuthSessionModel, 'findOne', () => {
    const q: any = { select() { return q; }, lean: async () => ({ _id: 'active-session' }) };
    return q;
  }, restores);

  const app = express();
  app.use(express.json());
  app.use(createSchoolsStudentsRouter({
    parseJson1MiB: (_req, _res, next) => next(),
    parseStudentListPagination: () => ({ page: 1, pageSize: 50, offset: 0 }),
    escapeRegExp: (s) => s,
    formatDoc: (d: any) => d,
    formatDocs: (d: any) => Array.isArray(d) ? d : [],
    rejectStudentRole: () => (_req, _res, next) => next(),
    generateSecureTemporaryPassword,
  }));

  try {
    await withServer(app, async (url) => {
      const token = generateAccessToken({ userId: adminId, sid: 'sid', username: 'admin', role: 'super_admin', tokenVersion: 0 }).token;
      const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };

      const createRes = await fetch(`${url}/students`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          studentName: 'Asha',
          className: 'Class 5',
          section: 'A',
          schoolAdmissionNumber: 'ADM-001',
          schoolId,
        }),
      });
      assert.equal(createRes.status, 201);
      const createdBody = await createRes.json() as any;
      assert.deepEqual(validatePassword(createdBody.credentials.initialPassword), { valid: true });
      assert.equal(await bcrypt.compare(createdBody.credentials.initialPassword, createdStudentDoc.passwordHash), true);

      const resetRes = await fetch(`${url}/super-admin/reset-password`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ userId: studentId }),
      });
      assert.equal(resetRes.status, 200);
      const resetBody = await resetRes.json() as any;
      assert.deepEqual(validatePassword(resetBody.temporaryPassword), { valid: true });
      assert.equal(await bcrypt.compare(resetBody.temporaryPassword, resetUserDoc.passwordHash), true);
    });
  } finally {
    for (const restore of restores.reverse()) restore();
  }
});
