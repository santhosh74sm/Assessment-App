import assert from 'node:assert/strict';
import { test } from 'node:test';
import crypto from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { connectMongoDB, getTargetDatabaseName } from '../database.ts';
import { AuthSessionModel, UserModel } from '../../database/models.ts';
import { generateAccessToken, generateRefreshToken } from '../middleware/auth.ts';
import { createStudentOnboardingDraftRouter } from './studentOnboardingDraft.ts';
import { createStudentProfileRouter } from './studentProfile.ts';
import { cookieParsingFallback } from './support.ts';

test('isolated database draft ownership, revisions and atomic completion', { timeout: 120000 }, async (context) => {
  assert.equal(getTargetDatabaseName(), 'puzzles_assessment_local_test');
  const connected = await connectMongoDB();
  if (!connected.isConnected) { context.skip('Authorized isolated test database is unavailable.'); return; }
  assert.equal(connected.dbName, 'puzzles_assessment_local_test');
  const createdUsers: mongoose.Types.ObjectId[] = [];
  const createdSids: string[] = [];
  let server: ReturnType<ReturnType<typeof express>['listen']> | undefined;
  try {
    const makeUser = async (role: 'student' | 'super_admin', mustChangePassword = false) => {
      const user = await UserModel.create({ username: `onboarding_${crypto.randomUUID()}`, role, passwordHash: 'fixture', mustChangePassword, tokenVersion: 0 });
      createdUsers.push(user._id as mongoose.Types.ObjectId);
      const sid = crypto.randomUUID();
      createdSids.push(sid);
      const payload = { userId: user._id.toString(), sid, username: user.username, role, tokenVersion: 0 };
      const token = generateAccessToken(payload).token;
      const refresh = generateRefreshToken(payload);
      await AuthSessionModel.create({ sid, userId: payload.userId, currentRefreshJti: refresh.jti, tokenVersion: 0, expiresAt: refresh.expiresAt });
      return { user, token };
    };
    const owner = await makeUser('student');
    const other = await makeUser('student');
    const admin = await makeUser('super_admin');
    const forced = await makeUser('student', true);
    const app = express();
    app.use('/api', cookieParsingFallback, createStudentOnboardingDraftRouter(), createStudentProfileRouter());
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api`;
    const request = async (path: string, token: string | null, method = 'GET', body?: unknown) => {
      const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const path = '/student/onboarding-draft';
    const draft = { step: 1, gender: 'female', dateOfBirth: null, selectedTalents: [], customTalents: [], expectedRevision: 0, writeId: crypto.randomUUID() };
    assert.equal((await request(path, owner.token)).body.draft, null);
    assert.equal((await request(path, null)).status, 401);
    assert.equal((await request(path, admin.token)).status, 403);
    assert.equal((await request(path, forced.token)).status, 403);
    assert.equal((await request(path, owner.token, 'PUT', { ...draft, userId: other.user.id })).status, 400);
    assert.equal((await request(path, owner.token, 'PUT', draft)).body.draft.revision, 1);
    assert.equal((await request(path, owner.token, 'PUT', draft)).body.draft.revision, 1);
    assert.equal((await request(path, owner.token, 'PUT', { ...draft, step: 2 })).status, 409);
    assert.equal((await request(path, other.token)).body.draft, null);
    const stepTwo = { ...draft, step: 2, expectedRevision: 1, writeId: crypto.randomUUID() };
    const stepThree = { ...stepTwo, step: 3, writeId: crypto.randomUUID() };
    const race = await Promise.all([request(path, owner.token, 'PUT', stepTwo), request(path, owner.token, 'PUT', stepThree)]);
    assert.deepEqual(race.map(item => item.status).sort(), [200, 409]);
    assert.equal((await request(path, owner.token, 'PUT', { ...draft, step: 4, expectedRevision: 2, writeId: crypto.randomUUID() })).status, 400);
    const talent = { ...draft, step: 3, selectedTalents: ['drawing'], customTalents: ['Robotics'], expectedRevision: 2, writeId: crypto.randomUUID() };
    assert.equal((await request(path, owner.token, 'PUT', talent)).status, 200);
    const savedDraft = (await request(path, owner.token)).body.draft;
    assert.equal(savedDraft.step, 3);
    assert.equal(savedDraft.revision, 3);
    const finish = { gender: savedDraft.gender ?? null, dateOfBirth: null, selectedTalents: ['drawing'], customTalents: ['Robotics'], expectedRevision: 0, expectedDraftRevision: savedDraft.revision, complete: true };
    assert.equal((await request('/student/profile', owner.token, 'PUT', { ...finish, expectedDraftRevision: 1 })).status, 409);
    assert.equal((await request(path, owner.token)).body.draft.revision, 3);
    const completed = await request('/student/profile', owner.token, 'PUT', finish);
    assert.equal(completed.status, 200);
    assert.equal(completed.body.studentProfile.completed, true);
    const persisted = await UserModel.findById(owner.user._id);
    assert.equal(persisted!.studentProfile?.completedAt instanceof Date, true);
    assert.equal(persisted!.studentOnboardingDraft, undefined);
    assert.equal((await request(path, owner.token)).body.completed, true);
    assert.equal((await request(path, owner.token, 'PUT', { ...draft, writeId: crypto.randomUUID() })).status, 409);
    assert.equal('studentOnboardingDraft' in persisted!.toObject(), false);
    const emptyDraft = { step: 3, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [], expectedRevision: 0, writeId: crypto.randomUUID() };
    assert.equal((await request(path, other.token, 'PUT', emptyDraft)).status, 200);
    const emptyFinish = { gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [], expectedRevision: 0, expectedDraftRevision: 1, complete: true };
    assert.equal((await request('/student/profile', other.token, 'PUT', emptyFinish)).status, 200);
    const emptyProfile = await UserModel.findById(other.user._id);
    assert.equal(emptyProfile?.studentProfile?.completedAt instanceof Date, true);
    assert.equal(emptyProfile?.studentOnboardingDraft, undefined);
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (mongoose.connection.name === 'puzzles_assessment_local_test') {
      for (const sid of createdSids) await AuthSessionModel.deleteOne({ sid });
      for (const id of createdUsers) await UserModel.deleteOne({ _id: id });
    }
    await mongoose.disconnect();
  }
});
