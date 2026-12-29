import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalStudentProfile, parseStudentProfileBody, TALENT_IDS } from './studentProfile.ts';
import { UserModel } from '../../database/models.ts';
import { birthdayBounds } from '../../shared/studentBirthday.ts';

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
