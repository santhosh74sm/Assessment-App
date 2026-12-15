import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClientSession } from 'mongoose';
import {
  finalizeCompletedAssignmentWithHistory,
  markAssignmentIncomplete,
  type AssignmentHistoryFinalizationDependencies,
} from './studentAssessments.ts';

interface FakeState {
  assignment: Record<string, any> | null;
  history: Record<string, any> | null;
}

function createHarness(options: { missingHistory?: boolean; missingStudent?: boolean } = {}) {
  const state: FakeState = {
    assignment: {
      _id: 'assignment-1',
      studentId: 'student-1',
      publishedTestId: 'publish-1',
      status: 'IN_PROGRESS',
      timerVersion: 2,
      questions: [],
    },
    history: options.missingHistory ? null : {
      publishId: 'publish-1',
      completedCount: 0,
      incompleteCount: 0,
      studentsStatus: options.missingStudent ? [] : [{ studentId: 'student-1', status: 'IN_PROGRESS' }],
    },
  };
  let queue = Promise.resolve();
  const startSession = async () => {
    const session = {
      state: undefined as FakeState | undefined,
      async withTransaction<T>(callback: () => Promise<T>): Promise<T> {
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
          return result;
        } finally {
          release();
        }
      },
      async endSession() {},
    };
    return session as unknown as ClientSession;
  };

  const assignmentModel = {
    async findOneAndUpdate(filter: Record<string, any>, update: Record<string, any>, options: { session: ClientSession }) {
      const draft = (options.session as any).state as FakeState;
      const assignment = draft.assignment;
      if (!assignment || assignment._id !== filter._id || assignment.studentId !== filter.studentId || assignment.status !== filter.status || assignment.timerVersion !== filter.timerVersion) return null;
      Object.assign(assignment, update.$set);
      for (const [key, value] of Object.entries(update.$inc || {})) assignment[key] = (assignment[key] || 0) + Number(value);
      return structuredClone(assignment);
    },
    findById() {
      return {
        async session(session: ClientSession) {
          const assignment = (session as any).state.assignment;
          if (!assignment) return null;
          const draft = (session as any).state as FakeState;
          const doc = draft.assignment!;
          doc.save = async () => {
            delete doc.save;
            draft.assignment = doc;
          };
          return doc;
        },
      };
    },
  };
  const historyModel = {
    async updateOne(filter: Record<string, any>, update: Record<string, any>, options: { session: ClientSession }) {
      const draft = (options.session as any).state as FakeState;
      const history = draft.history;
      const student = history?.studentsStatus.find((entry: any) => entry.studentId === filter['studentsStatus.studentId']);
      if (!history || history.publishId !== filter.publishId || !student) return { matchedCount: 0 };
      for (const [key, value] of Object.entries(update.$inc || {})) history[key] = (history[key] || 0) + Number(value);
      for (const [key, value] of Object.entries(update.$set || {})) {
        if (key.startsWith('studentsStatus.$.')) student[key.slice('studentsStatus.$.'.length)] = value;
      }
      return { matchedCount: 1 };
    },
  };
  const dependencies = { startSession, assignmentModel, historyModel } as unknown as AssignmentHistoryFinalizationDependencies;
  return { state, dependencies };
}

const completeFilter = {
  _id: 'assignment-1', studentId: 'student-1', status: 'IN_PROGRESS',
  timerVersion: 2, activeQuestionId: 'question-1',
};

function completionUpdates() {
  return {
    $set: { status: 'COMPLETED', scoreOutOf100: 100 },
    $inc: { timerVersion: 1 },
  };
}

function completionHistoryUpdate() {
  return {
    $inc: { completedCount: 1 },
    $set: { 'studentsStatus.$.status': 'COMPLETED' },
  };
}

test('completion commits assignment and Publish History changes in one transaction', async () => {
  const { state, dependencies } = createHarness();
  const result = await finalizeCompletedAssignmentWithHistory(
    completeFilter, completionUpdates(),
    { publishId: 'publish-1', 'studentsStatus.studentId': 'student-1' },
    completionHistoryUpdate(), dependencies,
  );
  assert.equal(result?.status, 'COMPLETED');
  assert.equal(state.assignment?.status, 'COMPLETED');
  assert.equal(state.history?.completedCount, 1);
  assert.equal(state.history?.studentsStatus[0].status, 'COMPLETED');
});

test('history operation failure aborts completion assignment update', async () => {
  const { state, dependencies } = createHarness();
  await assert.rejects(finalizeCompletedAssignmentWithHistory(
    completeFilter, completionUpdates(),
    { publishId: 'publish-1', 'studentsStatus.studentId': 'missing-student' },
    completionHistoryUpdate(), dependencies,
  ), /Publish History record or student status entry is missing/);
  assert.equal(state.assignment?.status, 'IN_PROGRESS');
  assert.equal(state.history?.completedCount, 0);
});

test('missing Publish History record aborts completion without changing assignment', async () => {
  const { state, dependencies } = createHarness({ missingHistory: true });
  await assert.rejects(finalizeCompletedAssignmentWithHistory(
    completeFilter, completionUpdates(),
    { publishId: 'publish-1', 'studentsStatus.studentId': 'student-1' },
    completionHistoryUpdate(), dependencies,
  ), /Publish History record or student status entry is missing/);
  assert.equal(state.assignment?.status, 'IN_PROGRESS');
});

test('incomplete finalization commits assignment, student status, and counter atomically', async () => {
  const { state, dependencies } = createHarness();
  const result = await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, dependencies);
  assert.equal(result.status, 'INCOMPLETE');
  assert.equal(state.assignment?.status, 'INCOMPLETE');
  assert.equal(state.history?.incompleteCount, 1);
  assert.equal(state.history?.studentsStatus[0].status, 'INCOMPLETE');
});

test('repeated incomplete finalization does not increment the counter twice', async () => {
  const { state, dependencies } = createHarness();
  await markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, dependencies);
  await markAssignmentIncomplete('assignment-1', 'student-1', 'LOGOUT', undefined, dependencies);
  assert.equal(state.history?.incompleteCount, 1);
  assert.equal(state.history?.studentsStatus[0].status, 'INCOMPLETE');
});

test('missing student history entry aborts incomplete finalization', async () => {
  const { state, dependencies } = createHarness({ missingStudent: true });
  await assert.rejects(markAssignmentIncomplete('assignment-1', 'student-1', 'EXIT', undefined, dependencies), /Publish History record or student status entry is missing/);
  assert.equal(state.assignment?.status, 'IN_PROGRESS');
  assert.equal(state.history?.incompleteCount, 0);
});

test('concurrent completion requests preserve the assignment guard and increment history once', async () => {
  const { state, dependencies } = createHarness();
  const submit = () => finalizeCompletedAssignmentWithHistory(
    completeFilter, completionUpdates(),
    { publishId: 'publish-1', 'studentsStatus.studentId': 'student-1' },
    completionHistoryUpdate(), dependencies,
  );
  const results = await Promise.all([submit(), submit()]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(state.assignment?.status, 'COMPLETED');
  assert.equal(state.history?.completedCount, 1);
});

test('completion retry after commit cannot increment the counter again', async () => {
  const { state, dependencies } = createHarness();
  const submit = () => finalizeCompletedAssignmentWithHistory(
    completeFilter, completionUpdates(),
    { publishId: 'publish-1', 'studentsStatus.studentId': 'student-1' },
    completionHistoryUpdate(), dependencies,
  );
  assert.ok(await submit());
  assert.equal(await submit(), null);
  assert.equal(state.history?.completedCount, 1);
});
