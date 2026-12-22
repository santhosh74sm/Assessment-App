import test from 'node:test';
import assert from 'node:assert/strict';
import type { StudentAssignmentView } from '../types.ts';
import { getAttemptPosition, saveStudentAnswer } from './studentAnswerSave.ts';

const pending = { questionId: 'q1', answer: 'A', writtenExplanation: 'Reason' };
const now = '2026-12-01T12:00:00.000Z';
const deadline = '2026-12-01T12:01:00.000Z';
const initial = {
  assignmentId: 'attempt', activeQuestionId: 'q1', timerVersion: 1,
  activeQuestionStartedAt: now, serverNow: now, activeQuestionDeadlineAt: deadline,
  activeQuestionIndex: 0, totalQuestions: 2,
  questions: [{ questionId: 'q1', timeAllowedSeconds: 60 }],
} as StudentAssignmentView;
const saved = {
  ...initial, activeQuestionId: 'q2', timerVersion: 2, activeQuestionIndex: 1,
  questions: [{ questionId: 'q2', timeAllowedSeconds: 60 }],
};
const success = {
  success: true, questionId: 'q1', timeTakenSeconds: 7, activeQuestionId: 'q2', timerVersion: 2,
  activeQuestionStartedAt: now, serverNow: now, activeQuestionDeadlineAt: deadline,
  activeQuestionIndex: 1, totalQuestions: 2, questions: saved.questions,
};

test('failed answer save retains the same server position and safely retries the original draft', async () => {
  const calls: string[] = [];
  const result = await saveStudentAnswer(initial, pending, false, async action => {
    calls.push(action);
    if (action === 'answer') throw new Error('write rejected');
    return initial;
  });
  assert.deepEqual(calls, ['answer', 'start']);
  assert.equal(result.stillPending, true);
  assert.equal(getAttemptPosition(result.attempt).index, 0);
  assert.equal(result.attempt.questions[0].questionId, 'q1');

  calls.length = 0;
  const retried = await saveStudentAnswer(result.attempt, pending, true, async (action, draft) => {
    calls.push(action);
    if (action === 'start') return initial;
    assert.deepEqual(draft, pending);
    return success;
  });
  assert.deepEqual(calls, ['start', 'answer']);
  assert.equal(retried.stillPending, false);
  assert.equal(getAttemptPosition(retried.attempt).index, 1);
  assert.deepEqual(retried.attempt.questions, saved.questions);
  assert.equal(retried.attempt.activeQuestionDeadlineAt, deadline);
});

test('lost, stale or incomplete answer response restores the committed answer and timer', async () => {
  for (const reply of [new Error('network'), new Error('409 conflict'), { success: true }]) {
    const calls: string[] = [];
    const result = await saveStudentAnswer(initial, pending, false, async action => {
      calls.push(action);
      if (action === 'start') return saved;
      if (reply instanceof Error) throw reply;
      return reply;
    });
    assert.deepEqual(calls, ['answer', 'start']);
    assert.equal(result.stillPending, false);
    assert.equal(getAttemptPosition(result.attempt).index, 1);
    assert.equal(result.attempt.questions[0].questionId, 'q2');
    assert.equal(result.attempt.timerVersion, 2);
    assert.equal(result.attempt.activeQuestionDeadlineAt, deadline);
  }
});

test('a retry checks for a prior commit even if the first reconciliation failed', async () => {
  await assert.rejects(saveStudentAnswer(initial, pending, false, async action => {
    throw new Error(action === 'answer' ? 'response lost' : 'paused');
  }), /paused/);
  const restored = await saveStudentAnswer(initial, pending, true, async action => {
    assert.equal(action, 'start');
    return saved;
  });
  assert.equal(restored.stillPending, false);
  assert.equal(getAttemptPosition(restored.attempt).index, 1);
  await assert.rejects(saveStudentAnswer(initial, pending, true, async action => {
    assert.equal(action, 'start');
    throw new Error('still paused');
  }), /still paused/);
});

test('expiry advances without treating the pending answer as saved', async () => {
  const result = await saveStudentAnswer(initial, pending, false, async action => {
    assert.equal(action, 'answer');
    return { ...success, expired: true, expiredQuestionId: 'q1', answerAccepted: false };
  });
  assert.equal(result.stillPending, false);
  assert.equal(result.attempt.questions[0].questionId, 'q2');
  assert.equal(getAttemptPosition(result.attempt).index, 1);
});

test('resume rejects an unknown active question or missing timed deadline', () => {
  assert.throws(() => getAttemptPosition({ ...initial, activeQuestionId: 'missing' }), /position/);
  assert.throws(() => getAttemptPosition({ ...initial, activeQuestionDeadlineAt: undefined }), /timer/);
  assert.throws(() => getAttemptPosition({ ...initial, questions: [initial.questions[0], { questionId: 'future' } as any] }), /position/);
});

test('uncommitted or stale next-question replies are reconciled with authoritative Resume', async () => {
  for (const reply of [
    { ...success, activeQuestionIndex: 0 },
    { ...success, timerVersion: 1 },
    { ...success, questions: [{ questionId: 'q2' }, { questionId: 'q3' }] },
  ]) {
    const result = await saveStudentAnswer(initial, pending, false, async action => action === 'answer' ? reply : initial);
    assert.equal(result.stillPending, true);
    assert.equal(result.attempt.activeQuestionId, 'q1');
    assert.equal(result.attempt.timerVersion, 1);
  }
});
