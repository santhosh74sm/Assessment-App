import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClientSession } from 'mongoose';
import { persistAssignmentScoreAndStatus } from './reports.ts';

function createScoreHarness(options: { statusError?: Error } = {}) {
  const committed = { assignmentScore: 20, statusScore: 20 };
  const session: any = {
    async withTransaction(callback: () => Promise<void>) {
      const pending = { ...committed };
      session.pending = pending;
      await callback();
      Object.assign(committed, pending);
    },
    async endSession() {},
  };
  const assignment = {
    publishedTestId: 'publish-1',
    studentId: 'student-1',
    scoreOutOf100: 88,
    async save(options: { session: ClientSession }) {
      assert.equal(options.session, session);
      session.pending.assignmentScore = this.scoreOutOf100;
    },
  };
  const updateStatus = async (identity: any, updates: any, activeSession?: ClientSession) => {
    assert.deepEqual(identity, { publishId: 'publish-1', studentId: 'student-1' });
    assert.deepEqual(updates, { scoreOutOf100: 88 });
    assert.equal(activeSession, session);
    if (options.statusError) throw options.statusError;
    session.pending.statusScore = updates.scoreOutOf100;
    return { matchedCount: 1 as const, modifiedCount: 1, updated: true as const };
  };
  return { committed, assignment, session, updateStatus };
}

test('manual score and student-status score commit in one session', async () => {
  const harness = createScoreHarness();
  await persistAssignmentScoreAndStatus(harness.assignment, 88, async () => harness.session, harness.updateStatus);
  assert.deepEqual(harness.committed, { assignmentScore: 88, statusScore: 88 });
});

test('missing or duplicate child status failure rolls back the manual assignment score', async () => {
  for (const message of ['missing student status', 'duplicate student status']) {
    const harness = createScoreHarness({ statusError: new Error(message) });
    await assert.rejects(
      persistAssignmentScoreAndStatus(harness.assignment, 88, async () => harness.session, harness.updateStatus),
      new RegExp(message),
    );
    assert.deepEqual(harness.committed, { assignmentScore: 20, statusScore: 20 });
  }
});
