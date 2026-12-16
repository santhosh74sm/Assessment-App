import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  PublishHistoryModel,
  PublishHistoryStudentsModel,
  PublishedTestModel,
  QuestionGroupModel,
  QuestionModel,
  SchoolModel,
  StudentTestAssignmentModel,
  UserModel,
} from '../../database/models.ts';
import { readFileSync } from 'node:fs';
import { createPublishHistoryRouter } from './publishHistory.ts';
import { createStudentAssessmentsRouter } from './studentAssessments.ts';
import { errorHandler } from '../middleware/errorHandler.ts';

function replace(target: any, key: string, value: any, restores: Array<() => void>) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  restores.push(() => descriptor ? Object.defineProperty(target, key, descriptor) : delete target[key]);
}

function query<T>(value: T) {
  const q: any = {
    session() { return q; },
    lean: async () => value,
    sort() { return q; },
    then(resolve: (value: T) => unknown, reject: (reason: unknown) => unknown) { return Promise.resolve(value).then(resolve, reject); },
  };
  return q;
}

function makeRouter() {
  return createPublishHistoryRouter({
    formatDoc: <T = any>(doc: unknown) => doc as T,
    formatDocs: <T = any>(docs: unknown) => docs as T[],
  });
}

function getHandler(router: any, path: string, method: 'get' | 'delete') {
  const route = router.stack.find((layer: any) => layer.route?.path === path && layer.route.methods[method]);
  return route.route.stack.at(-1).handle;
}

async function invoke(handler: any, publishId = 'publish-1') {
  let status = 200;
  let body: any;
  const res: any = { headersSent: false, status(value: number) { status = value; this.statusCode = value; return this; }, json(value: any) { body = value; return this; }, statusCode: 200 };
  const req: any = { params: { publishId }, method: 'DELETE', path: '/api/publish-history/publish-1', baseUrl: '/api', route: { path: '/publish-history/:publishId' }, requestId: 'history-test-123' };
  await handler(req, res, (error?: unknown) => { if (error) errorHandler(error, req, res, () => {}); });
  return { status, body };
}

test('a roster transfer keeps assigned tests visible and startable without deleting history', async () => {
  const restores: Array<() => void> = [];
  const pass = () => {};
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: pass, parseJson5MiB: pass, answerRateLimiter: pass, requireStudentRole: () => pass,
    getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const studentId = 'student-1';
  const questionId = new mongoose.Types.ObjectId().toString();
  const pub = { _id: 'pub', startDate: 'Today', endDate: 'Open',
    targets: [{ schoolIds: ['school'], classes: ['Grade 5'], sections: ['A'] }] };
  const assignment = { _id: 'assignment', publishedTestId: 'pub', studentId, status: 'NOT_STARTED',
    questions: [{ questionId, content: 'Q', timeAllowedSeconds: 60 }] };
  const status = { _id: 'row', studentId, status: 'NOT_STARTED' };
  const session = { withTransaction: (run: () => unknown) => run(), endSession() {} };
  replace(mongoose, 'startSession', async () => session, restores);
  replace(UserModel, 'findOne', () => query({ uniqueStudentId: studentId, schoolId: 'school', className: 'Grade 6', section: 'B' }), restores);
  replace(PublishedTestModel, 'find', async () => [pub], restores);
  replace(PublishedTestModel, 'findById', async () => pub, restores);
  replace(QuestionModel, 'find', () => query([{ _id: questionId }]), restores);
  replace(StudentTestAssignmentModel, 'find', () => query([assignment]), restores);
  replace(StudentTestAssignmentModel, 'findById', async () => assignment, restores);
  for (const method of ['deleteOne', 'deleteMany']) {
    replace(StudentTestAssignmentModel, method, () => assert.fail('Unexpected deletion'), restores);
  }
  replace(StudentTestAssignmentModel, 'findOneAndUpdate', async (_: unknown, update: any) =>
    Object.assign(assignment, update.$set), restores);
  replace(PublishHistoryStudentsModel, 'find', () => ({ session() { return this; }, exec: async () => [status] }), restores);
  replace(PublishHistoryStudentsModel, 'updateOne', async (_: unknown, update: any) => {
    Object.assign(status, update.$set);
    return { matchedCount: 1, modifiedCount: 1 };
  }, restores);
  const call = async (path: string) => {
    const handler = (router as any).stack.find((layer: any) => layer.route?.path === path).route.stack.at(-1).handle;
    return handler({ user: { role: 'student', studentId }, params: { assignmentId: assignment._id } },
      { json: (body: unknown) => body }, (error: unknown) => { throw error; });
  };
  try {
    const cards = await call('/student/tests');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].canStart, true);
    assert.equal(status.status, 'NOT_STARTED');
    const started = await call('/student/tests/:assignmentId/start');
    assert.equal(started.status, 'IN_PROGRESS');
    assert.equal(status.status, 'IN_PROGRESS');
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('Publish History detail preserves API status lists while sourcing them from child documents', async () => {
  const restores: Array<() => void> = [];
  const history = {
    _id: 'history-id', publishId: 'publish-1', publishName: 'Assessment',
    studentsStatus: [{ studentId: 'stale-embedded', status: 'COMPLETED' }],
    targets: [], questionsSnapshot: [], questionIds: [], schoolName: 'North',
  };
  const assignment = { studentId: 'student-1', status: 'COMPLETED', schoolName: 'North', scoreOutOf100: 90, className: '5', section: 'A' };
  const status = { publishId: 'publish-1', studentId: 'student-1', uniqueStudentId: 'student-1', status: 'COMPLETED', scoreOutOf100: 90, schoolName: 'North' };
  replace(PublishHistoryModel, 'findOne', () => Promise.resolve(history), restores);
  replace(PublishedTestModel, 'findById', () => ({ lean: async () => null }), restores);
  replace(StudentTestAssignmentModel, 'find', async () => [assignment], restores);
  replace(PublishHistoryStudentsModel, 'find', () => query([status]), restores);
  replace(UserModel, 'find', () => query([{ _id: 'user-1', uniqueStudentId: 'student-1', className: '6', section: 'B' }]), restores);
  replace(SchoolModel, 'find', async () => [], restores);
  replace(QuestionModel, 'find', () => query([]), restores);
  replace(QuestionGroupModel, 'find', () => query([]), restores);
  try {
    const response = await invoke(getHandler(makeRouter(), '/publish-history/:publishId', 'get'));
    assert.equal(response.status, 200);
    assert.equal(response.body.studentsStatus[0].studentId, 'student-1');
    assert.equal(response.body.studentsStatus[0].scoreOutOf100, 90);
    assert.equal(response.body.studentsStatus[0].className, '5');
    assert.equal(response.body.studentsStatus[0].section, 'A');
    assert.equal(response.body.completedStudents.length, 1);
    assert.equal(response.body.studentsStatus.some((row: any) => row.studentId === 'stale-embedded'), false);
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
});

test('Publish History list keeps summary fields and school counts without reading embedded student arrays', async () => {
  const restores: Array<() => void> = [];
  let projection: any;
  const historyRow = { publishId: 'publish-1', publishName: 'A', totalRecipients: 2, schoolName: 'North' };
  replace(PublishHistoryModel, 'find', (_filter: any, selected: any) => {
    projection = selected;
    return query([historyRow]);
  }, restores);
  replace(PublishedTestModel, 'find', () => query([]), restores);
  replace(StudentTestAssignmentModel, 'aggregate', async () => [{ _id: { publishedTestId: 'publish-1', schoolName: 'North', schoolId: 'school-1' }, count: 2 }], restores);
  try {
    const response = await invoke(getHandler(makeRouter(), '/publish-history', 'get'));
    assert.equal(response.status, 200);
    assert.deepEqual(response.body[0].schoolCounts, [{ schoolName: 'North', schoolId: 'school-1', count: 2 }]);
    assert.equal(response.body[0].totalRecipients, 2);
    assert.equal(projection.studentsStatus, 0);
    assert.equal('studentsStatus' in response.body[0], false);
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
});

test('Publish History detail explicitly rejects missing and duplicate child status rows', async () => {
  for (const statuses of [[], [
    { publishId: 'publish-1', studentId: 'student-1' },
    { publishId: 'publish-1', studentId: 'student-1' },
  ]]) {
    const restores: Array<() => void> = [];
    replace(PublishHistoryModel, 'findOne', () => Promise.resolve({ _id: 'h', publishId: 'publish-1', studentsStatus: [{ studentId: 'legacy' }] }), restores);
    replace(PublishedTestModel, 'findById', () => ({ lean: async () => null }), restores);
    replace(StudentTestAssignmentModel, 'find', async () => [{ studentId: 'student-1', status: 'IN_PROGRESS' }], restores);
    replace(PublishHistoryStudentsModel, 'find', () => query(statuses), restores);
    try {
      const response = await invoke(getHandler(makeRouter(), '/publish-history/:publishId', 'get'));
      assert.equal(response.status, 409);
      assert.match(response.body.error, /student status/i);
    } finally {
      restores.reverse().forEach((restore) => restore());
    }
  }
});

test('assessment deletion removes children, assignments, history, and publication in one transaction', async () => {
  const restores: Array<() => void> = [];
  const calls: string[] = [];
  const session: any = {
    async withTransaction(callback: () => Promise<void>) { await callback(); calls.push('commit'); },
    async endSession() {},
  };
  replace(mongoose, 'startSession', async () => session, restores);
  replace(PublishedTestModel, 'findById', () => ({ session: () => Promise.resolve({ _id: 'publish-1', publishName: 'A' }) }), restores);
  replace(PublishHistoryModel, 'findOne', () => ({ session: () => Promise.resolve({ publishName: 'A' }) }), restores);
  replace(PublishHistoryStudentsModel, 'deleteMany', async (_filter: any, options: any) => { assert.equal(options.session, session); calls.push('children'); return { deletedCount: 1 }; }, restores);
  replace(StudentTestAssignmentModel, 'deleteMany', async (_filter: any, options: any) => { assert.equal(options.session, session); calls.push('assignments'); return { deletedCount: 2 }; }, restores);
  replace(PublishHistoryModel, 'deleteOne', async (_filter: any, options: any) => { assert.equal(options.session, session); calls.push('history'); return { deletedCount: 1 }; }, restores);
  replace(PublishedTestModel, 'deleteOne', async (_filter: any, options: any) => { assert.equal(options.session, session); calls.push('published'); return { deletedCount: 1 }; }, restores);
  try {
    const response = await invoke(getHandler(makeRouter(), '/publish-history/:publishId', 'delete'));
    assert.equal(response.status, 200);
    assert.equal(response.body.deletedAssignmentsCount, 2);
    assert.deepEqual(calls, ['children', 'assignments', 'history', 'published', 'commit']);
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
});

test('assessment deletion failure does not report success or commit partial cleanup', async () => {
  const restores: Array<() => void> = [];
  let committed = false;
  const session: any = {
    async withTransaction(callback: () => Promise<void>) { await callback(); committed = true; },
    async endSession() {},
  };
  replace(mongoose, 'startSession', async () => session, restores);
  replace(PublishedTestModel, 'findById', () => ({ session: () => Promise.resolve({ _id: 'publish-1' }) }), restores);
  replace(PublishHistoryModel, 'findOne', () => ({ session: () => Promise.resolve({ publishName: 'A' }) }), restores);
  replace(PublishHistoryStudentsModel, 'deleteMany', async () => { throw new Error('child cleanup failed'); }, restores);
  try {
    const response = await invoke(getHandler(makeRouter(), '/publish-history/:publishId', 'delete'));
    assert.equal(response.status, 500);
    assert.equal(committed, false);
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
});

test('runtime routes no longer read or write the embedded student status array', () => {
  const routeFiles = [
    '../routes/publishing.ts',
    '../routes/studentAssessments.ts',
    '../routes/reports.ts',
    '../routes/schoolsStudents.ts',
  ];
  for (const relativePath of routeFiles) {
    const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /(?:history|historyDoc|hDoc|ph)\.studentsStatus|studentsStatus\s*=\s*(?!0\b)/);
  }
  const historyRoutes = readFileSync(new URL('./publishHistory.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(historyRoutes, /history(?:Doc)?\.studentsStatus/);
  const dashboard = readFileSync(new URL('../../src/components/PublishHistorySection.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(dashboard, /hist\.studentsStatus/);
  assert.match(dashboard, /detail\?\.studentsStatus/);
});
