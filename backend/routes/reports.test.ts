import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClientSession } from 'mongoose';
import mongoose from 'mongoose';
import { StudentTestAssignmentModel } from '../../database/models.ts';
import type { QuestionAttemptLog } from '../types.ts';
import { calculateReviewedTotals, createReportsRouter, normalizeReportImages, persistAssignmentScoreAndStatus } from './reports.ts';
import { isStudentReportResponse } from '../../src/components/StudentReportDetailView.tsx';

test('historical report images omit nullable optional metadata without changing valid values', () => {
  const images = [
    { id: 'question', url: '/question', role: 'question', order: 0, caption: null, optionIndex: null },
    { id: 'option', url: '/option', role: 'option', order: 1, caption: 'Choice', optionIndex: 0 },
    { id: 'missing', url: '/missing', role: 'question', order: 2 },
    { id: 'invalid', url: '/invalid', role: 'question', order: 3, caption: 4 },
  ];
  assert.deepEqual(normalizeReportImages(images), [
    { id: 'question', url: '/question', role: 'question', order: 0 },
    images[1], images[2], images[3],
  ]);
  assert.equal(images[0].caption, null, 'historical source data is not mutated');
  const response = { student: null, timeline: [{ assignmentId: 'assignment', status: 'COMPLETED',
    questions: [{ studentAnswer: ['A'], points: null, timeAllowedSeconds: null,
      images: normalizeReportImages(images.slice(0, 3)) }] }] };
  assert.equal(isStudentReportResponse(response), true);
  assert.equal(isStudentReportResponse({ ...response, timeline: [{ ...response.timeline[0],
    questions: [{ ...response.timeline[0].questions[0], studentAnswer: { L: 'R' } }] }] }), false);
  assert.equal(isStudentReportResponse({ ...response, timeline: [{ ...response.timeline[0],
    questions: [{ ...response.timeline[0].questions[0], images: images.slice(0, 1) }] }] }), false);
  assert.equal(isStudentReportResponse({ ...response, timeline: [{ ...response.timeline[0],
    questions: [{ ...response.timeline[0].questions[0], images: normalizeReportImages(images.slice(3)) }] }] }), false);
});

function item(fields: Partial<QuestionAttemptLog>): QuestionAttemptLog {
  return { questionId: 'q', groupName: 'A', difficulty: 'Easy', content: 'Q',
    studentAnswer: null, timeTakenSeconds: 0, ...fields };
}

const auto = item({ questionId: 'auto', points: 10, correctAnswer: 'A', isCorrect: true, earnedPoints: 10 });

test('manual recalculation excludes ungraded awards and preserves automatic scoring without overrides', () => {
  const ungraded = item({ assessorScore: 5 });
  assert.deepEqual(calculateReviewedTotals([auto, ungraded]), {
    earnedPointsTotal: 10, finalScore: 100, correctCount: 1, wrongCount: 0,
  });
  assert.equal(calculateReviewedTotals([ungraded])?.finalScore, 0);
  assert.equal(calculateReviewedTotals([{ ...auto, assessorScore: 0 }])?.finalScore, 0);
  assert.equal(calculateReviewedTotals([{ ...auto, assessorScore: null }])?.finalScore, 100);
  assert.equal(calculateReviewedTotals([{ ...auto, assessorScore: 11 }]), null);
  assert.equal(calculateReviewedTotals([{ ...auto, earnedPoints: 11 }]), null);
});

test('manual score handler rejects invalid awards before persistence and accepts zero through full credit', async (t) => {
  const router = createReportsRouter({
    parseJson1MiB: (_req, _res, next) => next(),
    parseStudentListPagination: () => null, escapeRegExp: s => s, formatDocs: () => [],
  });
  const handler = router.stack.find(layer => String(layer.route?.path).endsWith('/score'))?.route?.stack.at(-1)?.handle;
  assert.ok(handler);
  let assignment: any;
  t.mock.method(StudentTestAssignmentModel, 'findById', async () => assignment);
  // Stop at the transaction boundary. The commit and rollback tests below exercise persistence.
  const sessions = t.mock.method(mongoose, 'startSession', async () => ({
    async withTransaction() {}, async endSession() {},
  }));
  const cases: [unknown, unknown, number?][] = [
    [10, 5, 75], [10, 10, 100], [10, 0, 50], [10, '2.5', 63],
    [10, 11], [10, -1], [0, 5], [0, 0], [undefined, 5], [null, 5],
    ['invalid', 5], [-1, 5], [Infinity, 5], [NaN, 5], [true, 1],
    [10, NaN], [10, Infinity], [10, 'Infinity'], [10, 'bad'], [10, ' '],
    [10, false], [10, [5]], [10, null], [10, undefined],
  ];
  for (const [points, score, expected] of cases) {
    const target = item({ points: points as number });
    assignment = { _id: 'a', questions: [auto, target], markModified() {} };
    const before = sessions.mock.callCount();
    let status = 200;
    let forwarded: unknown;
    const response = { status(code: number) { status = code; return this; }, json() {} };
    const request = { params: { assignmentId: 'a', questionId: 'q' }, body: { score },
      user: { role: 'super_admin', userId: 'reviewer', sid: 'test', username: 'reviewer' } };
    await handler(request as unknown as Parameters<typeof handler>[0],
      response as Parameters<typeof handler>[1], (error: unknown) => { forwarded = error; });
    assert.equal(forwarded, undefined);
    if (expected === undefined) {
      assert.equal(status, 400);
      assert.equal(target.assessorScore, undefined);
      assert.equal(assignment.scoreOutOf100, undefined);
      assert.equal(sessions.mock.callCount(), before);
    } else {
      assert.equal(status, 200);
      assert.equal(sessions.mock.callCount(), before + 1);
      assert.equal(assignment.scoreOutOf100, expected);
      assert.equal(target.assessorScore, Number(score));
    }
  }
});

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
