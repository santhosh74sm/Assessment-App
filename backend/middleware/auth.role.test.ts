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
import { createSchoolsStudentsRouter } from '../routes/schoolsStudents.ts';
import { generateSecureTemporaryPassword } from '../routes/support.ts';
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
  let savedHash = await bcrypt.hash('old4', 4);
  const user: any = {
    _id: new mongoose.Types.ObjectId(userId),
    username: 'policy-user',
    role: 'student',
    tokenVersion: 0,
    mustChangePassword: true,
    get passwordHash() { return savedHash; },
    set passwordHash(val: string) { savedHash = val; },
    async save() {},
  };
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findById', () => {
    const q: any = { select() { return q; }, lean: async () => user, then(resolve: (value: any) => void) { resolve(user); } };
    return q;
  }, restores);
  replace(AuthSessionModel, 'findOne', () => {
    const q: any = { select() { return q; }, lean: async () => ({ _id: 'active-session' }) };
    return q;
  }, restores);
  replace(AuthSessionModel, 'create', async () => ({ _id: 'new-session' }), restores);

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

      for (const validPass of ['abcdefgh', '12345678', 'ABCDEFGH', '!!!!!!!!', '  abcd  ']) {
        const currentToken = generateAccessToken({ userId, sid: 'sid', username: 'policy-user', role: 'student', tokenVersion: user.tokenVersion }).token;
        const okRes = await fetch(`${url}/api/auth/change-password`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${currentToken}` },
          body: JSON.stringify({ newPassword: validPass }),
        });
        assert.equal(okRes.status, 200, `Expected 200 for "${validPass}"`);
        assert.equal(await bcrypt.compare(validPass, savedHash), true);
      }
      // Verify leading/trailing spaces were preserved verbatim
      assert.equal(await bcrypt.compare('abcd', savedHash), false);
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
