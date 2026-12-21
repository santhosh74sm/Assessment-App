import '../testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { finalizeOverdueAssignment, startAssessmentDeadlineWorker } from './assessmentDeadlineWorker.ts';
import { aggregateAssessmentScore } from './questionScoring.ts';

const deadline = new Date('2026-12-15T05:30:00.000Z'); // 11:00 AM IST
const saved = { questionId: 'q1', groupName: 'G', difficulty: 'Easy', content: 'Q1', points: 5,
  correctAnswer: 'A', studentAnswer: 'A', isCorrect: true, earnedPoints: 5, timeTakenSeconds: 10 } as const;
const unanswered = { questionId: 'q2', groupName: 'G', difficulty: 'Easy', content: 'Q2', points: 5,
  correctAnswer: 'B', studentAnswer: null, isCorrect: false, earnedPoints: 0, timeTakenSeconds: 0 } as const;
const assignment = (questions: unknown[] = [saved, unanswered], status = 'IN_PROGRESS') => ({
  _id: 'assignment-1', studentId: 'student-1', publishedTestId: 'publish-1',
  status, timerVersion: 2, questions,
});

test('strict deadline preserves only saved answers and scores unanswered questions as wrong', async () => {
  const score = aggregateAssessmentScore([saved, unanswered] as any);
  assert.equal(score.scoreOutOf100, 50);
  assert.equal(score.correctCount, 1);
  assert.equal(score.wrongCount, 1);
  assert.equal(aggregateAssessmentScore([unanswered] as any).scoreOutOf100, 0);
  let captured: any[] = [];
  const finalize = async (...args: any[]) => { captured = args; return { status: 'COMPLETED' }; };
  assert.equal(await finalizeOverdueAssignment(assignment(), deadline, deadline, finalize as any), true);
  assert.equal(captured[0].status, 'IN_PROGRESS');
  assert.equal(captured[0].timerVersion, 2);
  assert.equal(captured[1].$set.scoreOutOf100, 50);
  assert.equal(captured[1].$set.questions[1].studentAnswer, null);
  assert.equal(captured[1].$set.scheduledDeadlineAt, deadline);
  assert.equal(captured[1].$set.autoSubmittedAt, deadline);
  assert.equal(captured[5].$inc.completedCount, 1);
});

test('original aggregation honors stored partial marks and correctness without changing answers or explanations', async () => {
  const questions = [
    { ...saved, studentAnswer: 'B', isCorrect: true, earnedPoints: 2, writtenExplanation: 'saved explanation' },
    { ...unanswered, studentAnswer: 'B', isCorrect: false, earnedPoints: 0 },
  ];
  const before = structuredClone(questions);
  const score = aggregateAssessmentScore(questions as any);
  assert.equal(score.earnedPointsTotal, 2);
  assert.equal(score.correctCount, 1);
  assert.equal(score.wrongCount, 1);
  assert.equal(score.scoreOutOf100, 20);
  assert.equal(score.totalTime, 10);
  assert.deepEqual(questions, before);
  let captured: any[] = [];
  await finalizeOverdueAssignment(assignment(questions), deadline, deadline,
    (async (...args: any[]) => { captured = args; return {}; }) as any);
  assert.equal(captured[1].$set.scoreOutOf100, 20);
  assert.deepEqual(captured[1].$set.questions, before);
  assert.equal(aggregateAssessmentScore([{ ...saved, earnedPoints: null }] as any).earnedPointsTotal, 5);
  assert.equal(aggregateAssessmentScore([{ ...saved, earnedPoints: 0 }] as any).earnedPointsTotal, 0);
});

test('never-started and completed assignments stay unchanged; pre-deadline does nothing', async () => {
  let calls = 0;
  const finalize = async () => { calls++; return {}; };
  for (const status of ['NOT_STARTED', 'COMPLETED']) {
    assert.equal(await finalizeOverdueAssignment(assignment([], status), deadline, deadline, finalize as any), false);
  }
  assert.equal(await finalizeOverdueAssignment(assignment(), deadline, new Date(deadline.getTime() - 1), finalize as any), false);
  assert.equal(calls, 0);
});

test('duplicate workers rely on one conditional transactional completion', async () => {
  let status = 'IN_PROGRESS';
  let historyIncrements = 0;
  const finalize = async (...args: any[]) => {
    if (status !== args[0].status) return null;
    status = 'COMPLETED';
    historyIncrements++;
    return { status };
  };
  const results = await Promise.all([
    finalizeOverdueAssignment(assignment(), deadline, deadline, finalize as any),
    finalizeOverdueAssignment(assignment(), deadline, deadline, finalize as any),
  ]);
  assert.deepEqual(results, [true, false]);
  assert.equal(historyIncrements, 1);
});

test('worker runs recovery at startup without a browser and waits for its pass on shutdown', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let runs = 0;
  let scheduled = false;
  const stop = startAssessmentDeadlineWorker({
    process: async () => { runs++; await gate; return 0; },
    nextDeadline: async () => null,
    schedule: () => { scheduled = true; return 1 as unknown as ReturnType<typeof setTimeout>; },
  });
  assert.equal(runs, 1);
  let stopped = false;
  const shutdown = stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await shutdown;
  assert.equal(stopped, true);
  assert.equal(scheduled, false);
});

test('worker retries a failed pass and does not overlap executions', async () => {
  let runs = 0;
  let callback: (() => void) | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const stop = startAssessmentDeadlineWorker({
    process: async () => {
      runs++;
      if (runs === 1) throw new Error('simulated disconnect');
      await gate;
      return 0;
    },
    nextDeadline: async () => null,
    schedule: (fn) => { callback = fn; return 1 as unknown as ReturnType<typeof setTimeout>; },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(runs, 1);
  callback?.();
  callback?.();
  assert.equal(runs, 2);
  release();
  await stop();
});
