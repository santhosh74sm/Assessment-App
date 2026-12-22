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
import { createStudentAssessmentsRouter } from './studentAssessments.ts';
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
  storedSchedule?: Record<string, string>;
  existingStatus?: string;
  ranking?: boolean;
  transferred?: boolean;
  ids?: string[];
  pool?: string[];
  randomCount?: unknown;
  shuffle?: boolean;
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
  if (options.transferred) Object.assign(students[0], { className: 'Grade 6', section: 'B' });
  const requestBody = {
    publishName: 'Offline test',
    publishMode: options.randomCount === undefined ? 'Selected Questions' : 'Random Questions',
    randomCount: options.randomCount,
    target: { schoolId: schoolId.toString(), classes: ['Grade 5'], sections: ['A'], studentIds: [] },
    startDate: 'Today',
    endDate: 'Open',
    selectedQuestionIds: options.ids ?? [question.id],
    shuffle: options.shuffle ?? false,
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
  const queryResult = (value: any) => ({
    session() { return this; },
    exec: async () => value,
    then: (resolve: (result: any) => void) => resolve(value),
  });
  install(SchoolModel, 'find', () => queryResult([{ _id: schoolId, name: 'North' }]), restore);
  install(UserModel, 'find', (filter: any) => {
    const query: any = {
      sort() { return query; },
      session() { return query; },
      limit() { return query; },
      async lean() {
        return students.filter(s => (!filter.className || filter.className.$regex.test(s.className)) &&
          (!filter.section || filter.section.$in.includes(s.section)));
      },
    };
    return query;
  }, restore);
  const pool = options.pool ?? [question.id];
  const ranking = options.ranking ? {
    questionType: 'Ranking', correctAnswer: ['2', '1'], correctAnswers: ['2', '1'],
    metadata: { expectedOrder: ['2', '1'], scoringGuide: 'Descending' },
  } : {};
  install(QuestionModel, 'find', () => queryResult(pool.map(id => ({ ...question, ...ranking, id }))), restore);
  const publishId = new mongoose.Types.ObjectId();
  if (options.existingStatus) {
    const row = { publishedTestId: String(publishId), studentId: 'student-1', status: options.existingStatus };
    state.assignments.push({ ...row, _id: 'old', questions: [{ questionId: 'original' }] });
    state.statuses.push({ ...row, publishId: String(publishId), _id: 'old-status' });
  }
  const history = new PublishHistoryModel({ publishId: String(publishId) });
  install(PublishedTestModel, 'findById', () => queryResult(new PublishedTestModel({ _id: publishId, ...options.storedSchedule })), restore);
  install(PublishHistoryModel, 'findOne', () => queryResult(history), restore);
  install(PublishHistoryStudentsModel, 'find', (filter: any) => queryResult(session.state().statuses.filter(
    row => filter.$or.some((part: any) => part.studentId === row.studentId)
  )), restore);
  install(PublishHistoryStudentsModel, 'updateOne', async () => ({ matchedCount: 1, modifiedCount: 1 }), restore);
  install(PublishHistoryStudentsModel, 'create', async (rows: any[]) => {
    session.state().statuses.push(...rows);
    return rows;
  }, restore);
  install(StudentTestAssignmentModel, 'updateMany', async (filter: any) => {
    assert.equal(filter.status, 'NOT_STARTED');
    return {};
  }, restore);
  install(StudentTestAssignmentModel, 'find', (_filter: any, projection: any) => ({
    ...queryResult(projection?._id ? session.state().assignments.map(row => ({
      ...row, async save() { Object.assign(row, { questions: this.questions, totalQuestions: this.totalQuestions }); },
    })) : []),
    lean: () => Object.assign([], { cursor: () => session.state().assignments }),
  }), restore);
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
  const invoke = async (headers: Record<string, string> = {}, updatePath?: string, schedule?: Record<string, unknown>) => {
    const route = updatePath ? (router as any).stack.find((layer: any) =>
      layer.route?.path === updatePath && layer.route.methods.put) : publishRoute;
    const handler = route.route.stack.at(-1).handle;
    let status = 200;
    let body: any;
    const response: any = {
      status(value: number) { status = value; return this; },
      json(value: any) { body = value; return this; },
    };
    const request: any = {
      params: { publishId: String(publishId) },
      body: {
        ...requestBody,
        ...(schedule && { startDate: undefined, endDate: undefined, ...schedule }),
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

const [a, b, c] = ['a', 'b', 'c'].map(letter => letter.repeat(24));
const editPath = '/publish/:publishId';

const validSchedule = { startDate: '2028-02-29', startTime: '10:00 AM', endDate: '2028-02-29', endTime: '11:00' };

test('publish and republish reject impossible, reversed or equal schedules before writes', async () => {
  for (const path of [undefined, editPath, '/published-tests/:publishId']) {
    const h = createPublishHarness({ existingStatus: 'NOT_STARTED', storedSchedule: validSchedule });
    try {
      const before = structuredClone(h.state);
      for (const change of [
        { endTime: '09:59' }, { endTime: '10:00' }, { startDate: '2028-03-01' },
        { startDate: '2026-02-30' }, { endDate: '2028-04-31' }, { startDate: null },
        { endDate: 'invalid' }, { startDate: 42 }, { startTime: '25:00' },
        { startDate: 'Today', endDate: '2026-02-29' }, { startDate: 'invalid', endDate: 'Open' },
      ]) {
        const result = await h.invoke({}, path, path ? change : { ...validSchedule, ...change });
        assert.equal(result.status, 400, JSON.stringify(change));
        assert.deepEqual(h.state, before);
      }
      assert.equal(h.session.commitCount, 0);
      assert.equal(h.createStatusCalls, 0);
      if (!path) assert.equal(h.startSessionCalls, 0);
    } finally { h.restore.reverse().forEach(restore => restore()); }
  }
});

test('valid leap day and partial republish preserve IST times and history', async () => {
  for (const path of [undefined, editPath]) {
    const h = createPublishHarness({ storedSchedule: validSchedule });
    try {
      const result = await h.invoke({}, path, path ? { endTime: '11:30' } : validSchedule);
      assert.equal(result.status, path ? 200 : 201);
      const pub = h.state.publishedTests[0];
      assert.equal(pub.startAtUtc.toISOString(), '2028-02-29T04:30:00.000Z');
      assert.equal(pub.endAtUtc.toISOString(), path ? '2028-02-29T06:00:00.000Z' : '2028-02-29T05:30:00.000Z');
      for (const field of ['startDate', 'startTime', 'endDate', 'endTime']) {
        assert.equal(h.state.histories[0][field], pub[field]);
      }
    } finally { h.restore.reverse().forEach(restore => restore()); }
  }
});

test('republish preserves started attempts and keeps ordinary single-choice keys', async () => {
  for (const existingStatus of ['IN_PROGRESS', 'COMPLETED', 'NOT_STARTED']) {
    const h = createPublishHarness({ existingStatus });
    try {
      const original = structuredClone(h.state.assignments[0]);
      assert.equal((await h.invoke({}, editPath)).status, 200);
      const [old, added] = h.state.assignments;
      if (existingStatus !== 'NOT_STARTED') assert.deepEqual(old, original);
      else assert.deepEqual(old.questions, added.questions);
      assert.equal(added.questions[0].correctAnswer, '2');
      assert.equal(added.questions[0].isRanking, false);
    } finally { h.restore.reverse().forEach(restore => restore()); }
  }
});

test('selected and random republish preserve ordered rankings through start, resume and submit', async () => {
  for (const randomCount of [undefined, 1]) {
    const h = createPublishHarness({ existingStatus: 'NOT_STARTED', ranking: true, randomCount });
    try {
      assert.equal((await h.invoke({}, editPath)).status, 200);
      const [old, added] = h.state.assignments;
      assert.deepEqual(old.questions, added.questions);
      const q = old.questions[0];
      assert.equal(q.scoringGuide, 'Descending');
      assert.deepEqual(q.correctAnswers, ['2', '1']);
      assert.deepEqual(q.metadata.expectedOrder, ['2', '1']);
      const pass = () => {};
      const router = createStudentAssessmentsRouter({
        parseJson1MiB: pass, parseJson5MiB: pass, answerRateLimiter: pass, requireStudentRole: () => pass,
        getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
      });
      for (const row of [old, added]) {
        const status = { studentId: row.studentId, status: 'NOT_STARTED' };
        install(mongoose, 'startSession', async () => ({
          withTransaction: (run: () => unknown) => run(), endSession() {},
        }), h.restore);
        install(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }), h.restore);
        install(PublishedTestModel, 'updateOne', async () => ({ matchedCount: 1 }), h.restore);
        // Only the ID is available in the live bank. Type and keys must come from the snapshot.
        install(QuestionModel, 'find', () => ({ lean: async () => [{ _id: q.questionId }] }), h.restore);
        install(StudentTestAssignmentModel, 'findOne', async () => row, h.restore);
        install(StudentTestAssignmentModel, 'findOneAndUpdate', async (_: unknown, update: any) =>
          Object.assign(row, update.$set), h.restore);
        install(PublishHistoryStudentsModel, 'find', () => ({ session() { return this; }, exec: async () => [status] }), h.restore);
        install(PublishHistoryStudentsModel, 'updateOne', async (_: unknown, update: any) => {
          Object.assign(status, update.$set);
          return { matchedCount: 1, modifiedCount: 1 };
        }, h.restore);
        install(PublishHistoryModel, 'updateOne', async () => ({ matchedCount: 1 }), h.restore);
        const call = (action: string, body = {}) => {
          const handler = (router as any).stack.find((layer: any) =>
            layer.route?.path === '/student/tests/:assignmentId/' + action).route.stack.at(-1).handle;
          return handler({ params: { assignmentId: row._id }, user: { role: 'student', studentId: row.studentId }, body },
            { set() { return this; }, json: (data: unknown) => data }, (error: unknown) => { throw error; });
        };
        for (const resumed of [false, true]) {
          const result = await call('start');
          assert.equal(Boolean(result.isResumed), resumed);
          assert.equal(result.questions[0].questionType, 'Ranking');
          assert.equal(result.questions[0].isRanking, true);
          assert.equal(result.questions[0].isRankingQuestion, true);
        }
        const answer = (row === old ? ['2', '1'] : ['1', '2']).map((text, i) =>
          ({ text, id: 'stmt-' + q.options.indexOf(text), rank: i + 1 }));
        const result = await call('submit', { answers: [{ questionId: q.questionId, answer }] });
        assert.equal(result.status, 'COMPLETED');
        assert.equal(result.scoreOutOf100, row === old ? 100 : 0);
        assert.deepEqual(row.questions[0].studentAnswer, answer);
      }
    } finally { h.restore.reverse().forEach(restore => restore()); }
  }
});

test('duplicate selections fail before any session on create and both update routes', async () => {
  for (const ids of [[a, a], [a, a, b], [a, b, a], [a, a, a], [a, ' ' + a.toUpperCase() + ' ']]) {
    for (const randomCount of [undefined, 1]) {
      const h = createPublishHarness({ ids, randomCount });
      try {
        for (const path of [undefined, editPath, '/published-tests/:publishId']) {
          const result = await h.invoke({}, path);
          assert.equal(result.status, 400);
          assert.match(result.body.error, /duplicate question ID/i);
        }
        assert.equal(h.startSessionCalls, 0);
        assert.deepEqual(h.state, { publishedTests: [], histories: [], assignments: [], statuses: [] });
      } finally { h.restore.reverse().forEach(restore => restore()); }
    }
  }
});

test('unique plans preserve order, allow shuffle and reuse IDs across students and publications', async () => {
  for (const path of [undefined, editPath]) {
    for (const settings of [{ shuffle: false }, { shuffle: true }, { randomCount: 2 }]) {
      const h = createPublishHarness({ ids: [' ' + a.toUpperCase(), b, c], pool: [c, b, a], ...settings });
      try {
        const result = await h.invoke({}, path);
        assert.equal(result.status, path ? 200 : 201, JSON.stringify(result.body));
        assert.equal(h.state.assignments.length, 2);
        assert.equal(h.state.statuses.length, 2);
        for (const assignment of h.state.assignments) {
          const ids = assignment.questions.map((q: any) => q.questionId);
          assert.equal(ids.length, settings.randomCount ?? 3);
          assert.equal(new Set(ids).size, ids.length);
          assert.ok(ids.every((id: string) => [a, b, c].includes(id)));
          if (settings.shuffle === false) assert.deepEqual(ids, [a, b, c]);
        }
      } finally { h.restore.reverse().forEach(restore => restore()); }
    }
  }
});

test('insufficient or repeated random candidates cannot commit any publication data', async () => {
  for (const path of [undefined, editPath]) {
    for (const pool of [[a], [a, a]]) {
      const h = createPublishHarness({ ids: [a, b], pool, randomCount: 2 });
      try {
        assert.equal((await h.invoke({}, path)).status, 400);
        assert.equal(h.session.commitCount, 0);
        assert.deepEqual(h.state, { publishedTests: [], histories: [], assignments: [], statuses: [] });
      } finally { h.restore.reverse().forEach(restore => restore()); }
    }
  }
});

test('all publishing routes reject invalid random counts before opening a write transaction', async () => {
  for (const randomCount of [1.5, 0, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', 'invalid', true, [], null]) {
    const h = createPublishHarness({ ids: [a, b, c], pool: [a, b, c], randomCount });
    try {
      for (const path of [undefined, editPath, '/published-tests/:publishId']) {
        const result = await h.invoke({}, path);
        assert.equal(result.status, 400);
        assert.match(result.body.error, /positive integer/);
      }
      assert.equal(h.startSessionCalls, 0);
      assert.deepEqual(h.state, { publishedTests: [], assignments: [], histories: [], statuses: [] });
    } finally { h.restore.reverse().forEach(restore => restore()); }
  }
});

test('future publication uses the current roster after a transfer', async () => {
  const h = createPublishHarness({ transferred: true });
  try {
    assert.equal((await h.invoke()).status, 201);
    assert.deepEqual(h.state.assignments.map(a => a.studentId), ['student-2']);
    assert.equal(h.state.histories[0].totalRecipients, 1);
  } finally { h.restore.reverse().forEach(restore => restore()); }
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
