import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ClientSession } from 'mongoose';
import {
  finalizeCompletedAssignmentWithHistory,
  markAssignmentIncomplete,
  startAssignmentWithStudentStatus,
  validateResumedStudentStatus,
  AssessmentStatusConflictError,
  type AssignmentHistoryFinalizationDependencies,
} from './studentAssessments.ts';

interface State {
  assignment: Record<string, any> | null;
  history: Record<string, any> | null;
  statuses: Array<Record<string, any>>;
}

function createHarness(options: { missingHistory?: boolean; statusRows?: number; failStatusUpdate?: boolean } = {}) {
  const state: State = {
    assignment: {
      _id: 'assignment-1', studentId: 'student-1', publishedTestId: 'publish-1',
      status: 'IN_PROGRESS', timerVersion: 2, activeQuestionId: 'question-1', questions: [],
    },
    history: options.missingHistory ? null : { publishId: 'publish-1', completedCount: 0, incompleteCount: 0 },
    statuses: Array.from({ length: options.statusRows ?? 1 }, () => ({
      _id: 'status-1', publishId: 'publish-1', studentId: 'student-1',
      status: 'IN_PROGRESS', scoreOutOf100: 0,
    })),
  };
  let queue = Promise.resolve();
  let createCalls = 0;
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
      if (!assignment || Object.entries(filter).some(([key, value]) => assignment[key] !== value)) return null;
      Object.assign(assignment, update.$set || {});
      for (const [key, value] of Object.entries(update.$inc || {})) assignment[key] = (assignment[key] || 0) + Number(value);
      return structuredClone(assignment);
    },
    findById() {
      return {
        async session(session: ClientSession) {
          const draft = (session as any).state as State;
          if (!draft.assignment) return null;
          const document = draft.assignment;
          document.save = async () => { delete document.save; };
          return document;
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
  return { state, dependencies, get statusWriteCalls() { return createCalls; } };
}

const assignmentFilter = {
  _id: 'assignment-1', studentId: 'student-1', status: 'IN_PROGRESS',
  activeQuestionId: 'question-1', timerVersion: 2,
};
const studentIdentity = { publishId: 'publish-1', studentId: 'student-1' };
const historyFilter = { publishId: 'publish-1' };

function completionCall(harness: ReturnType<typeof createHarness>) {
  return finalizeCompletedAssignmentWithHistory(
    assignmentFilter,
    { $set: { status: 'COMPLETED', scoreOutOf100: 100 }, $inc: { timerVersion: 1 } },
    studentIdentity,
    { status: 'COMPLETED', scoreOutOf100: 100, completionDate: '2026-12-15', completionTime: '10:00 AM' },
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

test('missing parent Publish History aborts completion', async () => {
  const harness = createHarness({ missingHistory: true });
  await assert.rejects(completionCall(harness), /Publish History record or student status entry is missing/);
  assert.equal(harness.state.assignment?.status, 'IN_PROGRESS');
  assert.equal(harness.state.statuses[0].status, 'IN_PROGRESS');
});

test('incomplete finalization atomically saves status, score, exit type, date, and counter', async () => {
  const harness = createHarness();
  const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies);
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(harness.state.assignment?.status, 'INCOMPLETE');
  assert.equal(harness.state.statuses[0].status, 'INCOMPLETE');
  assert.equal(harness.state.statuses[0].exitType, 'EXIT');
  assert.equal(typeof harness.state.statuses[0].completionDate, 'string');
  assert.equal(harness.state.history?.incompleteCount, 1);
});

test('repeated incomplete finalization preserves EXIT and LOGOUT identity without incrementing twice', async () => {
  const harness = createHarness();
  await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, harness.dependencies);
  await markAssignmentIncomplete('assignment-1', 'student-1', 'LOGOUT', undefined, harness.dependencies);
  assert.equal(harness.state.history?.incompleteCount, 1);
  assert.equal(harness.state.statuses[0].exitType, 'LOGOUT');
  assert.equal(harness.state.assignment?.exitType, 'LOGOUT');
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

test('expiry, locking, explicit exit, and logout continue to share incomplete finalization with distinct exit types', () => {
  const source = readFileSync(new URL('./studentAssessments.ts', import.meta.url), 'utf8');
  assert.match(source, /markAssignmentIncomplete\(a\._id\.toString\(\), a\.studentId, 'EXIT', 'Assessment testing window has expired'\)/);
  assert.match(source, /markAssignmentIncomplete\(assignmentId, studentId, requestedExitType, reason\)/);
  assert.match(source, /markAssignmentIncomplete\(assignmentId, studentId, exitType, reason\)/);
  assert.match(source, /'LOGOUT',\s*'Student logged out during active assessment'/);
});
