import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UserModel } from '../../database/models.ts';
import { canonicalOnboardingDraft, parseOnboardingDraftBody } from './studentOnboardingDraft.ts';
import { birthdayBounds } from '../../shared/studentBirthday.ts';

const writeId = '7e9b63dd-f95e-4b57-a2e8-a4f273a66b93';
const valid = { step: 3, gender: 'female', dateOfBirth: null, selectedTalents: ['drawing'], customTalents: ['Robotics'], expectedRevision: 0, writeId };

test('draft accepts all steps and optional empty choices', () => {
  for (let step = 0; step <= 3; step++) {
    const parsed = parseOnboardingDraftBody({ step, gender: null, dateOfBirth: null, selectedTalents: [], customTalents: [], expectedRevision: 0, writeId });
    assert.equal(parsed?.step, step);
    assert.equal(parsed?.gender, undefined);
    assert.equal(parsed?.dateOfBirth, undefined);
  }
  assert.equal(parseOnboardingDraftBody(valid)?.customTalents[0], 'Robotics');
});

test('draft rejects unknown fields, bad steps, revisions, IDs and invalid profile values', () => {
  for (const body of [
    { ...valid, role: 'super_admin' }, { ...valid, userId: 'other' }, { ...valid, complete: true },
    { ...valid, step: -1 }, { ...valid, step: 4 }, { ...valid, step: 5 }, { ...valid, step: 2.5 },
    { ...valid, expectedRevision: -1 }, { ...valid, writeId: 'invalid' },
    { ...valid, dateOfBirth: '2024-02-30' }, { ...valid, dateOfBirth: '0555-05-04' }, { ...valid, dateOfBirth: '1800-01-01' }, { ...valid, selectedTalents: ['unknown'] },
    { ...valid, customTalents: ['Music'] },
  ]) assert.equal(parseOnboardingDraftBody(body), null);
});
test('draft accepts the inclusive date bounds and restores an old birthday for correction or Skip', () => {
  const { min, max } = birthdayBounds();
  assert.equal(parseOnboardingDraftBody({ ...valid, dateOfBirth: min })?.dateOfBirth, min);
  assert.equal(parseOnboardingDraftBody({ ...valid, dateOfBirth: max })?.dateOfBirth, max);
  const stored = { schemaVersion: 1, step: 3, dateOfBirth: '0555-05-04', selectedTalents: [], customTalents: [], revision: 2, updatedAt: new Date(), writeId };
  assert.equal(canonicalOnboardingDraft(stored)?.dateOfBirth, '0555-05-04');
  const user = new UserModel({ username: 'birthday-draft-test', role: 'student', passwordHash: 'hash', studentOnboardingDraft: stored });
  assert.ok(user.validateSync());
});

test('database schema rejects removed Review step', () => {
  const user = new UserModel({ username: 'removed-review-step', role: 'student', passwordHash: 'hash', studentOnboardingDraft: { schemaVersion: 1, step: 4, selectedTalents: [], customTalents: [], revision: 1, updatedAt: new Date(), writeId } });
  assert.ok(user.validateSync());
  assert.equal(canonicalOnboardingDraft(user.studentOnboardingDraft), null);
});

test('draft is canonicalized and excluded from generic User serialization', () => {
  const stored = { schemaVersion: 1, step: 3, gender: 'female', selectedTalents: ['drawing'], customTalents: [], revision: 2, updatedAt: new Date('2025-01-01'), writeId };
  const user = new UserModel({ username: 'sample', role: 'student', passwordHash: 'hash', studentOnboardingDraft: stored });
  assert.equal(canonicalOnboardingDraft(user.studentOnboardingDraft)?.revision, 2);
  assert.equal(canonicalOnboardingDraft(user.studentOnboardingDraft)?.step, 3);
  assert.equal('studentOnboardingDraft' in user.toObject(), false);
  assert.equal('studentOnboardingDraft' in user.toJSON(), false);
  assert.equal(canonicalOnboardingDraft({ ...stored, step: 5 }), null);
});
