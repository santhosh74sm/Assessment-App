import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalStudentProfile, parseStudentProfileBody, TALENT_IDS } from './studentProfile.ts';
import { UserModel } from '../../database/models.ts';

const valid = { expectedRevision: 0, complete: true, selectedTalents: [], customTalents: [] };
test('accepts empty completion and clearing', () => {
  assert.ok(parseStudentProfileBody(valid));
  assert.equal(parseStudentProfileBody({ ...valid, gender: null, dateOfBirth: null })?.gender, undefined);
  assert.equal(canonicalStudentProfile(undefined).revision, 0);
});
test('rejects unknown and protected fields', () => {
  for (const key of ['role', 'passwordHash', 'studentId', 'completedAt', 'revision', '$set', '__proto__']) {
    assert.equal(parseStudentProfileBody({ ...valid, [key]: 'x' }), null);
  }
});
test('validates calendar dates and gender', () => {
  for (const dateOfBirth of ['2012-02-30', '1900-02-29', '2024-13-01', '2024-1-01', '9999-01-01']) {
    assert.equal(parseStudentProfileBody({ ...valid, dateOfBirth }), null);
  }
  assert.ok(parseStudentProfileBody({ ...valid, dateOfBirth: '2000-02-29' }));
  assert.equal(parseStudentProfileBody({ ...valid, gender: 'other' }), null);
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
