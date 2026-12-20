import '../testRuntime.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { AuthSessionModel, UserModel } from '../../database/models.ts';
import { authenticate, generateAccessToken, generateRefreshToken, getJwtSecret } from './auth.ts';
import { createAuthenticationRouter } from '../routes/auth.ts';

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
    parseJson1MiB: (_req, _res, next) => next(), firstAdminSetupRateLimiter: (_req, _res, next) => next(),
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
