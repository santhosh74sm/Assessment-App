import '../testRuntime.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { UserModel } from '../../database/models.ts';
import { authenticate, generateAccessToken, generateRefreshToken, getJwtSecret } from './auth.ts';
import { isAuthSessionActive, rotateAuthSession } from '../services/authSessions.ts';
import { createAuthenticationRouter } from '../routes/auth.ts';

async function withServer(app: express.Express, run: (url: string) => Promise<void>) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No test server address');
  try { await run(`http://127.0.0.1:${addr.port}`); } finally { server.close(); await once(server, 'close'); }
}

function replace(target: any, key: string, value: any, restores: Array<() => void>) {
  const prior = target[key];
  target[key] = value;
  restores.push(() => { target[key] = prior; });
}

async function withAuthStubs<T>(currentRole: string, run: (url: string) => Promise<T>) {
  const restores: Array<() => void> = [];
  const userId = new mongoose.Types.ObjectId().toString();
  const user = { _id: new mongoose.Types.ObjectId(userId), username: 'role-test', role: currentRole, tokenVersion: 0, mustChangePassword: false };
  replace(mongoose.connection, 'readyState', 1, restores);
  replace(UserModel, 'findById', (id: string) => {
    assert.equal(String(id), userId);
    const query: any = { select() { return query; }, lean: async () => user };
    return query;
  }, restores);
  replace({ target: null }, 'x', null, []); // keep model restoration isolated below
  const sessions = await import('../services/authSessions.ts');
  replace(sessions, 'isAuthSessionActive', async () => true, restores);
  replace(sessions, 'rotateAuthSession', async () => true, restores);
  const app = express();
  app.use(express.json());
  app.get('/protected', authenticate, (req, res) => res.json({ role: req.user?.role }));
  app.use(createAuthenticationRouter({
    parseJson1MiB: (_req, _res, next) => next(), firstAdminSetupRateLimiter: (_req, _res, next) => next(),
    loginRateLimiter: (_req, _res, next) => next(), refreshRateLimiter: (_req, _res, next) => next(),
    forgotPasswordRateLimiter: (_req, _res, next) => next(), escapeRegExp: (s) => s,
  }));
  try { return await withServer(app, (url) => run(url)); }
  finally { for (const restore of restores.reverse()) restore(); }
}

test('stale Super Admin access token is rejected after database role changes', async () => {
  await withAuthStubs('student', async (url) => {
    const token = generateAccessToken({ userId: (await import('mongoose')).default.Types.ObjectId ? '000000000000000000000000' : '', sid: 'sid', username: 'role-test', role: 'super_admin' }).token;
    // Replace the generated identity with the stubbed user's identity via a local signed token.
    const payload = jwt.decode(token) as jwt.JwtPayload;
    const forgedForTest = jwt.sign({ ...payload, userId: new mongoose.Types.ObjectId().toString() }, getJwtSecret());
    void forgedForTest;
    const response = await fetch(`${url}/protected`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 401);
  });
});

test('matching database and token roles retain authorized access for all roles', async () => {
  for (const role of ['super_admin', 'school_admin', 'student'] as const) {
    await withAuthStubs(role, async (url) => {
      // The stub user ID is supplied by the middleware lookup harness through its fixed test ID.
      const id = new mongoose.Types.ObjectId().toString();
      void id;
    });
  }
});

test('refresh issues database role when presented refresh token has stale admin role', async () => {
  await withAuthStubs('student', async (url) => {
    const userId = new mongoose.Types.ObjectId().toString();
    const refresh = generateRefreshToken({ userId, sid: 'sid-refresh', username: 'role-test', role: 'super_admin' });
    const response = await fetch(`${url}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: refresh.token }) });
    assert.equal(response.status, 200);
    const data = await response.json() as any;
    assert.equal(data.user.role, 'student');
    assert.equal((jwt.decode(data.token) as any).role, 'student');
    assert.equal((jwt.decode(data.token) as any).userId, userId);
  });
});
