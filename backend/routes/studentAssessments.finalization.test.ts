import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import type { ClientSession } from 'mongoose';
import {
  AuthSessionModel,
  PublishHistoryModel,
  PublishHistoryStudentsModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
} from '../../database/models.ts';
import {
  createStudentAssessmentsRouter,
  finalizeCompletedAssignmentWithHistory,
  markAssignmentIncomplete,
  startAssignmentWithStudentStatus,
  validateResumedStudentStatus,
  AssessmentStatusConflictError,
  formatCompletionHistory,
  validateStudentAnswerValue,
  type AssignmentHistoryFinalizationDependencies,
} from './studentAssessments.ts';
import { finalizeOverdueAssignment } from '../services/assessmentDeadlineWorker.ts';

test('completion history uses IST date and time independent of server timezone', () => {
  const instant = new Date('2026-12-15T18:45:00Z');
  const original = process.env.TZ;
  try {
    process.env.TZ = 'UTC';
    assert.equal(instant.getTimezoneOffset(), 0);
    const utc = formatCompletionHistory(instant);
    const normal = new Date('2026-12-10T04:05:00Z');
    const normalUtc = formatCompletionHistory(normal);
    process.env.TZ = 'Asia/Kolkata';
    assert.equal(instant.getTimezoneOffset(), -330);
    const ist = formatCompletionHistory(instant);
    assert.deepEqual(utc, { completionDate: '2026-12-16', completionTime: '12:15:00 AM' });
    assert.deepEqual(ist, utc);
    assert.deepEqual(formatCompletionHistory(normal), normalUtc);
    assert.deepEqual(normalUtc, {
      completionDate: '2026-12-10', completionTime: '9:35:00 AM',
    });
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

interface State {
  assignment: Record<string, any> | null;
  history: Record<string, any> | null;
  statuses: Array<Record<string, any>>;
}

function createHarness(options: {
  missingHistory?: boolean;
  statusRows?: number;
  failStatusUpdate?: boolean;
  assignmentStatus?: string;
  exitType?: string | null;
  concurrentStatusChange?: string;
} = {}) {
  const state: State = {
    assignment: {
      _id: 'assignment-1', studentId: 'student-1', publishedTestId: 'publish-1',
      status: options.assignmentStatus || 'IN_PROGRESS',
      exitType: options.exitType ?? null,
      lockedAt: null,
      timerVersion: 2, activeQuestionId: 'question-1', questions: [],
    },
    history: options.missingHistory ? null : { publishId: 'publish-1', completedCount: 0, incompleteCount: 0 },
    statuses: Array.from({ length: options.statusRows ?? 1 }, () => ({
      _id: 'status-1', publishId: 'publish-1', studentId: 'student-1',
      status: 'IN_PROGRESS', scoreOutOf100: 0,
    })),
  };
  let queue = Promise.resolve();
  let createCalls = 0;
  let incompleteTransitionFilter: Record<string, any> | undefined;
  const startSession = async () => {
    const session: any = {
      state: undefined as State | undefined,
      async withTransaction(callback: () => Promise<unknown>) {
        let release!: () => void;
        const previous = queue;
        queue = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        const draft = structuredClone(state);
        session.state = draft;
        try {
          const result = await callback();
          state.assignment = draft.assignment;
          state.history = draft.history;
          state.statuses = draft.statuses;
          return result;
        } finally {
          release();
        }
      },
      async endSession() {},
    };
    return session as ClientSession;
  };
  const assignmentModel = {
    async findOneAndUpdate(filter: Record<string, any>, update: Record<string, any>, { session }: { session: ClientSession }) {
      const draft = (session as any).state as State;
      const assignment = draft.assignment;
      if (update.$set?.status === 'INCOMPLETE') incompleteTransitionFilter = structuredClone(filter);
      if (assignment && update.$set?.status === 'INCOMPLETE' && options.concurrentStatusChange) {
        assignment.status = options.concurrentStatusChange;
      }
      if (!assignment || Object.entries(filter).some(([key, value]) => assignment[key] !== value)) return null;
      Object.assign(assignment, update.$set || {});
      for (const [key, value] of Object.entries(update.$inc || {})) assignment[key] = (assignment[key] || 0) + Number(value);
      return structuredClone(assignment);
    },
    findOne(filter: Record<string, any>) {
      return {
        async session(session: ClientSession) {
          const draft = (session as any).state as State;
          if (!draft.assignment) return null;
          if (draft.assignment._id !== filter._id || draft.assignment.studentId !== filter.studentId) return null;
          return structuredClone(draft.assignment);
        },
      };
    },
  };
  const historyModel = {
    async updateOne(filter: Record<string, any>, update: Record<string, any>, { session }: { session: ClientSession }) {
      const history = ((session as any).state as State).history;
      if (!history || history.publishId !== filter.publishId) return { matchedCount: 0 };
      for (const [key, value] of Object.entries(update.$inc || {})) history[key] = (history[key] || 0) + Number(value);
      return { matchedCount: 1 };
    },
  };
  const dependencies = {
    startSession,
    assignmentModel,
    historyModel,
    async findStudentStatus(identity: any, session?: ClientSession) {
      const matches = ((session as any)?.state as State | undefined)?.statuses || state.statuses;
      const rows = matches.filter((row) => row.publishId === identity.publishId && (row.studentId === identity.studentId || row.uniqueStudentId === identity.studentId));
      if (!rows.length) throw new Error('Missing student status record');
      if (rows.length > 1) throw new Error('Duplicate student status records');
      return rows[0];
    },
    async updateStudentStatus(identity: any, updates: Record<string, any>, session: ClientSession) {
      const draft = (session as any).state as State;
      const rows = draft.statuses.filter((row) => row.publishId === identity.publishId && (row.studentId === identity.studentId || row.uniqueStudentId === identity.studentId));
      if (!rows.length) throw new Error('Missing student status record');
      if (rows.length > 1) throw new Error('Duplicate student status records');
      if (options.failStatusUpdate) throw new Error('simulated child update failure');
      Object.assign(rows[0], updates);
      createCalls++;
      return { matchedCount: 1 };
    },
  } as unknown as AssignmentHistoryFinalizationDependencies;
  return {
    state,
    dependencies,
    get statusWriteCalls() { return createCalls; },
    get incompleteTransitionFilter() { return incompleteTransitionFilter; },
  };
}

const assignmentFilter = {
  _id: 'assignment-1', studentId: 'student-1', status: 'IN_PROGRESS',
  activeQuestionId: 'question-1', timerVersion: 2,
};
const studentIdentity = { publishId: 'publish-1', studentId: 'student-1' };
const historyFilter = { publishId: 'publish-1' };

function completionCall(harness: ReturnType<typeof createHarness>) {
  const completedAt = new Date('2026-12-15T18:45:00Z');
  return finalizeCompletedAssignmentWithHistory(
    assignmentFilter,
    { $set: { status: 'COMPLETED', scoreOutOf100: 100, completedAt }, $inc: { timerVersion: 1 } },
    studentIdentity,
    { status: 'COMPLETED', scoreOutOf100: 100, ...formatCompletionHistory(completedAt) },
    historyFilter,
    { $inc: { completedCount: 1 } },
    harness.dependencies,
  );
}

function startCall(harness: ReturnType<typeof createHarness>) {
  return startAssignmentWithStudentStatus(
    { _id: 'assignment-1', status: 'NOT_STARTED' },
    { $set: { status: 'IN_PROGRESS', startedAt: new Date('2026-12-15T04:00:00Z') }, $inc: { timerVersion: 1 } },
    studentIdentity,
    harness.dependencies,
  );
}

test('assessment start updates assignment and child status in the same transaction', async () => {
  const harness = createHarness();
  harness.state.assignment!.status = 'NOT_STARTED';
  const result = await startCall(harness);
  assert.equal(result?.status, 'IN_PROGRESS');
  assert.equal(harness.state.statuses[0].status, 'IN_PROGRESS');
  assert.equal(harness.statusWriteCalls, 1);
  assert.equal('studentsStatus' in harness.state.history!, false);
});

test('start resets deadline processing in the same transaction', async () => {
  const harness = createHarness();
  harness.state.assignment!.status = 'NOT_STARTED';
  let touched = 0;
  harness.dependencies.markPublicationForDeadline = async (publishId, session) => {
    assert.equal(publishId, 'publish-1');
    assert.ok(session);
    touched++;
    return { matchedCount: 1 };
  };
  await startCall(harness);
  assert.equal(touched, 1);
});

test('missing or duplicate child status rolls back assessment start', async () => {
  for (const statusRows of [0, 2]) {
    const harness = createHarness({ statusRows });
    harness.state.assignment!.status = 'NOT_STARTED';
    await assert.rejects(startCall(harness));
    assert.equal(harness.state.assignment?.status, 'NOT_STARTED');
    assert.equal(harness.statusWriteCalls, 0);
  }
});

test('resume validates the existing IN_PROGRESS row without creating or updating a child status', async () => {
  const harness = createHarness();
  const status = await validateResumedStudentStatus(studentIdentity, harness.dependencies);
  assert.equal(status.status, 'IN_PROGRESS');
  assert.equal(harness.statusWriteCalls, 0);
  await assert.rejects(
    validateResumedStudentStatus(studentIdentity, {
      ...harness.dependencies,
      findStudentStatus: async () => ({ status: 'COMPLETED' }),
    }),
    AssessmentStatusConflictError,
  );
});

test('completion atomically updates assignment, child score and status, and parent counter', async () => {
  const harness = createHarness();
  const result = await completionCall(harness);
  assert.equal(result?.status, 'COMPLETED');
  assert.equal(harness.state.assignment?.status, 'COMPLETED');
  assert.equal(harness.state.statuses[0].status, 'COMPLETED');
  assert.equal(harness.state.statuses[0].scoreOutOf100, 100);
  assert.equal(harness.state.assignment?.completedAt.toISOString(), '2026-12-15T18:45:00.000Z');
  assert.equal(harness.state.statuses[0].completionDate, '2026-12-16');
  assert.equal(harness.state.statuses[0].completionTime, '12:15:00 AM');
  assert.equal(harness.state.history?.completedCount, 1);
  assert.equal('studentsStatus' in harness.state.history!, false);
});

test('missing and duplicate child status roll back completion and parent counter', async () => {
  for (const statusRows of [0, 2]) {
    const harness = createHarness({ statusRows });
    await assert.rejects(completionCall(harness));
    assert.equal(harness.state.assignment?.status, 'IN_PROGRESS');
    assert.equal(harness.state.history?.completedCount, 0);
  }
});

test('child update failure rolls back assignment and parent counter', async () => {
  const harness = createHarness({ failStatusUpdate: true });
  await assert.rejects(completionCall(harness), /simulated child update failure/);
  assert.equal(harness.state.assignment?.status, 'IN_PROGRESS');
  assert.equal(harness.state.history?.completedCount, 0);
});

test('repeated and concurrent completion requests increment the parent counter once', async () => {
  const harness = createHarness();
  const results = await Promise.all([completionCall(harness), completionCall(harness)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(harness.state.assignment?.status, 'COMPLETED');
  assert.equal(harness.state.history?.completedCount, 1);
  assert.equal(await completionCall(harness), null);
});

test('SA-03 manual submit and deadline finalization race preserves the single winning completion', async () => {
  for (const winner of ['deadline', 'manual'] as const) {
    const harness = createHarness();
    const question = { questionId: 'question-1', groupName: 'G', difficulty: 'Easy',
      content: 'Q', options: ['A', 'B'], points: 5, correctAnswer: 'A',
      studentAnswer: null, writtenExplanation: '', isCorrect: false,
      earnedPoints: 0, timeTakenSeconds: 0 };
    Object.assign(harness.state.assignment!, {
      questions: [question], activeQuestionStartedAt: new Date(Date.now() - 1000),
      activeQuestionDeadlineAt: null,
    });
    const deadlineSnapshot = structuredClone(harness.state.assignment);
    const restores: Array<() => void> = [];
    const replace = (target: any, key: string, value: any) => {
      const prior = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { configurable: true, writable: true, value });
      restores.push(() => prior ? Object.defineProperty(target, key, prior) : delete target[key]);
    };
    const noOp = (_req: any, _res: any, next: () => void) => next();
    const router = createStudentAssessmentsRouter({
      parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
      requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
    });
    const submitRoute = (router as any).stack.find((layer: any) =>
      layer.route?.path === '/student/tests/:assignmentId/submit').route;
    let submitCalls = 0;
    const submit = async () => {
      submitCalls++;
      let status = 200;
      let body: any;
      const req: any = { user: { role: 'student', studentId: 'student-1', username: 'student-1' },
        params: { assignmentId: 'assignment-1' },
        body: { answers: [{ questionId: 'question-1', answer: 'A', writtenExplanation: 'Manual answer' }] } };
      const res: any = { status(code: number) { status = code; return this; },
        json(value: any) { body = value; return this; } };
      await submitRoute.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
      return { status, body };
    };
    let releaseRead!: () => void;
    let readStarted!: () => void;
    const readSignal = new Promise<void>((resolve) => { readStarted = resolve; });
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    let releaseWrite!: () => void;
    let writeStarted!: () => void;
    const writeSignal = new Promise<void>((resolve) => { writeStarted = resolve; });
    const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve; });
    let statusWrites = 0;
    try {
      replace(mongoose, 'startSession', harness.dependencies.startSession);
      replace(StudentTestAssignmentModel, 'findOne', async () => {
        const snapshot = structuredClone(harness.state.assignment);
        if (winner === 'deadline') { readStarted(); await readGate; }
        return snapshot;
      });
      replace(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }));
      replace(StudentTestAssignmentModel, 'findOneAndUpdate', async (...args: any[]) => {
        if (winner === 'manual') { writeStarted(); await writeGate; }
        return harness.dependencies.assignmentModel.findOneAndUpdate(...args);
      });
      replace(PublishHistoryModel, 'updateOne', (...args: any[]) =>
        harness.dependencies.historyModel.updateOne(...args));
      replace(PublishHistoryStudentsModel, 'find', () => {
        let session: any;
        return { session(value: any) { session = value; return this; },
          exec: async () => session.state.statuses };
      });
      replace(PublishHistoryStudentsModel, 'updateOne', async (filter: any, update: any, options: any) => {
        const row = options.session.state.statuses.find((status: any) =>
          status._id === filter._id && status.publishId === filter.publishId && status.studentId === filter.studentId);
        if (!row) return { matchedCount: 0 };
        Object.assign(row, update.$set);
        statusWrites++;
        return { matchedCount: 1, modifiedCount: 1 };
      });
      const auto = () => finalizeOverdueAssignment(
        deadlineSnapshot, new Date(0), new Date(1),
        ((...args: any[]) => (finalizeCompletedAssignmentWithHistory as any)(...args, harness.dependencies)) as any,
      );
      if (winner === 'deadline') {
        const pendingSubmit = submit();
        await readSignal;
        assert.equal(await auto(), true);
        releaseRead();
        const losingSubmit = await pendingSubmit;
        assert.equal(losingSubmit.status, 409);
        assert.equal(losingSubmit.body.error, 'The assessment changed in another session. Refresh to see its latest status.');
      } else {
        const pendingSubmit = submit();
        await writeSignal;
        const pendingAuto = auto();
        releaseWrite();
        const winningSubmit = await pendingSubmit;
        assert.equal(winningSubmit.status, 200);
        assert.equal(winningSubmit.body.status, 'COMPLETED');
        assert.equal(winningSubmit.body.scoreOutOf100, 100);
        assert.equal(await pendingAuto, false);
      }
      assert.equal(submitCalls, 1);
      assert.equal(harness.state.assignment?.status, 'COMPLETED');
      assert.equal(harness.state.assignment?.scoreOutOf100, winner === 'manual' ? 100 : 0);
      assert.equal(harness.state.assignment?.questions[0].studentAnswer, winner === 'manual' ? 'A' : null);
      assert.equal(harness.state.assignment?.questions[0].writtenExplanation, winner === 'manual' ? 'Manual answer' : '');
      assert.equal(harness.state.statuses[0].status, 'COMPLETED');
      assert.equal(harness.state.statuses[0].scoreOutOf100, winner === 'manual' ? 100 : 0);
      assert.equal(harness.state.history?.completedCount, 1);
      assert.equal(harness.statusWriteCalls + statusWrites, 1);
    } finally {
      releaseRead();
      releaseWrite();
      restores.reverse().forEach((restore) => restore());
    }
  }
});

test('missing parent Publish History aborts completion', async () => {
  const harness = createHarness({ missingHistory: true });
  await assert.rejects(completionCall(harness), /Publish History record or student status entry is missing/);
  assert.equal(harness.state.assignment?.status, 'IN_PROGRESS');
  assert.equal(harness.state.statuses[0].status, 'IN_PROGRESS');
});

test('IN_PROGRESS to EXIT atomically updates assignment, student status, and parent counter', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-15T18:45:00Z') });
  const harness = createHarness();
  const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies);
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(harness.state.assignment?.status, 'INCOMPLETE');
  assert.equal(harness.state.statuses[0].status, 'INCOMPLETE');
  assert.equal(harness.state.statuses[0].exitType, 'EXIT');
  assert.equal(harness.state.assignment?.lockedAt.toISOString(), '2026-12-15T18:45:00.000Z');
  assert.equal(harness.state.statuses[0].completionDate, '2026-12-16');
  assert.equal(harness.state.statuses[0].completionTime, '12:15:00 AM');
  assert.equal(harness.state.history?.incompleteCount, 1);
  assert.equal(harness.incompleteTransitionFilter?.status, 'IN_PROGRESS');
});

test('IN_PROGRESS to LOGOUT preserves LOGOUT as the terminal exit type', async () => {
  const harness = createHarness();
  const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'LOGOUT', undefined, harness.dependencies);
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(harness.state.assignment?.status, 'INCOMPLETE');
  assert.equal(harness.state.assignment?.exitType, 'LOGOUT');
  assert.equal(harness.state.statuses[0].exitType, 'LOGOUT');
});

test('IN_PROGRESS to LOCK uses the existing EXIT terminal behavior', async () => {
  const harness = createHarness();
  const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', 'Assessment security lock', harness.dependencies);
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(harness.state.assignment?.status, 'INCOMPLETE');
  assert.equal(harness.state.assignment?.exitType, 'EXIT');
});

test('NOT_STARTED exit and lock transitions conflict without changing assignment or history', async () => {
  for (const transition of ['EXIT', 'LOCK'] as const) {
    const harness = createHarness({ assignmentStatus: 'NOT_STARTED' });
    const beforeAssignment = structuredClone(harness.state.assignment);
    const beforeStatus = structuredClone(harness.state.statuses[0]);
    const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', transition, harness.dependencies);
    assert.equal('error' in result && result.code, 409, `${transition} should conflict`);
    assert.deepEqual(harness.state.assignment, beforeAssignment);
    assert.deepEqual(harness.state.statuses[0], beforeStatus);
    assert.equal(harness.state.history?.incompleteCount, 0);
  }
});

test('repeated EXIT or LOGOUT on INCOMPLETE conflicts without changing terminal metadata', async () => {
  const harness = createHarness();
  await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies);
  const beforeAssignment = structuredClone(harness.state.assignment);
  const beforeStatus = structuredClone(harness.state.statuses[0]);
  for (const exitType of ['EXIT', 'LOGOUT'] as const) {
    const result = await markAssignmentIncomplete('assignment-1', 'student-1', exitType, undefined, harness.dependencies);
    assert.equal('error' in result && result.code, 409);
  }
  assert.deepEqual(harness.state.assignment, beforeAssignment);
  assert.deepEqual(harness.state.statuses[0], beforeStatus);
  assert.equal(harness.state.history?.incompleteCount, 1);
});

test('COMPLETED and LOCKED_INCOMPLETE transitions conflict without changing data', async () => {
  for (const status of ['COMPLETED', 'LOCKED_INCOMPLETE']) {
    const harness = createHarness({ assignmentStatus: status, exitType: 'LOGOUT' });
    const beforeAssignment = structuredClone(harness.state.assignment);
    const beforeStatus = structuredClone(harness.state.statuses[0]);
    const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies);
    assert.equal('error' in result && result.code, 409);
    assert.deepEqual(harness.state.assignment, beforeAssignment);
    assert.deepEqual(harness.state.statuses[0], beforeStatus);
    assert.equal(harness.state.history?.incompleteCount, 0);
  }
});

test('missing or duplicate status aborts incomplete finalization', async () => {
  for (const statusRows of [0, 2]) {
    const harness = createHarness({ statusRows });
    await assert.rejects(markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies));
    assert.equal(harness.state.assignment?.status, 'IN_PROGRESS');
    assert.equal(harness.state.history?.incompleteCount, 0);
  }
});

test('incomplete status update failure rolls back assignment and parent counter', async () => {
  const harness = createHarness({ failStatusUpdate: true });
  await assert.rejects(markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies));
  assert.equal(harness.state.assignment?.status, 'IN_PROGRESS');
  assert.equal(harness.state.history?.incompleteCount, 0);
});

test('concurrent exit and lock requests cannot overwrite terminal metadata', async () => {
  const harness = createHarness();
  const results = await Promise.all([
    markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', 'Student exit', harness.dependencies),
    markAssignmentIncomplete('assignment-1', 'student-1', 'LOGOUT', 'Lock request', harness.dependencies),
  ]);
  assert.equal(results.filter((result) => !('error' in result)).length, 1);
  assert.equal(results.filter((result) => 'error' in result && result.code === 409).length, 1);
  assert.equal(harness.state.assignment?.status, 'INCOMPLETE');
  assert.equal(harness.state.statuses[0].status, 'INCOMPLETE');
  assert.equal(harness.state.assignment?.exitType, harness.state.statuses[0].exitType);
  assert.equal(harness.state.history?.incompleteCount, 1);
});

test('atomic status predicate rejects an exit after a concurrent state change', async () => {
  const harness = createHarness({ concurrentStatusChange: 'COMPLETED' });
  const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies);
  assert.equal('error' in result && result.code, 409);
  assert.equal(harness.state.assignment?.status, 'COMPLETED');
  assert.equal(harness.state.assignment?.exitType, null);
  assert.equal(harness.state.assignment?.lockedAt, null);
  assert.equal(harness.state.statuses[0].status, 'IN_PROGRESS');
  assert.equal(harness.state.history?.incompleteCount, 0);
});

test('answer submission remains an assignment-only write path with rate limiting intact', () => {
  const source = readFileSync(new URL('./studentAssessments.ts', import.meta.url), 'utf8');
  const answerStart = source.indexOf("router.post('/student/tests/:assignmentId/answer'");
  const submitStart = source.indexOf('// Final Test Submission', answerStart);
  const answerHandler = source.slice(answerStart, submitStart);
  assert.notEqual(answerStart, -1);
  assert.match(answerHandler, /answerRateLimiter/);
  assert.match(answerHandler, /StudentTestAssignmentModel\.findOneAndUpdate/);
  assert.doesNotMatch(answerHandler, /updateStudentStatus|PublishHistoryStudentsModel/);
});

test('SA-02 validates supported intermediate answer shapes against stored question data', () => {
  const base = { questionId: 'q', content: 'Prompt', groupName: 'Group', difficulty: 'Easy',
    studentAnswer: null, timeTakenSeconds: 0 } as any;
  const single = { ...base, options: ['A', 'B'], answerType: 'single' };
  const multiple = { ...base, options: ['A', 'B', 'C'], answerType: 'multiple' };
  const ranking = { ...base, options: ['First', 'Second'], isRanking: true };
  const text = { ...base, options: [], defaultInput: true };
  for (const [question, answer] of [
    [single, 'B'], [multiple, ['A']], [multiple, ['A', 'B']], [multiple, ['B', 'A']],
    [ranking, [{ id: 'stmt-0', text: 'First', rank: 1 }, { id: 'stmt-1', text: 'Second', rank: 2 }]],
    [text, 'typed answer'], [single, null], [multiple, []],
  ] as const) assert.equal(validateStudentAnswerValue(question, answer, 'answer'), null);
  for (const [question, answer] of [
    [single, 'unknown'], [single, ['A']], [single, { key: 'A' }], [single, 1], [single, []],
    [multiple, ['unknown']], [multiple, ['A', 1]], [multiple, 'A'],
    [multiple, ['A', 'A']], [multiple, ['A', 'B', 'A']],
    [{ ...multiple, options: ['A', 'a', 'B'] }, ['A', 'a']],
    [ranking, [{ id: 'stmt-1', text: 'First', rank: 1 }, { id: 'stmt-0', text: 'Second', rank: 2 }]],
    [ranking, [{ id: 'stmt-0', text: 'First', rank: 2 }, { id: 'stmt-1', text: 'Second', rank: 1 }]],
    [text, { nested: 'answer' }], [text, 'x'.repeat(20_001)],
  ] as const) assert.notEqual(validateStudentAnswerValue(question, answer, 'answer'), null);
  assert.equal(validateStudentAnswerValue(single, 'B', 'answer'), null, 'a valid incorrect selection remains acceptable');
  assert.equal(validateStudentAnswerValue({ ...single, images: [{ role: 'option', optionIndex: 0 }] }, 'A', 'answer'), null);
});

test('SA-02 shares final-submit value checks while preserving legacy final formats', () => {
  const q = { options: ['A', 'B', 'C'], answerType: 'multiple' } as any;
  assert.equal(validateStudentAnswerValue(q, ['A'], 'submit'), null);
  assert.equal(validateStudentAnswerValue(q, ['A', 'B'], 'submit'), null);
  assert.equal(validateStudentAnswerValue(q, ['B', 'A'], 'submit'), null);
  assert.equal(validateStudentAnswerValue(q, 'A,B', 'submit'), null);
  assert.equal(validateStudentAnswerValue(q, [], 'submit'), null);
  assert.equal(validateStudentAnswerValue(q, 'A', 'submit'), null);
  assert.notEqual(validateStudentAnswerValue(q, ['A', 'A'], 'submit'), null);
  assert.notEqual(validateStudentAnswerValue(q, 'A,A', 'submit'), null);
  assert.notEqual(validateStudentAnswerValue({ ...q, options: ['A', 'a', 'B'] }, 'A,a', 'submit'), null);
  assert.notEqual(validateStudentAnswerValue(q, ['unknown'], 'submit'), null);
  const source = readFileSync(new URL('./studentAssessments.ts', import.meta.url), 'utf8');
  const answerHandler = source.slice(source.indexOf("router.post('/student/tests/:assignmentId/answer'"), source.indexOf('// Final Test Submission'));
  assert.ok(answerHandler.indexOf('if (deadline && requestReceivedAt') < answerHandler.indexOf("validateStudentAnswerValue(qItem, answer, 'answer')"));
  assert.ok(answerHandler.indexOf("validateStudentAnswerValue(qItem, answer, 'answer')") < answerHandler.indexOf('evaluateQuestionCorrectness(qItem, answer)'));
  assert.ok(answerHandler.indexOf("validateStudentAnswerValue(qItem, answer, 'answer')") < answerHandler.indexOf('StudentTestAssignmentModel.findOneAndUpdate'));
  assert.match(answerHandler, /writtenExplanation\.length > MAX_STUDENT_ANSWER_TEXT/);
});

test('SA-02 invalid intermediate answers leave attempt and history state unchanged', async () => {
  const restore: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restore.push(() => previous ? Object.defineProperty(target, key, previous) : delete target[key]);
  };
  const noOp = (_req: any, _res: any, next: () => void) => next();
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
    requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const route = (router as any).stack.find((layer: any) => layer.route?.path === '/student/tests/:assignmentId/answer').route;
  const assignment = {
    _id: 'own', studentId: 'student-A', publishedTestId: 'publication-A', status: 'IN_PROGRESS',
    activeQuestionId: 'q1', activeQuestionStartedAt: new Date(), activeQuestionDeadlineAt: null,
    timerVersion: 3, scoreOutOf100: 0, questions: [
      { questionId: 'q1', content: 'Question', options: ['A', 'B', 'C'], answerType: 'multiple', correctAnswer: 'A, C', points: 5, studentAnswer: null, timeTakenSeconds: 0 },
      { questionId: 'q2', content: 'Next', options: ['A'], answerType: 'single', studentAnswer: null, timeTakenSeconds: 0 },
    ],
  };
  const before = structuredClone(assignment);
  let writes = 0;
  try {
    replace(StudentTestAssignmentModel, 'findOne', async (filter: any) => filter._id === 'own' && filter.studentId === 'student-A' ? assignment : null);
    replace(StudentTestAssignmentModel, 'findOneAndUpdate', () => { writes++; throw new Error('Invalid answer must not write'); });
    replace(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }));
    for (const body of [
      { questionId: 'q1', answer: 'unknown' }, { questionId: 'q1', answer: ['unknown'] },
      { questionId: 'q1', answer: 'A', writtenExplanation: { bad: true } },
      { questionId: 'q1', answer: 'A', writtenExplanation: 'x'.repeat(20_001) },
      { questionId: 'q1', answer: ['A', 'A'] },
      { questionId: 'q1', answer: ['A', 'B', 'A'] },
    ]) {
      let status = 200;
      let payload: any;
      const req: any = { user: { role: 'student', studentId: 'student-A', username: 'student-A' }, params: { assignmentId: 'own' }, body };
      const res: any = { status(code: number) { status = code; return this; }, json(value: any) { payload = value; return this; } };
      await route.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
      assert.equal(status, 400);
      assert.ok(payload.error);
      assert.equal(payload.questions, undefined);
      assert.equal(writes, 0);
      assert.deepEqual(assignment, before);
    }
  } finally { for (const undo of restore.reverse()) undo(); }
});

test('SA-02 valid incorrect intermediate answer saves and advances without leaking correctness', async () => {
  const restore: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restore.push(() => previous ? Object.defineProperty(target, key, previous) : delete target[key]);
  };
  const noOp = (_req: any, _res: any, next: () => void) => next();
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
    requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const route = (router as any).stack.find((layer: any) => layer.route?.path === '/student/tests/:assignmentId/answer').route;
  const assignment = {
    _id: 'own', studentId: 'student-A', publishedTestId: 'publication-A', status: 'IN_PROGRESS',
    activeQuestionId: 'q1', activeQuestionStartedAt: new Date(), activeQuestionDeadlineAt: null,
    timerVersion: 3, questions: [
      { questionId: 'q1', content: 'Question', options: ['A', 'B'], answerType: 'single', correctAnswer: 'A', points: 5, studentAnswer: null, timeTakenSeconds: 0 },
      { questionId: 'q2', content: 'Next', options: ['A'], answerType: 'single', correctAnswer: 'A', points: 9, studentAnswer: null, timeTakenSeconds: 0 },
    ],
  };
  let writes = 0;
  try {
    replace(StudentTestAssignmentModel, 'findOne', async () => assignment);
    replace(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }));
    replace(StudentTestAssignmentModel, 'findOneAndUpdate', async (filter: any, update: any) => {
      writes++;
      assert.equal(filter.studentId, 'student-A');
      assert.equal(filter.activeQuestionId, 'q1');
      assert.equal(filter.timerVersion, 3);
      assert.equal(update.$set['questions.0.studentAnswer'], 'B');
      assert.equal(update.$set['questions.0.isCorrect'], false);
      assert.equal(update.$set['questions.0.earnedPoints'], 0);
      assert.equal(update.$set['questions.0.writtenExplanation'], 'Reason');
      assert.equal(update.$set.activeQuestionId, 'q2');
      assert.equal(update.$inc.timerVersion, 1);
      return { ...assignment, activeQuestionId: 'q2', activeQuestionStartedAt: new Date(), timerVersion: 4 };
    });
    let status = 200;
    let payload: any;
    const req: any = { user: { role: 'student', studentId: 'student-A', username: 'student-A' },
      params: { assignmentId: 'own' }, body: { questionId: 'q1', answer: 'B', writtenExplanation: 'Reason' } };
    const res: any = { status(code: number) { status = code; return this; }, set() { return this; }, json(value: any) { payload = value; return this; } };
    await route.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
    assert.equal(status, 200);
    assert.equal(writes, 1);
    assert.equal(payload.success, true);
    assert.equal(payload.activeQuestionId, 'q2');
    assert.equal(payload.timerVersion, 4);
    assert.equal(payload.activeQuestionIndex, 1);
    assert.equal(payload.totalQuestions, 2);
    assert.equal(payload.questions.length, 1);
    assert.equal(payload.questions[0].questionId, 'q2');
    assert.equal(payload.questions[0].correctAnswer, undefined);
    assert.equal(payload.questions[0].points, undefined);
    assert.equal(payload.isCorrect, undefined);
    assert.equal(payload.earnedPoints, undefined);
  } finally { for (const undo of restore.reverse()) undo(); }
});

test('P5-01 duplicate final selections stop before transaction and history updates', async () => {
  const restore: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restore.push(() => previous ? Object.defineProperty(target, key, previous) : delete target[key]);
  };
  const noOp = (_req: any, _res: any, next: () => void) => next();
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
    requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const route = (router as any).stack.find((layer: any) => layer.route?.path === '/student/tests/:assignmentId/submit').route;
  const assignment = {
    _id: 'own', studentId: 'student-A', publishedTestId: 'publication-A', status: 'IN_PROGRESS',
    activeQuestionId: 'q1', activeQuestionStartedAt: new Date(), activeQuestionDeadlineAt: null,
    timerVersion: 4, questions: [{ questionId: 'q1', options: ['A', 'B', 'C'], answerType: 'multiple',
      correctAnswer: 'A, B', points: 5, studentAnswer: null, timeTakenSeconds: 0 }],
  };
  const before = structuredClone(assignment);
  let transactions = 0;
  try {
    replace(StudentTestAssignmentModel, 'findOne', async () => assignment);
    replace(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }));
    replace(mongoose, 'startSession', async () => { transactions++; throw new Error('Invalid submission reached transaction'); });
    replace(StudentTestAssignmentModel, 'findOneAndUpdate', () => assert.fail('Invalid submission reached persistence'));
    replace(PublishHistoryModel, 'updateOne', () => assert.fail('Invalid submission changed history'));
    for (const answer of [['A', 'A'], 'A,A', ['A', 'B', 'A']]) {
      let status = 200;
      let payload: any;
      const req: any = { user: { role: 'student', studentId: 'student-A', username: 'student-A' },
        params: { assignmentId: 'own' }, body: { answers: [{ questionId: 'q1', answer }] } };
      const res: any = { status(code: number) { status = code; return this; }, json(value: any) { payload = value; return this; } };
      await route.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
      assert.equal(status, 400);
      assert.match(payload.error, /duplicate multiple-choice selections/);
      assert.equal(transactions, 0);
      assert.deepEqual(assignment, before);
    }
  } finally { for (const undo of restore.reverse()) undo(); }
});

test('P5-02 question expiry advances without exposing next-question points or answer', async () => {
  const restore: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restore.push(() => previous ? Object.defineProperty(target, key, previous) : delete target[key]);
  };
  const noOp = (_req: any, _res: any, next: () => void) => next();
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
    requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const route = (router as any).stack.find((layer: any) => layer.route?.path === '/student/tests/:assignmentId/answer').route;
  const assignment = {
    _id: 'own', studentId: 'student-A', publishedTestId: 'publication-A', status: 'IN_PROGRESS',
    activeQuestionId: 'q1', activeQuestionStartedAt: new Date(Date.now() - 2000),
    activeQuestionDeadlineAt: new Date(Date.now() - 1000), timerVersion: 3,
    questions: [
      { questionId: 'q1', timeAllowedSeconds: 1, studentAnswer: null, points: 5 },
      { questionId: 'q2', content: 'Next', options: ['A'], correctAnswer: 'A', points: 9, studentAnswer: null },
      { questionId: 'q3', content: 'Future', options: ['B'], correctAnswer: 'B', points: 11, studentAnswer: null },
    ],
  };
  let writes = 0;
  try {
    replace(StudentTestAssignmentModel, 'findOne', async () => assignment);
    replace(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }));
    replace(StudentTestAssignmentModel, 'findOneAndUpdate', async (_filter: any, update: any) => {
      writes++;
      assert.equal(update.$set['questions.0.studentAnswer'], undefined);
      assert.equal(update.$set['questions.0.timeTakenSeconds'], 1);
      return { ...assignment, ...update.$set, activeQuestionId: 'q2', timerVersion: 4 };
    });
    let payload: any;
    const req: any = { user: { role: 'student', studentId: 'student-A', username: 'student-A' },
      params: { assignmentId: 'own' }, body: { questionId: 'q1', answer: 'A' } };
    const res: any = { set() { return this; }, json(value: any) { payload = value; return this; } };
    await route.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
    assert.equal(writes, 1);
    assert.equal(payload.expired, true);
    assert.equal(payload.answerAccepted, false);
    assert.equal(payload.activeQuestionId, 'q2');
    assert.deepEqual(payload.questions.map((q: any) => q.questionId), ['q2']);
    assert.equal(payload.questions[0].points, undefined);
    assert.equal(payload.questions[0].correctAnswer, undefined);
    assert.equal(assignment.questions[1].points, 9);
  } finally { for (const undo of restore.reverse()) undo(); }
});

test('SA-04 final submission keeps closed question logs and explanations authoritative', async () => {
  const restore: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restore.push(() => previous ? Object.defineProperty(target, key, previous) : delete target[key]);
  };
  const noOp = (_req: any, _res: any, next: () => void) => next();
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
    requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const route = (router as any).stack.find((layer: any) => layer.route?.path === '/student/tests/:assignmentId/submit').route;
  const closed = [
    { questionId: 'q1', options: ['A', 'B'], correctAnswer: 'A', studentAnswer: 'A', writtenExplanation: 'Committed', isCorrect: true, earnedPoints: 5, timeTakenSeconds: 3, points: 5 },
    { questionId: 'q2', options: ['A', 'B'], correctAnswer: 'A', studentAnswer: null, writtenExplanation: '', isCorrect: false, earnedPoints: 0, timeTakenSeconds: 4, points: 5 },
    { questionId: 'q3', options: ['A', 'B'], correctAnswer: 'A', studentAnswer: null, timeTakenSeconds: 5, points: 5 },
  ];
  const assignment = {
    _id: 'own', studentId: 'student-A', publishedTestId: 'publication-A', status: 'IN_PROGRESS',
    activeQuestionId: 'q4', activeQuestionStartedAt: new Date(), activeQuestionDeadlineAt: null,
    timerVersion: 4, questions: [...closed, { questionId: 'q4', options: ['A', 'B'], correctAnswer: 'A', studentAnswer: null, timeTakenSeconds: 0, points: 5 }],
  };
  const originalClosed = structuredClone(closed);
  const stopBeforeWrite = new Error('captured finalization update');
  let captured: any;
  try {
    replace(StudentTestAssignmentModel, 'findOne', async () => structuredClone(assignment));
    replace(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }));
    replace(mongoose, 'startSession', async () => ({ withTransaction: async (run: () => unknown) => run(), endSession() {} }));
    replace(StudentTestAssignmentModel, 'findOneAndUpdate', async (_filter: any, update: any) => {
      captured = update;
      throw stopBeforeWrite;
    });
    for (const answers of [
      [{ questionId: 'q4', answer: 'B', writtenExplanation: 'Final' }],
      [{ questionId: 'q1', answer: 'B', writtenExplanation: 'Changed' }, { questionId: 'q2', answer: null, writtenExplanation: 'Added' }, { questionId: 'q3', answer: null, writtenExplanation: 'Added' }, { questionId: 'q4', answer: 'B', writtenExplanation: '' }],
      [{ questionId: 'q1', answer: 'B', writtenExplanation: '' }, { questionId: 'q4', answer: 'B' }],
    ]) {
      captured = null;
      const req: any = { user: { role: 'student', studentId: 'student-A', username: 'student-A' }, params: { assignmentId: 'own' }, body: { answers } };
      const res: any = { status() { return this; }, json() { return this; } };
      await route.stack.at(-1).handle(req, res, (error: unknown) => {
        assert.ok(error, 'the mocked transaction should stop before writing');
      });
      assert.ok(captured);
      assert.deepEqual(captured.$set.questions.slice(0, 3), originalClosed);
      assert.equal(captured.$set.questions[3].studentAnswer, 'B');
      assert.equal(captured.$set.questions[3].writtenExplanation, answers.at(-1)?.writtenExplanation ?? (answers.length === 1 ? 'Final' : undefined));
      assert.deepEqual(assignment.questions.slice(0, 3), originalClosed);
    }
    for (const explanation of [{ unexpected: true }, 'x'.repeat(20_001)]) {
      captured = null;
      let status = 200;
      const req: any = { user: { role: 'student', studentId: 'student-A', username: 'student-A' },
        params: { assignmentId: 'own' }, body: { answers: [{ questionId: 'q4', answer: 'B', writtenExplanation: explanation }] } };
      const res: any = { status(code: number) { status = code; return this; }, json() { return this; } };
      await route.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
      assert.equal(status, 400);
      assert.equal(captured, null);
    }
    assignment.activeQuestionDeadlineAt = new Date(Date.now() - 1000) as any;
    (assignment.questions[3] as any).timeAllowedSeconds = 1;
    (assignment.questions[3] as any).writtenExplanation = 'Before expiry';
    captured = null;
    const expiredReq: any = { user: { role: 'student', studentId: 'student-A', username: 'student-A' },
      params: { assignmentId: 'own' }, body: { answers: [{ questionId: 'q4', answer: 'B', writtenExplanation: 'Late edit' }] } };
    await route.stack.at(-1).handle(expiredReq, { status() { return this; }, json() { return this; } } as any,
      (error: unknown) => { assert.ok(error); });
    assert.ok(captured);
    assert.equal(captured.$set.questions[3].writtenExplanation, 'Before expiry');
    assert.deepEqual(captured.$set.questions.slice(0, 3), originalClosed);
  } finally { for (const undo of restore.reverse()) undo(); }
});

test('final submission passes the same timestamp to the assignment and history formatter', () => {
  const source = readFileSync(new URL('./studentAssessments.ts', import.meta.url), 'utf8');
  const submit = source.slice(source.indexOf("router.post('/student/tests/:assignmentId/submit'"));
  assert.match(submit, /const completedAt = new Date\(\);\s+const completionHistory = formatCompletionHistory\(completedAt\);/);
  assert.match(submit, /finalizeCompletedAssignmentWithHistory\([\s\S]*?\$set: \{[^}]*\bcompletedAt,[^}]*\}[\s\S]*?status: 'COMPLETED',\s+scoreOutOf100: finalScore,\s+\.\.\.completionHistory,/);
});

test('deadline completion is separate from explicit incomplete exits and locks', () => {
  const source = readFileSync(new URL('./studentAssessments.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /markAssignmentIncomplete\(a\._id\.toString\(\), a\.studentId, 'EXIT', 'Assessment testing window has expired'\)/);
  assert.match(source, /markAssignmentIncomplete\(assignmentId, studentId, requestedExitType, reason\)/);
  assert.match(source, /markAssignmentIncomplete\(assignmentId, studentId, exitType, reason\)/);
  assert.match(source, /'LOGOUT',\s*'Student logged out during active assessment'/);
});

test('foreign and missing assignment IDs have identical student route responses', async () => {
  const restores: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restores.push(() => previous ? Object.defineProperty(target, key, previous) : delete target[key]);
  };
  const noOp = (_req: any, _res: any, next: () => void) => next();
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
    requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const invoke = async (action: string, assignmentId: string, role = 'student') => {
    const route = (router as any).stack.find((layer: any) =>
      layer.route?.path === `/student/tests/:assignmentId/${action}`).route;
    let status = 200;
    let body: any;
    const req: any = {
      user: { role, studentId: 'student-A', username: 'student-A' },
      params: { assignmentId },
      body: { studentId: 'student-B', schoolId: 'other-school', publishedTestId: 'other-publication', questionId: 'foreign-question' },
    };
    const res: any = {
      status(code: number) { status = code; return this; },
      json(value: any) { body = value; return this; },
    };
    await route.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
    return { status, body };
  };
  let assignmentReads = 0;
  let downstreamReads = 0;
  let writes = 0;
  const assignments = new Map<string, any>([
    ['own', { _id: 'own', studentId: 'student-A', schoolId: 'school-A', publishedTestId: 'publication-A', status: 'COMPLETED' }],
  ]);
  for (const scenario of ['start', 'resume', 'answer', 'submit', 'exit', 'lock']) {
    for (const [school, schoolId] of [['same', 'school-A'], ['other', 'school-B']]) {
      const id = `foreign-${school}-school-${scenario}`;
      assignments.set(id, { _id: id, studentId: 'student-B', schoolId, publishedTestId: 'publication-B', status: 'IN_PROGRESS' });
    }
  }
  try {
    replace(mongoose, 'startSession', async () => ({ withTransaction: (run: () => unknown) => run(), endSession() {} }));
    replace(StudentTestAssignmentModel, 'findOne', (filter: any) => {
      assert.deepEqual(filter, { _id: filter._id, studentId: 'student-A' });
      assignmentReads++;
      const candidate = assignments.get(filter._id);
      const value = candidate?.studentId === filter.studentId ? candidate : null;
      return { session: async () => value, then: (resolve: (value: any) => unknown) => Promise.resolve(value).then(resolve) };
    });
    replace(StudentTestAssignmentModel, 'findById', () => { downstreamReads++; throw new Error('Unscoped assignment read'); });
    replace(StudentTestAssignmentModel, 'findOneAndUpdate', () => { writes++; throw new Error('Unexpected write'); });
    replace(PublishedTestModel, 'findById', async () => {
      downstreamReads++;
      return { startDate: 'Today', endDate: 'Open' };
    });

    for (const [scenario, action] of [
      ['start', 'start'], ['resume', 'start'], ['answer', 'answer'],
      ['submit', 'submit'], ['exit', 'exit'], ['lock', 'lock'],
    ]) {
      const sameSchool = await invoke(action, `foreign-same-school-${scenario}`);
      const otherSchool = await invoke(action, `foreign-other-school-${scenario}`);
      const missing = await invoke(action, `missing-${scenario}`);
      assert.deepEqual(sameSchool, missing, scenario);
      assert.deepEqual(otherSchool, missing, scenario);
      assert.deepEqual(missing, {
        status: 404,
        body: { error: 'Assessment not found', code: 'ASSESSMENT_NOT_FOUND' },
      });
    }
    assert.equal(downstreamReads, 0);
    assert.equal(writes, 0);
    assert.equal(assignmentReads, 24);
    for (const action of ['start', 'answer', 'submit']) {
      assert.equal((await invoke(action, 'own')).status, 400);
    }
    assert.equal(downstreamReads, 3);
    for (const action of ['exit', 'lock']) {
      assert.equal((await invoke(action, 'own')).status, 409);
    }
    assert.equal((await invoke('start', 'own', 'super_admin')).status, 403);
  } finally {
    restores.reverse().forEach(restore => restore());
  }
});

test('SA-05 student logout counts only confirmed INCOMPLETE transitions and revokes session', async () => {
  const restores: Array<() => void> = [];
  const replace = (target: any, key: string, value: any) => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    restores.push(() => previous ? Object.defineProperty(target, key, previous) : delete target[key]);
  };
  const noOp = (_req: any, _res: any, next: () => void) => next();
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: noOp, parseJson5MiB: noOp, answerRateLimiter: noOp,
    requireStudentRole: () => noOp, getServerAuthoritativeNow: () => new Date('2026-12-01T10:00:00Z'), escapeRegExp: value => value,
  });
  const route = (router as any).stack.find((layer: any) => layer.route?.path === '/student/logout').route;

  const assignments = new Map<string, any>([
    ['a-ok', { _id: 'a-ok', studentId: 'student-1', publishedTestId: 'pub-open', status: 'IN_PROGRESS', exitType: null, questions: [] }],
    ['a-race-completed', { _id: 'a-race-completed', studentId: 'student-1', publishedTestId: 'pub-open', status: 'IN_PROGRESS', exitType: null, questions: [] }],
    ['a-already-incomplete', { _id: 'a-already-incomplete', studentId: 'student-1', publishedTestId: 'pub-open', status: 'INCOMPLETE', exitType: 'EXIT', questions: [] }],
    ['a-expired', { _id: 'a-expired', studentId: 'student-1', publishedTestId: 'pub-expired', status: 'IN_PROGRESS', exitType: null, questions: [] }],
  ]);
  const statuses = new Map<string, any>([
    ['pub-open', { _id: 'st-1', publishId: 'pub-open', studentId: 'student-1', status: 'IN_PROGRESS', exitType: null }],
    ['pub-expired', { _id: 'st-2', publishId: 'pub-expired', studentId: 'student-1', status: 'IN_PROGRESS', exitType: null }],
  ]);
  const history = { publishId: 'pub-open', incompleteCount: 0, completedCount: 0 };
  let revoked = 0;
  let clearedCookies = 0;
  let studentQueryCount = 0;

  try {
    replace(mongoose.connection, 'readyState', 1);
    replace(mongoose, 'startSession', async () => ({ withTransaction: async (fn: () => unknown) => fn(), endSession: async () => {} }));
    replace(AuthSessionModel, 'deleteOne', async () => { revoked++; return { deletedCount: 1 }; });
    replace(PublishedTestModel, 'findById', (id: string) => {
      const value = id === 'pub-expired'
        ? { _id: 'pub-expired', startDate: '2026-11-01', startTime: '12:00 AM', endDate: '2026-11-02', endTime: '11:59 PM' }
        : { _id: 'pub-open', startDate: 'Today', endDate: 'Open' };
      return { session: async () => value, then: (resolve: (v: any) => unknown) => Promise.resolve(value).then(resolve) };
    });
    replace(StudentTestAssignmentModel, 'find', async () => {
      studentQueryCount++;
      // Simulate stale initial query returning active, raced, already-incomplete, and expired assignments.
      return ['a-ok', 'a-race-completed', 'a-already-incomplete', 'a-expired'].map((id) => assignments.get(id));
    });
    replace(StudentTestAssignmentModel, 'findOne', (filter: any) => ({
      session: async () => {
        const current = assignments.get(filter._id);
        return current && current.studentId === filter.studentId ? structuredClone(current) : null;
      },
    }));
    replace(StudentTestAssignmentModel, 'findOneAndUpdate', async (filter: any, update: any) => {
      const current = assignments.get(filter._id);
      if (filter._id === 'a-race-completed') {
        // Simulate concurrent completion finishing between read and atomic update.
        current.status = 'COMPLETED';
        return null;
      }
      if (!current || current.studentId !== filter.studentId || current.status !== filter.status) return null;
      Object.assign(current, update.$set);
      return structuredClone(current);
    });
    replace(PublishHistoryStudentsModel, 'find', (filter: any) => {
      const row = statuses.get(filter.publishId);
      const rows = row ? [row] : [];
      return {
        session: () => ({ exec: async () => rows }),
        exec: async () => rows,
      };
    });
    replace(PublishHistoryStudentsModel, 'updateOne', async (filter: any, update: any) => {
      const row = [...statuses.values()].find((r) => r._id === filter._id);
      if (!row) return { matchedCount: 0 };
      Object.assign(row, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    });
    replace(PublishHistoryModel, 'updateOne', async (filter: any, update: any) => {
      if (filter.publishId !== history.publishId) return { matchedCount: 0 };
      history.incompleteCount += update.$inc?.incompleteCount || 0;
      return { matchedCount: 1 };
    });

    const invokeLogout = async (role: string) => {
      let status = 200;
      let body: any;
      const req: any = { user: { role, sid: 'sid-1', userId: 'u-1', studentId: 'student-1', username: 'student-1' } };
      const res: any = {
        status(code: number) { status = code; return this; },
        clearCookie() { clearedCookies++; return this; },
        json(value: any) { body = value; return this; },
      };
      await route.stack.at(-1).handle(req, res, (error: unknown) => { if (error) throw error; });
      return { status, body };
    };

    const studentRes = await invokeLogout('student');
    assert.equal(studentRes.status, 200);
    assert.equal(studentRes.body.success, true);
    assert.equal(studentRes.body.markedIncompleteCount, 1);
    assert.equal(assignments.get('a-ok').status, 'INCOMPLETE');
    assert.equal(assignments.get('a-ok').exitType, 'LOGOUT');
    assert.equal(assignments.get('a-race-completed').status, 'COMPLETED');
    assert.equal(assignments.get('a-race-completed').exitType, null);
    assert.equal(assignments.get('a-already-incomplete').exitType, 'EXIT');
    assert.equal(assignments.get('a-expired').status, 'IN_PROGRESS');
    assert.equal(history.incompleteCount, 1);
    assert.equal(revoked, 1);
    assert.equal(clearedCookies, 3);

    const beforeAdminQueries = studentQueryCount;
    const adminRes = await invokeLogout('super_admin');
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.body.success, true);
    assert.equal(studentQueryCount, beforeAdminQueries);
    assert.equal(revoked, 2);
    assert.equal(clearedCookies, 6);
  } finally {
    restores.reverse().forEach(restore => restore());
  }
});
