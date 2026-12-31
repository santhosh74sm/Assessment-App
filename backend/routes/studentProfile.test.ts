import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalStudentProfile, parseStudentProfileBody, parseStudentProfileEditBody, TALENT_IDS } from './studentProfile.ts';
import { UserModel } from '../../database/models.ts';
import { birthdayBounds } from '../../shared/studentBirthday.ts';
import express from 'express';
import mongoose from 'mongoose';
import { once } from 'node:events';
import { AuthSessionModel } from '../../database/models.ts';
import { AUTH_COOKIE_NAMES, generateAccessToken } from '../middleware/auth.ts';
import { sharedStore } from '../services/sharedStore.ts';
import { createStudentProfileRouter } from './studentProfile.ts';
import { errorHandler } from '../middleware/errorHandler.ts';

const valid = { expectedRevision: 0, complete: true, selectedTalents: [], customTalents: [] };
test('accepts empty completion and clearing', () => {
  assert.ok(parseStudentProfileBody(valid));
  assert.equal(parseStudentProfileBody({ ...valid, gender: null, dateOfBirth: null })?.gender, undefined);
  assert.equal(parseStudentProfileBody({ ...valid, expectedDraftRevision: 2 })?.expectedDraftRevision, 2);
  assert.equal(parseStudentProfileBody({ ...valid, expectedDraftRevision: 0 }), null);
  assert.equal(parseStudentProfileBody({ ...valid, complete: false, expectedDraftRevision: 2 }), null);
  assert.equal(canonicalStudentProfile(undefined).revision, 0);
});
test('rejects unknown and protected fields', () => {
  for (const key of ['role', 'passwordHash', 'studentId', 'completedAt', 'revision', '$set', '__proto__']) {
    assert.equal(parseStudentProfileBody({ ...valid, [key]: 'x' }), null);
  }
});
test('validates calendar dates and gender', () => {
  const { min, max } = birthdayBounds();
  const beforeMin = new Date(Date.parse(`${min}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
  for (const dateOfBirth of ['2012-02-30', '1900-02-29', '2024-13-01', '2024-1-01', '9999-01-01']) {
    assert.equal(parseStudentProfileBody({ ...valid, dateOfBirth }), null);
  }
  for (const dateOfBirth of ['0555-05-04', '1800-01-01', beforeMin, new Date(Date.parse(`${max}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10)]) {
    assert.equal(parseStudentProfileBody({ ...valid, dateOfBirth }), null);
  }
  assert.ok(parseStudentProfileBody({ ...valid, dateOfBirth: min }));
  assert.ok(parseStudentProfileBody({ ...valid, dateOfBirth: max }));
  assert.ok(parseStudentProfileBody({ ...valid, dateOfBirth: '2000-02-29' }));
  assert.equal(parseStudentProfileBody({ ...valid, gender: 'other' }), null);
});
test('legacy out-of-range birthday does not hide completed student access', () => {
  const stored = { dateOfBirth: '0555-05-04', selectedTalents: [], customTalents: [], revision: 1, completedAt: new Date('2025-01-01') };
  const profile = canonicalStudentProfile(stored);
  assert.equal(profile.completed, true);
  assert.equal(profile.revision, 1);
  assert.equal(profile.dateOfBirth, undefined);
});
test('user schema rejects new out-of-range birthdays', () => {
  const user = new UserModel({ username: 'birthday-schema-test', role: 'student', passwordHash: 'hash', studentProfile: { dateOfBirth: '0555-05-04', selectedTalents: [], customTalents: [], revision: 1 } });
  assert.ok(user.validateSync());
  const legacy = UserModel.hydrate({ _id: '507f1f77bcf86cd799439011', username: 'legacy-birthday-test', role: 'student', passwordHash: 'old', studentProfile: { dateOfBirth: '0555-05-04', selectedTalents: [], customTalents: [], revision: 1, completedAt: new Date('2025-01-01') } });
  legacy.passwordHash = 'new';
  assert.equal(legacy.validateSync(), undefined);
});
test('birthday schema validator handles document and Mongoose update-query contexts', async () => {
  const { min, max } = birthdayBounds();
  const beforeMin = new Date(Date.parse(`${min}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
  const future = new Date(Date.parse(`${max}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
  const document = (dateOfBirth: string | undefined) => new UserModel({
    username: 'birthday-context-test', role: 'student', passwordHash: 'hash',
    studentProfile: { dateOfBirth, selectedTalents: [], customTalents: [], revision: 1 },
  });
  for (const date of [min, max, '2000-02-29']) await document(date).validate();
  for (const date of [beforeMin, future, '2023-02-29', '1900-02-29']) {
    await assert.rejects(document(date).validate(), mongoose.Error.ValidationError);
  }
  const withoutBirthday = document(max);
  withoutBirthday.studentProfile!.dateOfBirth = undefined;
  await withoutBirthday.validate();
  for (const path of ['studentProfile.dateOfBirth', 'studentOnboardingDraft.dateOfBirth']) {
    const validateUpdate = (update: Record<string, unknown>) => {
      const query = UserModel.findOneAndUpdate({}, update, { runValidators: true });
      return (query as any).validate(query.getUpdate(), query.getOptions(), false) as Promise<void>;
    };
    for (const date of [min, max, '2000-02-29']) await validateUpdate({ $set: { [path]: date } });
    for (const date of [beforeMin, future, '2023-02-29', '1900-02-29']) {
      await assert.rejects(validateUpdate({ $set: { [path]: date } }), mongoose.Error.ValidationError);
    }
    await validateUpdate({ $unset: { [path]: 1 } });
  }
});
test('validates talent vocabulary and multilingual custom strings', () => {
  assert.equal(TALENT_IDS.length, 24);
  assert.ok(parseStudentProfileBody({ ...valid, customTalents: ['  रोबोटिक्स  '] })?.customTalents[0] === 'रोबोटिक्स');
  for (const body of [
    { selectedTalents: ['unknown'] }, { selectedTalents: ['drawing', 'drawing'] },
    { customTalents: ['Music'] }, { customTalents: ['Art', 'art'] },
    { customTalents: [''] }, { customTalents: ['a'.repeat(51)] },
    { customTalents: Array(11).fill('A') }, { customTalents: [1] },
  ]) assert.equal(parseStudentProfileBody({ ...valid, ...body }), null);
});
test('rejects invalid revisions and malformed stored completion', () => {
  for (const expectedRevision of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '0']) assert.equal(parseStudentProfileBody({ ...valid, expectedRevision }), null);
  assert.equal(canonicalStudentProfile({ selectedTalents: [], customTalents: [], revision: 1, completedAt: 'fake' }).completed, false);
});
test('projects a hydrated embedded profile while hiding it from generic User serialization', () => {
  const user = new UserModel({ username: 'sample', role: 'student', passwordHash: 'hash', studentProfile: { gender: 'female', selectedTalents: ['drawing'], customTalents: [], revision: 2, completedAt: new Date('2020-01-01') } });
  assert.equal(canonicalStudentProfile(user.studentProfile).completed, true);
  assert.equal(canonicalStudentProfile(user.studentProfile).gender, 'female');
  assert.equal('studentProfile' in user.toObject(), false);
  assert.equal('studentProfile' in user.toJSON(), false);
});

const edit = { expectedRevision: 1, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [] };
test('edit contract requires every editable field and explicit clearing', () => {
  assert.deepEqual(parseStudentProfileEditBody(edit), { expectedRevision: 1, gender: undefined, dateOfBirth: undefined, selectedTalents: [], customTalents: [] });
  assert.equal(parseStudentProfileEditBody({ ...edit, gender: 'male', selectedTalents: ['music'] })?.gender, 'male');
  for (const key of Object.keys(edit)) {
    const body = { ...edit } as Record<string, unknown>;
    delete body[key];
    assert.equal(parseStudentProfileEditBody(body), null, `missing ${key}`);
  }
  for (const key of ['role', 'studentId', '_id', 'completedAt', 'passwordHash', 'mustChangePassword', 'studentOnboardingDraft', '$set', '__proto__', 'constructor', 'prototype']) {
    assert.equal(parseStudentProfileEditBody({ ...edit, [key]: 'x' }), null, key);
  }
  for (const body of [
    { gender: 'other' }, { gender: {} }, { dateOfBirth: '' }, { dateOfBirth: '2023-02-29' },
    { expectedRevision: -1 }, { expectedRevision: 1.5 }, { expectedRevision: Number.MAX_SAFE_INTEGER },
    { selectedTalents: ['unknown'] }, { selectedTalents: ['music', 'music'] }, { selectedTalents: [{}] },
    { customTalents: ['Music'] }, { customTalents: ['Art', 'art'] }, { customTalents: ['a'.repeat(51)] },
    { customTalents: Array(11).fill('Talent') }, { customTalents: [{ $set: 'x' }] },
  ]) assert.equal(parseStudentProfileEditBody({ ...edit, ...body }), null);
  assert.equal(parseStudentProfileEditBody(JSON.parse('{"__proto__":{},"expectedRevision":1,"gender":null,"dateOfBirth":null,"selectedTalents":[],"customTalents":[]}')), null);
  assert.deepEqual(parseStudentProfileEditBody({ ...edit, customTalents: ['  रोबोटिक्स  '] })?.customTalents, ['रोबोटिक्स']);
  assert.ok(parseStudentProfileEditBody({ ...edit, dateOfBirth: birthdayBounds().max }));
  assert.ok(parseStudentProfileEditBody({ ...edit, dateOfBirth: birthdayBounds().min }));
});

test('PATCH enforces session, role, completion, CSRF, atomic revision, and account rate limit without a database', async () => {
  const restores: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const original = target[key]; target[key] = value; restores.push(() => { target[key] = original; });
  };
  const ids = { student: new mongoose.Types.ObjectId().toString(), other: new mongoose.Types.ObjectId().toString(), admin: new mongoose.Types.ObjectId().toString(), forced: new mongoose.Types.ObjectId().toString(), incomplete: new mongoose.Types.ObjectId().toString() };
  type RecordUser = { role: 'student' | 'super_admin'; mustChangePassword: boolean; tokenVersion: number; studentProfile?: { gender?: 'male' | 'female'; dateOfBirth?: string; selectedTalents: string[]; customTalents: string[]; revision: number; completedAt?: Date }; studentName: string };
  const completed = () => ({ gender: 'female' as const, dateOfBirth: '2012-06-15', selectedTalents: ['drawing'], customTalents: ['Robotics'], revision: 1, completedAt: new Date('2025-01-01') });
  const users: Record<string, RecordUser> = {
    [ids.student]: { role: 'student', mustChangePassword: false, tokenVersion: 0, studentName: 'One', studentProfile: completed() },
    [ids.other]: { role: 'student', mustChangePassword: false, tokenVersion: 0, studentName: 'Two', studentProfile: completed() },
    [ids.admin]: { role: 'super_admin', mustChangePassword: false, tokenVersion: 0, studentName: 'Admin' },
    [ids.forced]: { role: 'student', mustChangePassword: true, tokenVersion: 0, studentName: 'Forced', studentProfile: completed() },
    [ids.incomplete]: { role: 'student', mustChangePassword: false, tokenVersion: 0, studentName: 'New', studentProfile: { selectedTalents: [], customTalents: [], revision: 0 } },
  };
  const tokens = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, generateAccessToken({ userId: id, sid: `session-${name}`, username: name, role: users[id].role, tokenVersion: 0 }).token]));
  tokens.studentSecond = generateAccessToken({ userId: ids.student, sid: 'session-student-second', username: 'student', role: 'student', tokenVersion: 0 }).token;
  const revoked = new Set<string>();
  const counts = new Map<string, number>();
  let writes = 0;
  let lastFilter: any;
  let lastUpdate: any;
  replace(mongoose.connection, 'readyState', 1);
  replace(UserModel, 'findById', (id: string) => ({ select() { return this; }, lean: async () => users[String(id)] ?? null }));
  replace(AuthSessionModel, 'findOne', (query: any) => ({ select() { return this; }, lean: async () => revoked.has(query.sid) ? null : { _id: 'active-session' } }));
  replace(UserModel, 'findOne', (query: any) => ({ select() { return Promise.resolve(users[String(query._id)] ?? null); } }));
  replace(UserModel, 'findOneAndUpdate', async (filter: any, update: any) => {
    lastFilter = filter; lastUpdate = update;
    const user = users[String(filter._id)];
    if (!user || filter.role !== 'student' || user.role !== 'student' || user.mustChangePassword || !user.studentProfile?.completedAt || filter['studentProfile.completedAt']?.$exists === false || user.studentProfile.revision !== filter['studentProfile.revision']) return null;
    writes++;
    const profile = user.studentProfile;
    for (const [key, value] of Object.entries(update.$set)) (profile as any)[key.replace('studentProfile.', '')] = value;
    for (const key of Object.keys(update.$unset)) delete (profile as any)[key.replace('studentProfile.', '')];
    profile.revision++;
    return { studentProfile: profile };
  });
  replace(sharedStore, 'checkRateLimit', async (key: string, max: number, windowMs: number) => {
    assert.equal(max, 10); assert.equal(windowMs, 60_000);
    const count = (counts.get(key) ?? 0) + 1; counts.set(key, count);
    return { allowed: count <= max, count, retryAfterSeconds: 37 };
  });
  const app = express();
  app.use('/api', createStudentProfileRouter());
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/student/profile`;
    const send = async (name: string | null, body: unknown, options: { cookie?: boolean; csrf?: boolean; method?: 'PUT' | 'PATCH'; raw?: string } = {}) => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (name) {
        if (options.cookie) headers.cookie = `${AUTH_COOKIE_NAMES.ACCESS_TOKEN}=${tokens[name]}; ${AUTH_COOKIE_NAMES.CSRF_TOKEN}=csrf`;
        else headers.authorization = `Bearer ${tokens[name]}`;
      }
      if (options.csrf) headers['x-csrf-token'] = 'csrf';
      return fetch(url, { method: options.method ?? 'PATCH', headers, body: options.raw ?? JSON.stringify(body) });
    };
    assert.equal((await send(null, edit)).status, 401);
    assert.equal((await send('admin', edit)).status, 403);
    assert.equal((await send('forced', edit)).status, 403);
    assert.equal((await send('incomplete', edit)).status, 409);
    assert.equal((await send('student', edit, { cookie: true })).status, 403);
    assert.equal((await send('student', { ...edit, role: 'super_admin' }, { cookie: true, csrf: true })).status, 400);
    const malformed = await send('student', edit, { raw: '{invalid' });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.headers.get('cache-control'), 'private, no-store');
    assert.equal((await send('student', edit, { raw: JSON.stringify({ ...edit, customTalents: ['x'.repeat(9000)] }) })).status, 413);
    revoked.add('session-student');
    assert.equal((await send('student', edit)).status, 401);
    revoked.clear();
    assert.equal(writes, 0);
    const success = await send('student', edit);
    assert.equal(success.status, 200);
    assert.equal(success.headers.get('cache-control'), 'private, no-store');
    assert.equal(((await success.json()) as any).studentProfile.revision, 2);
    assert.equal(writes, 1);
    assert.equal(users[ids.student].studentProfile?.gender, undefined);
    assert.equal(users[ids.student].studentProfile?.dateOfBirth, undefined);
    assert.deepEqual(users[ids.student].studentProfile?.selectedTalents, []);
    assert.equal(users[ids.student].studentProfile?.completedAt?.toISOString(), '2025-01-01T00:00:00.000Z');
    assert.equal(users[ids.student].studentName, 'One');
    assert.equal(lastFilter._id, ids.student);
    assert.equal(lastFilter.mustChangePassword, false);
    assert.equal(lastFilter['studentProfile.revision'], 1);
    assert.deepEqual(lastFilter.$expr, { $eq: [{ $ifNull: ['$tokenVersion', 0] }, 0] });
    assert.deepEqual(Object.keys(lastUpdate.$set).sort(), ['studentProfile.customTalents', 'studentProfile.selectedTalents']);
    assert.equal((await send('student', edit)).status, 409);
    const putBypass = await send('student', { ...edit, gender: 'male', expectedRevision: 2, complete: false }, { method: 'PUT' });
    assert.equal(putBypass.status, 409);
    assert.equal((await send('student', { ...edit, gender: 'male', expectedRevision: 2, complete: true }, { method: 'PUT' })).status, 409);
    assert.equal(users[ids.student].studentProfile?.gender, undefined);
    const concurrent = await Promise.all([send('other', edit), send('other', { ...edit, gender: 'male' })]);
    assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
    assert.equal(users[ids.other].studentName, 'Two');
    assert.equal((await send('student', { ...edit, expectedRevision: 2, studentId: ids.other })).status, 400);
    assert.equal((await send('student', { ...edit, expectedRevision: 2, $set: { role: 'super_admin' } })).status, 400);
    users[ids.student].studentProfile!.dateOfBirth = '0555-05-04';
    const legacy = await send('student', { ...edit, expectedRevision: 2 });
    assert.equal(legacy.status, 409);
    assert.equal(((await legacy.json()) as any).code, 'PROFILE_REVIEW_REQUIRED');
    assert.equal(users[ids.student].studentProfile?.dateOfBirth, '0555-05-04');
    users[ids.student].studentProfile!.dateOfBirth = undefined;
    const countBeforeLimit = counts.get(`student_profile_edit:${ids.student}`) ?? 0;
    for (let n = countBeforeLimit; n < 10; n++) assert.equal((await send('student', { ...edit, expectedRevision: 0 })).status, 409);
    const limited = await send('studentSecond', edit);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '37');
    assert.equal(limited.headers.get('cache-control'), 'private, no-store');
    assert.equal(writes, 2);
    assert.equal(counts.get(`student_profile_edit:${ids.other}`), 2);
  } finally {
    server.close(); await once(server, 'close');
    for (const restore of restores.reverse()) restore();
  }
});
