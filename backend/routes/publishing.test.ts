import '../testRuntime.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import mongoose from 'mongoose';
import {
  PublishHistoryModel,
  PublishHistoryStudentsModel,
  PublishedTestModel,
  QuestionModel,
  SchoolModel,
  StudentTestAssignmentModel,
  UserModel,
} from '../../database/models.ts';
import { createPublishingRouter, deduplicatePublishCandidates } from './publishing.ts';
import { errorHandler } from '../middleware/errorHandler.ts';

type MockState = {
  publishedTests: any[];
  assignments: any[];
  histories: any[];
  statuses: any[];
};

function makeSession(state: MockState, options: { transientCommitOnce?: boolean } = {}) {
  let active = false;
  let draft: MockState | undefined;
  let transientCommitOnce = Boolean(options.transientCommitOnce);
  const session = {
    startCount: 0,
    commitCount: 0,
    abortCount: 0,
    endCount: 0,
    startTransaction() {
      this.startCount++;
      draft = structuredClone(state);
      active = true;
    },
    inTransaction() { return active; },
    async commitTransaction() {
      this.commitCount++;
      if (transientCommitOnce) {
        transientCommitOnce = false;
        const error: any = new Error('transient commit conflict');
        error.hasErrorLabel = (label: string) => label === 'TransientTransactionError';
        throw error;
      }
      Object.assign(state, draft);
      draft = undefined;
      active = false;
    },
    async abortTransaction() {
      this.abortCount++;
      draft = undefined;
      active = false;
    },
    async endSession() { this.endCount++; },
    state() { return active ? draft! : state; },
  };
  return session;
}

function install(target: any, key: string, replacement: any, restore: Array<() => void>) {
  const hadOwn = Object.hasOwn(target, key);
  const prior = target[key];
  target[key] = replacement;
  restore.push(() => {
    if (hadOwn) target[key] = prior;
    else delete target[key];
  });
}

function createPublishHarness(options: {
  statusFailureAt?: number;
  statusCleanupFailure?: boolean;
  transactionStartFailure?: boolean;
  transientCommitOnce?: boolean;
  previousFailedRequest?: boolean;
} = {}) {
  const restore: Array<() => void> = [];
  const state: MockState = { publishedTests: [], assignments: [], histories: [], statuses: [] };
  const session = makeSession(state, { transientCommitOnce: options.transientCommitOnce });
  const schoolId = new mongoose.Types.ObjectId();
  const students = [
    { _id: new mongoose.Types.ObjectId(), uniqueStudentId: 'student-1', studentName: 'Ada', schoolId: schoolId.toString(), schoolName: 'North', className: 'Grade 5', section: 'A' },
    { _id: new mongoose.Types.ObjectId(), uniqueStudentId: 'student-2', studentName: 'Lin', schoolId: schoolId.toString(), schoolName: 'North', className: 'Grade 5', section: 'A' },
  ];
  const question = {
    id: new mongoose.Types.ObjectId().toString(),
    groupId: 'group-1', groupName: 'Math', difficulty: 'Easy', content: { type: 'text', text: 'What is 1 + 1?' },
    points: 1, timeSeconds: 60, options: ['1', '2'], answerType: 'single', correctAnswer: '2',
  };
  const requestBody = {
    publishName: 'Offline test',
    publishMode: 'Selected Questions',
    target: { schoolId: schoolId.toString(), classes: ['Grade 5'], sections: ['A'], studentIds: [] },
    startDate: 'Today',
    endDate: 'Open',
    selectedQuestionIds: [question.id],
    shuffle: false,
  };
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    publishName: requestBody.publishName,
    publishMode: requestBody.publishMode,
    target: requestBody.target,
    targets: undefined,
    startDate: requestBody.startDate,
    startTime: undefined,
    endDate: requestBody.endDate,
    endTime: undefined,
    selectedQuestionIds: requestBody.selectedQuestionIds,
    randomCount: undefined,
    shuffle: requestBody.shuffle,
  })).digest('hex');
  const failedPublishId = new mongoose.Types.ObjectId();
  const previousFailedRequest = options.previousFailedRequest
    ? { _id: failedPublishId, idempotencyKey: 'idempotency-1', requestFingerprint, publishState: 'FAILED' }
    : null;
  let createStatusCalls = 0;
  let startSessionCalls = 0;

  install(mongoose, 'startSession', async () => {
    startSessionCalls++;
    if (options.transactionStartFailure) throw new Error('transactions unavailable');
    return session as any;
  }, restore);
  install(PublishedTestModel, 'findOne', async () => previousFailedRequest, restore);
  install(PublishedTestModel.prototype, 'save', async function(this: any, saveOptions: any) {
    const current = saveOptions?.session ? session.state() : state;
    const snapshot = this.toObject({ transform: false });
    const existing = current.publishedTests.findIndex((doc) => String(doc._id) === String(snapshot._id));
    if (existing < 0) current.publishedTests.push(snapshot);
    else current.publishedTests[existing] = snapshot;
    return this;
  }, restore);
  install(PublishHistoryModel.prototype, 'save', async function(this: any, saveOptions: any) {
    const current = saveOptions?.session ? session.state() : state;
    const snapshot = this.toObject({ transform: false });
    current.histories.push(snapshot);
    return this;
  }, restore);
  install(StudentTestAssignmentModel, 'insertMany', async (documents: any[], insertOptions: any) => {
    assert.equal(insertOptions.session, session);
    const current = session.state();
    const inserted = documents.map((document) => ({ ...document, _id: new mongoose.Types.ObjectId() }));
    current.assignments.push(...inserted);
    return inserted;
  }, restore);
  install(StudentTestAssignmentModel, 'deleteMany', async (filter: any) => {
    const before = state.assignments.length;
    state.assignments = state.assignments.filter((row) => row.publishedTestId !== filter.publishedTestId);
    return { acknowledged: true, deletedCount: before - state.assignments.length };
  }, restore);
  install(PublishHistoryModel, 'deleteOne', async () => ({ acknowledged: true, deletedCount: 1 }), restore);
  install(PublishedTestModel, 'deleteOne', async () => ({ acknowledged: true, deletedCount: 1 }), restore);
  install(SchoolModel, 'find', async () => [{ _id: schoolId, name: 'North' }], restore);
  install(UserModel, 'find', () => {
    const query: any = {
      sort() { return query; },
      limit() { return query; },
      async lean() { return students; },
    };
    return query;
  }, restore);
  install(QuestionModel, 'find', async () => [question], restore);
  install(PublishHistoryStudentsModel, 'deleteMany', async (filter: any) => {
    if (options.statusCleanupFailure) throw new Error('status cleanup failed');
    const current = session.state();
    const before = current.statuses.length;
    current.statuses = current.statuses.filter((row) => row.publishId !== filter.publishId);
    return { acknowledged: true, deletedCount: before - current.statuses.length };
  }, restore);

  const router = createPublishingRouter({
    parseJson2MiB: ((_req: any, _res: any, next: any) => next()) as any,
    parseJson5MiB: ((_req: any, _res: any, next: any) => next()) as any,
    parseStudentListPagination: () => ({ page: 1, pageSize: 20, offset: 0 }),
    escapeRegExp: (value) => value,
    formatDoc: <T = any>(doc: unknown) => doc as T,
    formatDocs: <T = any>(docs: unknown) => docs as T[],
    canonicalizeRequestValue: (value) => value,
    createPublishHistoryStudentStatus: async (input, activeSession) => {
      createStatusCalls++;
      assert.equal(activeSession, session);
      if (options.statusFailureAt === createStatusCalls) throw new Error('child status creation failed');
      const current = session.state();
      const row = { ...input, _id: new mongoose.Types.ObjectId() };
      current.statuses.push(row);
      return row;
    },
  });

  const publishRoute = (router as any).stack.find((layer: any) =>
    layer.route?.path === '/publish' && layer.route.methods.post
  );
  const handler = publishRoute.route.stack.at(-1).handle;
  const invoke = async (headers: Record<string, string> = {}) => {
    let status = 200;
    let body: any;
    const response: any = {
      status(value: number) { status = value; return this; },
      json(value: any) { body = value; return this; },
    };
    const request: any = {
      body: {
        ...requestBody,
      },
      user: { username: 'admin', role: 'super_admin' },
      get(name: string) {
        if (name === 'Idempotency-Key') return headers['Idempotency-Key'] || 'idempotency-1';
        return headers[name] || '';
      },
      method: 'POST', path: '/api/publish', baseUrl: '/api', route: { path: '/publish' }, requestId: 'publish-test-123',
    };
    response.headersSent = false;
    await handler(request, response, (error?: unknown) => { if (error) errorHandler(error, request, response as any, () => {}); });
    return { status, body };
  };

  return { state, session, restore, invoke, get createStatusCalls() { return createStatusCalls; }, get startSessionCalls() { return startSessionCalls; } };
}

test('publishing creates one child status per assigned student, linked to the saved parent, without embedded rows', async () => {
  const harness = createPublishHarness();
  try {
    const response = await harness.invoke();
    assert.equal(response.status, 201);
    assert.equal(harness.state.publishedTests.length, 1);
    assert.equal(harness.state.assignments.length, 2);
    assert.equal(harness.state.histories.length, 1);
    assert.equal(harness.state.statuses.length, 2);
    assert.equal(harness.createStatusCalls, 2);
    const history = harness.state.histories[0];
    assert.equal(history.totalRecipients, 2);
    assert.equal((history.studentsStatus || []).length, 0);
    for (const status of harness.state.statuses) {
      const assignment = harness.state.assignments.find((row) => row.studentId === status.studentId);
      assert.ok(assignment);
      assert.equal(String(status.publishHistoryId), String(history._id));
      assert.equal(status.publishId, assignment.publishedTestId);
      for (const field of ['studentId', 'studentName', 'schoolAdmissionNumber', 'schoolId', 'schoolName', 'className', 'section', 'status']) {
        assert.equal(status[field], assignment[field]);
      }
      assert.equal(status.uniqueStudentId, assignment.studentId);
      assert.equal(status.status, 'NOT_STARTED');
    }
    assert.equal(harness.session.commitCount, 1);
  } finally {
    harness.restore.reverse().forEach((restore) => restore());
  }
});

test('candidate deduplication uses uniqueStudentId with _id fallback', () => {
  const student = { _id: 'mongo-id', uniqueStudentId: 'student-1' };
  const fallback = { _id: 'mongo-id-2' };
  assert.deepEqual(deduplicatePublishCandidates([[student, fallback], [{ ...student }, { ...fallback }]]), [student, fallback]);
});

test('child status creation failure aborts the complete publication transaction', async () => {
  const harness = createPublishHarness({ statusFailureAt: 2 });
  try {
    const response = await harness.invoke();
    assert.equal(response.status, 500);
    assert.equal(response.body.code, 'PUBLISH_WRITE_FAILED');
    assert.match(response.body.error, /Failed to publish assessment/i);
    assert.equal(harness.state.publishedTests.length, 0);
    assert.equal(harness.state.assignments.length, 0);
    assert.equal(harness.state.histories.length, 0);
    assert.equal(harness.state.statuses.length, 0);
    assert.equal(harness.session.abortCount, 1);
  } finally {
    harness.restore.reverse().forEach((restore) => restore());
  }
});

test('transaction retry after transient commit writes one assignment and child per student', async () => {
  const harness = createPublishHarness({ transientCommitOnce: true });
  try {
    const response = await harness.invoke();
    assert.equal(response.status, 201);
    assert.equal(harness.session.commitCount, 2);
    assert.equal(harness.session.abortCount, 1);
    assert.equal(harness.state.publishedTests.length, 1);
    assert.equal(harness.state.assignments.length, 2);
    assert.equal(harness.state.histories.length, 1);
    assert.equal(harness.state.statuses.length, 2);
  } finally {
    harness.restore.reverse().forEach((restore) => restore());
  }
});

test('publishing fails closed before writes when transactions are disabled or unavailable', async () => {
  const disabled = createPublishHarness();
  try {
    const response = await disabled.invoke({ 'X-Test-Disable-Transactions': 'true' });
    assert.equal(response.status, 503);
    assert.equal(disabled.startSessionCalls, 0);
    assert.equal(disabled.state.publishedTests.length + disabled.state.assignments.length + disabled.state.histories.length + disabled.state.statuses.length, 0);
  } finally {
    disabled.restore.reverse().forEach((restore) => restore());
  }

  const unavailable = createPublishHarness({ transactionStartFailure: true });
  try {
    const response = await unavailable.invoke();
    assert.equal(response.status, 503);
    assert.equal(unavailable.startSessionCalls, 1);
    assert.equal(unavailable.state.publishedTests.length + unavailable.state.assignments.length + unavailable.state.histories.length + unavailable.state.statuses.length, 0);
  } finally {
    unavailable.restore.reverse().forEach((restore) => restore());
  }
});

test('failed idempotency repair cleanup is surfaced without reporting publish success', async () => {
  const harness = createPublishHarness({ previousFailedRequest: true, statusCleanupFailure: true });
  try {
    const response = await harness.invoke();
    assert.equal(response.status, 500);
    assert.match(response.body.error, /recover prior incomplete publishing attempt/i);
    assert.equal(harness.startSessionCalls, 0);
    assert.equal(harness.createStatusCalls, 0);
    assert.equal(harness.state.publishedTests.length + harness.state.assignments.length + harness.state.histories.length, 0);
  } finally {
    harness.restore.reverse().forEach((restore) => restore());
  }
});

test('assessment edits update or delete child status rows and never rebuild the embedded array', () => {
  const source = readFileSync(new URL('./publishing.ts', import.meta.url), 'utf8');
  assert.match(source, /deleteStudentStatus\([\s\S]*?session\)/);
  assert.match(source, /updateStudentStatus\([\s\S]*?session/);
  assert.match(source, /createStudentStatus\([\s\S]*?session\)/);
  assert.match(source, /findStudentStatus\([\s\S]*?session\)/);
  assert.doesNotMatch(source, /(?:\.studentsStatus|studentsStatus\s*[:=])/);
});
