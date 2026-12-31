import assert from 'node:assert/strict';
import { test } from 'node:test';
import crypto from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { connectMongoDB, getTargetDatabaseName } from '../database.ts';
import { AuthSessionModel, UserModel } from '../../database/models.ts';
import { AUTH_COOKIE_NAMES, generateAccessToken, generateRefreshToken, getJwtSecret } from '../middleware/auth.ts';
import { createAuthenticationRouter } from './auth.ts';
import { createStudentProfileRouter } from './studentProfile.ts';
import { cookieParsingFallback, formatDoc, parseJson1MiB } from './support.ts';
import { errorHandler } from '../middleware/errorHandler.ts';

test('Student Profile endpoint against isolated Atlas fixtures', { timeout: 120000 }, async () => {
  assert.equal(getTargetDatabaseName(), 'puzzles_assessment_local_test');
  const connected = await connectMongoDB();
  assert.equal(connected.dbName, 'puzzles_assessment_local_test');
  assert.equal(mongoose.connection.name, 'puzzles_assessment_local_test');
  const collections = (await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name);
  assert.ok(collections.includes('users') && collections.includes('authsessions'));
  const originalUsers = await UserModel.find({}).sort({ _id: 1 }).lean();
  const originalUserHash = crypto.createHash('sha256').update(JSON.stringify(originalUsers)).digest('hex');
  const run = crypto.randomUUID();
  const createdUsers: mongoose.Types.ObjectId[] = [];
  const createdSids: string[] = [];
  let server: ReturnType<ReturnType<typeof express>['listen']> | undefined;
  const originalUpdate = UserModel.findOneAndUpdate;
  try {
    const password = `Fixture-${run}!`;
    const hash = await bcrypt.hash(password, 10);
    const makeUser = async (role: 'student' | 'super_admin', suffix: string, mustChangePassword = false) => {
      const user = await UserModel.create({ username: `phase03_${run}_${suffix}`, role, passwordHash: hash, mustChangePassword, tokenVersion: 0,
        ...(suffix === 'owner' ? { studentName: 'Fixture Student', schoolId: `school-${run}`, schoolName: 'Fixture School', className: 'Class 5', section: 'A', schoolAdmissionNumber: `ADM-${run}`, uniqueStudentId: `STU-${run}` } : {}),
      });
      createdUsers.push(user._id as mongoose.Types.ObjectId);
      const sid = crypto.randomUUID();
      createdSids.push(sid);
      const payload = { userId: user._id.toString(), sid, username: user.username, role, tokenVersion: 0 };
      const access = generateAccessToken(payload).token;
      const refresh = generateRefreshToken(payload);
      await AuthSessionModel.create({ sid, userId: payload.userId, currentRefreshJti: refresh.jti, tokenVersion: 0, expiresAt: refresh.expiresAt });
      return { user, access, refresh: refresh.token };
    };
    const student = await makeUser('student', 'owner');
    const other = await makeUser('student', 'other');
    const admin = await makeUser('super_admin', 'admin');
    const forced = await makeUser('student', 'forced', true);
    const app = express();
    app.use('/api', cookieParsingFallback);
    app.use('/api', createStudentProfileRouter());
    app.use('/api', createAuthenticationRouter({ parseJson1MiB, loginRateLimiter: (_q, _s, next) => next(), refreshRateLimiter: (_q, _s, next) => next(), forgotPasswordRateLimiter: (_q, _s, next) => next(), escapeRegExp: s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }));
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server!.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api`;
    const put = async (token: string | null, body: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`${base}/student/profile`, { method: 'PUT', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) });
      return { status: response.status, body: response.headers.get('content-type')?.includes('application/json') ? await response.json() as any : null };
    };
    const patch = async (token: string | null, body: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`${base}/student/profile`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as any, retryAfter: response.headers.get('retry-after'), cacheControl: response.headers.get('cache-control') };
    };
    const getMe = async (token: string) => (await (await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${token}` } })).json()) as any;
    const first = { gender: 'female', dateOfBirth: '2012-06-15', selectedTalents: ['drawing'], customTalents: ['Robotics'], expectedRevision: 0, complete: true };
    const firstEdit = { gender: 'female', dateOfBirth: '2012-06-15', selectedTalents: ['drawing'], customTalents: ['Robotics'], expectedRevision: 0 };
    assert.equal((await getMe(student.access)).studentProfile.revision, 0);
    assert.equal((await patch(null, firstEdit)).status, 401);
    assert.equal((await patch(admin.access, firstEdit)).status, 403);
    assert.equal((await patch(forced.access, firstEdit)).status, 403);
    assert.equal((await patch(student.access, firstEdit)).status, 409);
    assert.equal((await put(null, first)).status, 401);
    assert.equal((await put(admin.access, first)).status, 403);
    assert.equal((await put(forced.access, first)).status, 403);
    assert.equal((await put(student.access, { ...first, role: 'super_admin' })).status, 400);
    assert.equal((await put(student.access, { ...first, studentId: other.user.id })).status, 400);
    assert.equal((await put(student.access, { ...first, '$set': { role: 'super_admin' } })).status, 400);
    assert.equal((await put(student.access, first, { cookie: `${AUTH_COOKIE_NAMES.ACCESS_TOKEN}=${student.access}; ${AUTH_COOKIE_NAMES.CSRF_TOKEN}=csrf` })).status, 403);
    assert.deepEqual((await UserModel.findById(student.user._id))!.updatedAt, student.user.updatedAt);
    assert.equal((await put(student.access, first, { cookie: `${AUTH_COOKIE_NAMES.ACCESS_TOKEN}=${student.access}; ${AUTH_COOKIE_NAMES.CSRF_TOKEN}=csrf`, 'x-csrf-token': 'csrf' })).status, 200);
    assert.equal((await patch(student.access, { ...firstEdit, expectedRevision: 1 }, { cookie: `${AUTH_COOKIE_NAMES.ACCESS_TOKEN}=${student.access}; ${AUTH_COOKIE_NAMES.CSRF_TOKEN}=csrf` })).status, 403);
    let persisted = await UserModel.findById(student.user._id);
    assert.equal(persisted!.studentProfile?.revision, 1);
    assert.equal(persisted!.studentProfile?.gender, 'female');
    assert.equal(persisted!.studentProfile?.dateOfBirth, '2012-06-15');
    assert.deepEqual(persisted!.studentProfile?.selectedTalents, ['drawing']);
    assert.deepEqual(persisted!.studentProfile?.customTalents, ['Robotics']);
    const completed = persisted!.studentProfile!.completedAt!.toISOString();
    const completionUpdate = persisted!.updatedAt.getTime();
    assert.ok(persisted!.createdAt <= persisted!.studentProfile!.completedAt!);
    assert.ok(completionUpdate >= Date.parse(completed));
    const protectedBefore = {
      username: persisted!.username, studentName: persisted!.studentName, uniqueStudentId: persisted!.uniqueStudentId,
      schoolId: persisted!.schoolId, schoolName: persisted!.schoolName, className: persisted!.className,
      section: persisted!.section, schoolAdmissionNumber: persisted!.schoolAdmissionNumber,
      role: persisted!.role, passwordHash: persisted!.passwordHash, tokenVersion: persisted!.tokenVersion,
      mustChangePassword: persisted!.mustChangePassword, createdAt: persisted!.createdAt.toISOString(),
    };
    assert.equal(persisted!.username, student.user.username);
    assert.equal(persisted!.role, 'student');
    assert.equal((await put(student.access, first)).body.studentProfile.revision, 1);
    assert.equal((await put(student.access, { ...first, expectedRevision: 1 })).body.studentProfile.revision, 1);
    const [firstA, firstB] = await Promise.all([
      put(other.access, { ...first, gender: 'male' }),
      put(other.access, { ...first, gender: 'female' }),
    ]);
    assert.deepEqual([firstA.status, firstB.status].sort(), [200, 409]);
    assert.equal((await UserModel.findById(other.user._id))!.studentProfile?.revision, 1);
    const sameStudent = await makeUser('student', 'identical');
    const identicalRace = await Promise.all([put(sameStudent.access, first), put(sameStudent.access, first)]);
    assert.deepEqual(identicalRace.map(r => r.status), [200, 200]);
    assert.equal((await UserModel.findById(sameStudent.user._id))!.studentProfile?.revision, 1);
    const emptyStudent = await makeUser('student', 'empty');
    const emptyCompletion = await put(emptyStudent.access, { selectedTalents: [], customTalents: [], expectedRevision: 0, complete: true });
    assert.equal(emptyCompletion.status, 200);
    assert.equal(emptyCompletion.body.studentProfile.completed, true);
    assert.equal(emptyCompletion.body.studentProfile.revision, 1);
    const different = { ...first, gender: 'male', expectedRevision: 1 };
    const cleared = { ...first, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [], expectedRevision: 1, complete: false };
    assert.equal((await put(student.access, different)).status, 409, 'completed profiles cannot be edited through onboarding PUT');
    assert.equal((await UserModel.findById(student.user._id))!.updatedAt.getTime(), completionUpdate);
    const race = await Promise.all([patch(student.access, { ...different, complete: undefined }), patch(student.access, { ...cleared, complete: undefined })]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    assert.equal(race.find(r => r.status === 409)!.body.studentProfile.revision, 2);
    persisted = await UserModel.findById(student.user._id);
    assert.equal(persisted!.studentProfile?.revision, 2);
    assert.ok(persisted!.updatedAt.getTime() > completionUpdate);
    const winningProfile = race.find(r => r.status === 200)!.body.studentProfile;
    assert.equal(persisted!.studentProfile?.gender, winningProfile.gender);
    assert.equal(persisted!.studentProfile?.dateOfBirth, winningProfile.dateOfBirth);
    assert.deepEqual(persisted!.studentProfile?.selectedTalents, winningProfile.selectedTalents);
    assert.deepEqual(persisted!.studentProfile?.customTalents, winningProfile.customTalents);
    assert.equal(persisted!.studentProfile?.completedAt?.toISOString(), completed);
    assert.deepEqual({
      username: persisted!.username, studentName: persisted!.studentName, uniqueStudentId: persisted!.uniqueStudentId,
      schoolId: persisted!.schoolId, schoolName: persisted!.schoolName, className: persisted!.className,
      section: persisted!.section, schoolAdmissionNumber: persisted!.schoolAdmissionNumber,
      role: persisted!.role, passwordHash: persisted!.passwordHash, tokenVersion: persisted!.tokenVersion,
      mustChangePassword: persisted!.mustChangePassword, createdAt: persisted!.createdAt.toISOString(),
    }, protectedBefore);
    assert.equal((await UserModel.findById(other.user._id))!.studentProfile?.revision, 1);
    const edit = { ...cleared, expectedRevision: 2 };
    assert.equal((await patch(student.access, { ...edit, complete: undefined })).status, 200);
    persisted = await UserModel.findById(student.user._id);
    assert.equal(persisted!.studentProfile?.revision, 3);
    assert.equal(persisted!.studentProfile?.gender, undefined);
    assert.equal(persisted!.studentProfile?.dateOfBirth, undefined);
    assert.deepEqual(persisted!.studentProfile?.selectedTalents, []);
    assert.equal(persisted!.studentProfile?.completedAt?.toISOString(), completed);
    assert.equal((await put(student.access, first)).status, 409);
    assert.equal((await getMe(student.access)).studentProfile.revision, 3);
    const token = jwt.verify(student.access, getJwtSecret()) as Record<string, unknown>;
    for (const key of ['gender', 'dateOfBirth', 'selectedTalents', 'customTalents', 'studentProfile']) assert.equal(key in token, false);
    assert.equal('studentProfile' in persisted!.toObject(), false);
    assert.equal('studentProfile' in formatDoc(persisted!), false);
    assert.equal('studentProfile' in await getMe(admin.access), false);
    const loginResponse = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: student.user.username, password }) });
    assert.equal(loginResponse.status, 200);
    const login = await loginResponse.json() as any;
    assert.equal(login.user.studentProfile.revision, 3);
    const loginClaims = jwt.decode(login.token) as Record<string, unknown>;
    createdSids.push(loginClaims.sid as string);
    assert.equal('studentProfile' in loginClaims, false);
    const adminLoginResponse = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: admin.user.username, password }) });
    assert.equal(adminLoginResponse.status, 200);
    const adminLogin = await adminLoginResponse.json() as any;
    assert.equal('studentProfile' in adminLogin.user, false);
    createdSids.push((jwt.decode(adminLogin.token) as any).sid);
    const fresh = await makeUser('student', 'refresh');
    const refreshResponse = await fetch(`${base}/auth/refresh`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `${AUTH_COOKIE_NAMES.REFRESH_TOKEN}=${fresh.refresh}` }, body: '{}' });
    assert.equal(refreshResponse.status, 200);
    assert.equal((await refreshResponse.json() as any).user.studentProfile.revision, 0);
    await AuthSessionModel.deleteOne({ sid: (jwt.decode(fresh.access) as any).sid });
    assert.equal((await put(fresh.access, first)).status, 401);
    const before = (await UserModel.findById(student.user._id))!.studentProfile!.revision;
    assert.equal((await patch(student.access, { ...edit, complete: undefined, expectedRevision: before, passwordHash: 'x' })).status, 400);
    assert.equal((await UserModel.findById(student.user._id))!.studentProfile!.revision, before);
    assert.equal((await patch(student.access, { ...first, complete: undefined, expectedRevision: before, customTalents: ['x'.repeat(9000)] })).status, 413);
    // Deterministic fault injection at the actual persistence method: no cluster disruption.
    (UserModel as any).findOneAndUpdate = async () => { throw new Error('injected before write'); };
    assert.equal((await patch(student.access, { ...first, complete: undefined, expectedRevision: before })).status, 503);
    assert.equal((await UserModel.findById(student.user._id))!.studentProfile!.revision, before);
    (UserModel as any).findOneAndUpdate = async (...args: unknown[]) => { await (originalUpdate as any).apply(UserModel, args); throw new Error('injected after commit'); };
    assert.equal((await patch(student.access, { ...first, complete: undefined, expectedRevision: before })).status, 503);
    (UserModel as any).findOneAndUpdate = originalUpdate;
    assert.equal((await getMe(student.access)).studentProfile.revision, before + 1);
    assert.equal((await patch(student.access, { ...first, complete: undefined, expectedRevision: before })).status, 409);

    const rateStudent = await makeUser('student', 'rate');
    assert.equal((await put(rateStudent.access, first)).status, 200);
    const secondSid = crypto.randomUUID();
    createdSids.push(secondSid);
    const secondPayload = { userId: rateStudent.user._id.toString(), sid: secondSid, username: rateStudent.user.username, role: 'student' as const, tokenVersion: 0 };
    const secondAccess = generateAccessToken(secondPayload).token;
    const secondRefresh = generateRefreshToken(secondPayload);
    await AuthSessionModel.create({ sid: secondSid, userId: secondPayload.userId, currentRefreshJti: secondRefresh.jti, tokenVersion: 0, expiresAt: secondRefresh.expiresAt });
    for (let index = 0; index < 10; index++) {
      const body = { expectedRevision: index + 1, gender: index === 0 ? 'male' : index === 1 ? 'female' : null,
        dateOfBirth: index === 0 ? '2011-08-15' : null,
        selectedTalents: index === 0 ? ['music', 'coding'] : [], customTalents: index === 0 ? ['Robotics'] : [] };
      const result = await patch(index < 5 ? rateStudent.access : secondAccess, body);
      assert.equal(result.status, 200, `allowed PATCH ${index + 1}`);
      assert.equal(result.body.studentProfile.revision, index + 2);
      assert.equal(result.body.studentProfile.gender, body.gender ?? undefined);
      assert.equal(result.body.studentProfile.dateOfBirth, body.dateOfBirth ?? undefined);
      assert.deepEqual(result.body.studentProfile.selectedTalents, body.selectedTalents);
      assert.deepEqual(result.body.studentProfile.customTalents, body.customTalents);
    }
    const ratePersisted = await UserModel.findById(rateStudent.user._id);
    assert.equal(ratePersisted!.studentProfile?.revision, 11);
    assert.equal(ratePersisted!.studentProfile?.gender, undefined);
    assert.equal(ratePersisted!.studentProfile?.dateOfBirth, undefined);
    assert.deepEqual(ratePersisted!.studentProfile?.selectedTalents, []);
    assert.deepEqual(ratePersisted!.studentProfile?.customTalents, []);
    const limited = await patch(secondAccess, { expectedRevision: 11, gender: 'male', dateOfBirth: null, selectedTalents: [], customTalents: [] });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.retryAfter) > 0);
    assert.equal(limited.cacheControl, 'private, no-store');
    const afterLimit = await UserModel.findById(rateStudent.user._id);
    assert.equal(afterLimit!.studentProfile?.revision, 11);
    assert.deepEqual(afterLimit!.updatedAt, ratePersisted!.updatedAt);
    assert.equal((await getMe(rateStudent.access)).studentProfile.revision, 11, 'other API operations remain available');
    assert.equal((await patch(other.access, { expectedRevision: 1, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [] })).status, 200, 'another student has an independent limit');

    const legacyStudent = await makeUser('student', 'legacy');
    assert.equal((await put(legacyStudent.access, first)).status, 200);
    const beforeRejected = await UserModel.findById(legacyStudent.user._id);
    const injected = await patch(legacyStudent.access, { expectedRevision: 1, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [], studentId: other.user._id.toString() });
    assert.equal(injected.status, 400);
    assert.equal((await patch(legacyStudent.access, { expectedRevision: 1, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [], $set: { role: 'super_admin' } })).status, 400);
    const afterRejected = await UserModel.findById(legacyStudent.user._id);
    assert.equal(afterRejected!.studentProfile?.revision, 1);
    assert.deepEqual(afterRejected!.updatedAt, beforeRejected!.updatedAt);
    const draftWriteId = crypto.randomUUID();
    await UserModel.updateOne({ _id: legacyStudent.user._id }, { $set: { studentOnboardingDraft: {
      schemaVersion: 1, step: 3, gender: 'female', dateOfBirth: '2012-06-15', selectedTalents: [], customTalents: [],
      revision: 1, updatedAt: new Date(), writeId: draftWriteId,
    } } });
    assert.equal((await patch(legacyStudent.access, { expectedRevision: 1, gender: 'male', dateOfBirth: null, selectedTalents: [], customTalents: [] })).status, 200);
    const preservedDraft = await UserModel.findById(legacyStudent.user._id);
    assert.equal(preservedDraft!.studentOnboardingDraft?.writeId, draftWriteId);
    assert.equal(preservedDraft!.studentOnboardingDraft?.revision, 1);
    await UserModel.updateOne({ _id: legacyStudent.user._id }, { $set: { 'studentProfile.dateOfBirth': '0555-05-04' } });
    const legacyResult = await patch(legacyStudent.access, { expectedRevision: 2, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [] });
    assert.equal(legacyResult.status, 409);
    assert.equal(legacyResult.body.code, 'PROFILE_REVIEW_REQUIRED');
    assert.equal((await UserModel.findById(legacyStudent.user._id))!.studentProfile?.dateOfBirth, '0555-05-04');
  } finally {
    (UserModel as any).findOneAndUpdate = originalUpdate;
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (mongoose.connection.name === 'puzzles_assessment_local_test') {
      for (const sid of createdSids) await AuthSessionModel.deleteOne({ sid });
      for (const id of createdUsers) await UserModel.deleteOne({ _id: id });
      assert.equal(await UserModel.countDocuments({ _id: { $in: createdUsers } }), 0);
      assert.equal(await AuthSessionModel.countDocuments({ sid: { $in: createdSids } }), 0);
      const remainingUsers = await UserModel.find({}).sort({ _id: 1 }).lean();
      assert.equal(remainingUsers.length, originalUsers.length, 'pre-existing User record count changed');
      assert.equal(crypto.createHash('sha256').update(JSON.stringify(remainingUsers)).digest('hex'), originalUserHash, 'pre-existing User records changed');
      console.log(`[Student Profile integration] cleaned ${createdUsers.length} fixture users and ${createdSids.length} tracked fixture sessions; pre-existing User snapshot unchanged`);
    }
    await mongoose.disconnect();
  }
});
