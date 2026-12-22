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
import { isPublishHistoryDetail } from '../../src/components/PublishHistorySection.tsx';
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

function getHandler(router: any, path: string, method: 'get' | 'post' | 'delete') {
  const route = router.stack.find((layer: any) => layer.route?.path === path && layer.route.methods[method]);
  return route.route.stack.at(-1).handle;
}

test('pause and resume have one status owner, even when a write fails or its result is lost', async () => {
  const restores: Array<() => void> = [];
  const router = makeRouter();
  const publication = { _id: 'publish-1', status: 'ACTIVE', isPaused: false };
  const history = { publishId: 'publish-1', status: 'ACTIVE', isPaused: false };
  let failure: 'before' | 'after' | undefined;
  replace(PublishedTestModel, 'findByIdAndUpdate', async (_id: string, update: any) => {
    if (failure === 'before') throw new Error('write rejected');
    Object.assign(publication, update.$set);
    if (failure === 'after') throw new Error('result lost');
    return publication;
  }, restores);
  replace(PublishHistoryModel, 'findOneAndUpdate', () => assert.fail('live publication must not write history'), restores);
  replace(PublishHistoryModel, 'find', () => query([history]), restores);
  replace(PublishedTestModel, 'find', () => query([publication]), restores);
  replace(StudentTestAssignmentModel, 'aggregate', async () => [], restores);
  const action = (verb: string) => invoke(getHandler(router, '/publish-history/:publishId/' + verb, 'post'));
  const read = async (status: string, isPaused: boolean) => {
    const response = await invoke(getHandler(router, '/publish-history', 'get'));
    assert.equal(response.status, 200);
    assert.equal(response.body[0].status, status);
    assert.equal(response.body[0].isPaused, isPaused);
    assert.equal(publication.status, status);
    assert.equal(publication.isPaused, isPaused);
  };
  try {
    failure = 'before';
    assert.equal((await action('pause')).status, 500);
    await read('ACTIVE', false);
    failure = 'after';
    assert.equal((await action('pause')).status, 500);
    await read('PAUSED', true);
    failure = 'before';
    assert.equal((await action('resume')).status, 500);
    await read('PAUSED', true);
    failure = undefined;
    assert.equal((await action('resume')).status, 200);
    await read('ACTIVE', false);
    assert.equal((await action('pause')).status, 200);
    assert.equal((await action('pause')).status, 200);
    await read('PAUSED', true);
    assert.equal(history.status, 'ACTIVE');
  } finally {
    restores.reverse().forEach(restore => restore());
  }
});

test('history-only pause and resume keep the archived-record fallback', async () => {
  const restores: Array<() => void> = [];
  const history = { publishId: 'publish-1', status: 'ACTIVE', isPaused: false };
  replace(PublishedTestModel, 'findByIdAndUpdate', async () => null, restores);
  replace(PublishHistoryModel, 'findOneAndUpdate', async (_filter: unknown, update: any) =>
    Object.assign(history, update.$set), restores);
  try {
    const router = makeRouter();
    assert.equal((await invoke(getHandler(router, '/publish-history/:publishId/pause', 'post'))).status, 200);
    assert.deepEqual(history, { publishId: 'publish-1', status: 'PAUSED', isPaused: true });
    assert.equal((await invoke(getHandler(router, '/publish-history/:publishId/resume', 'post'))).status, 200);
    assert.deepEqual(history, { publishId: 'publish-1', status: 'ACTIVE', isPaused: false });
  } finally {
    restores.reverse().forEach(restore => restore());
  }
});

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
    questions: [{ questionId, content: 'Q', timeAllowedSeconds: 60, points: 7, correctAnswer: 'A' }] };
  const status = { _id: 'row', studentId, status: 'NOT_STARTED' };
  const session = { withTransaction: (run: () => unknown) => run(), endSession() {} };
  replace(mongoose, 'startSession', async () => session, restores);
  replace(UserModel, 'findOne', () => query({ uniqueStudentId: studentId, schoolId: 'school', className: 'Grade 6', section: 'B' }), restores);
  replace(PublishedTestModel, 'find', async () => [pub], restores);
  replace(PublishedTestModel, 'findById', async () => pub, restores);
  replace(PublishedTestModel, 'updateOne', async () => ({ matchedCount: 1 }), restores);
  replace(QuestionModel, 'find', () => query([{ _id: questionId }]), restores);
  replace(StudentTestAssignmentModel, 'find', () => query([assignment]), restores);
  replace(StudentTestAssignmentModel, 'findOne', async () => assignment, restores);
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
      { set() { return this; }, json: (body: unknown) => body }, (error: unknown) => { throw error; });
  };
  try {
    const cards = await call('/student/tests');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].canStart, true);
    assert.equal(status.status, 'NOT_STARTED');
    const started = await call('/student/tests/:assignmentId/start');
    assert.equal(started.status, 'IN_PROGRESS');
    assert.deepEqual(started.questions.map((q: any) => q.questionId), [questionId]);
    assert.equal(started.questions[0].points, undefined);
    assert.equal(started.questions[0].correctAnswer, undefined);
    assert.equal(assignment.questions[0].points, 7);
    assert.equal(status.status, 'IN_PROGRESS');
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('student list projects card data and question IDs while preserving counts and deadline eligibility', async () => {
  const restores: Array<() => void> = [];
  const live = new mongoose.Types.ObjectId().toString();
  const deleted = new mongoose.Types.ObjectId().toString();
  const now = new Date('2026-12-15T05:29:59.000Z');
  const deadline = new Date('2026-12-15T05:30:00.000Z');
  const assignments = [
    { _id: 'new', publishedTestId: 'pub', status: 'NOT_STARTED', publishName: 'Fallback',
      questions: [{ questionId: live, content: 'Large content', studentAnswer: 'A' },
        { questionId: deleted, writtenExplanation: 'Private answer' }] },
    { _id: 'active', publishedTestId: 'pub', status: 'IN_PROGRESS', exitType: null,
      questions: [{ questionId: live, options: ['A', 'B'] }] },
    { _id: 'done', publishedTestId: 'pub', status: 'COMPLETED', exitType: null,
      questions: [{ questionId: live, earnedPoints: 10 }] },
  ];
  const publication = { _id: 'pub', publishName: 'Assessment', status: 'ACTIVE', isPaused: false,
    startDate: '2026-12-15', startTime: '10:00', endDate: '2026-12-15', endTime: '11:00',
    startAtUtc: new Date('2026-12-15T04:30:00.000Z'), endAtUtc: deadline,
    questionsSnapshot: [{ studentAnswer: 'private' }] };
  const projected = (doc: any, fields: Record<string, number>) => Object.fromEntries(
    Object.keys(fields).filter(key => !key.startsWith('questions.') && key in doc).map(key => [key, doc[key]]));
  replace(StudentTestAssignmentModel, 'find', (filter: any, fields: Record<string, number>) => {
    assert.deepEqual(filter, { studentId: 'student-1' });
    for (const field of ['_id', 'publishedTestId', 'publishName', 'studentName', 'schoolAdmissionNumber',
      'status', 'exitType', 'startTime', 'endTime', 'questions.questionId', 'questions.id', 'questions._id']) {
      assert.equal(fields[field], 1, field);
    }
    assert.equal(fields.questions, undefined);
    const rows = assignments.map(a => ({ ...projected(a, fields),
      questions: a.questions.map(q => Object.fromEntries(Object.entries(q).filter(([key]) =>
        fields[`questions.${key}`] === 1))) }));
    assert.equal(JSON.stringify(rows).includes('Private answer'), false);
    return query(rows);
  }, restores);
  replace(PublishedTestModel, 'find', (filter: any, fields: Record<string, number>) => {
    assert.deepEqual(filter, { _id: { $in: ['pub', 'pub', 'pub'] } });
    for (const field of ['_id', 'publishName', 'status', 'isPaused', 'startDate', 'startTime',
      'endDate', 'endTime', 'startAtUtc', 'endAtUtc']) assert.equal(fields[field], 1, field);
    assert.equal(fields.questionsSnapshot, undefined);
    return Promise.resolve([projected(publication, fields)]);
  }, restores);
  replace(UserModel, 'findOne', (_filter: unknown, fields: Record<string, number>) => {
    assert.deepEqual(fields, { studentName: 1, schoolAdmissionNumber: 1 });
    return query({ studentName: 'Student', schoolAdmissionNumber: '42' });
  }, restores);
  const userId = new mongoose.Types.ObjectId().toString();
  replace(UserModel, 'findById', (id: string, fields: Record<string, number>) => {
    assert.equal(id, userId);
    assert.deepEqual(fields, { studentName: 1, schoolAdmissionNumber: 1 });
    return query({ studentName: 'Student', schoolAdmissionNumber: '42' });
  }, restores);
  replace(QuestionModel, 'find', (_filter: unknown, fields: Record<string, number>) => {
    assert.deepEqual(fields, { _id: 1 });
    return query([{ _id: live }]);
  }, restores);
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: () => {}, parseJson5MiB: () => {}, answerRateLimiter: () => {},
    requireStudentRole: () => () => {}, getServerAuthoritativeNow: () => now, escapeRegExp: value => value,
  });
  const handler = getHandler(router, '/student/tests', 'get');
  const list = (includeUserId = false) => handler({ user: { role: 'student', studentId: 'student-1',
    ...(includeUserId ? { userId } : {}) } },
    { json: (body: unknown) => body }, (error: unknown) => { throw error; });
  try {
    const before = await list();
    assert.deepEqual(before.map((card: any) => [card.status, card.totalQuestions, card.canStart, card.canResume]),
      [['NOT_STARTED', 1, true, false], ['IN_PROGRESS', 1, false, true], ['COMPLETED', 1, false, false]]);
    assert.deepEqual(Object.keys(before[0]).sort(), ['id', '_id', 'assignmentId', 'publishedTestId',
      'studentName', 'schoolAdmissionNumber', 'publishName', 'status', 'exitType', 'totalQuestions',
      'startDate', 'startTime', 'endDate', 'endTime', 'isUpcoming', 'isExpired', 'isScheduleInvalid',
      'serverNow', 'assessmentEndAtUtc', 'isPaused', 'canStart', 'canResume'].sort());
    assert.equal(before[0].studentName, 'Student');
    assert.equal(before[0].assessmentEndAtUtc, deadline.toISOString());
    assert.equal(JSON.stringify(before).includes('studentAnswer'), false);
    now.setTime(deadline.getTime());
    const atDeadline = await list();
    assert.equal(atDeadline[0].canStart, false);
    assert.equal(atDeadline[1].canResume, false);
    assert.equal(atDeadline[0].isExpired, true);
    assert.equal(atDeadline[0].status, 'NOT_STARTED');
    assert.deepEqual(await list(true), atDeadline);
  } finally { restores.reverse().forEach(restore => restore()); }
});

test('Publish History detail preserves API status lists while sourcing them from child documents', async () => {
  const restores: Array<() => void> = [];
  const history = {
    _id: 'history-id', publishId: 'publish-1', publishName: 'Assessment',
    status: 'PAUSED', isPaused: true,
    studentsStatus: [{ studentId: 'stale-embedded', status: 'COMPLETED' }],
    targets: [], questionsSnapshot: [], questionIds: [], schoolName: 'North',
  };
  const assignment = { studentId: 'student-1', status: 'COMPLETED', schoolName: 'North', scoreOutOf100: 90, className: '5', section: 'A' };
  const status = { publishId: 'publish-1', studentId: 'student-1', uniqueStudentId: 'student-1', status: 'COMPLETED', scoreOutOf100: 90, schoolName: 'North' };
  replace(PublishHistoryModel, 'findOne', () => Promise.resolve(history), restores);
  replace(PublishedTestModel, 'findById', () => query({ status: 'ACTIVE', isPaused: false }), restores);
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
    assert.equal(response.body.status, 'ACTIVE');
    assert.equal(response.body.isPaused, false);
    assert.equal(response.body.studentsStatus.some((row: any) => row.studentId === 'stale-embedded'), false);
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
});

test('Publish History detail normalizes nullable historical images without changing stored snapshots', async () => {
  const images = [
    { id: 'caption-null', url: '/a', label: 'Picture A', caption: null, order: 0, role: 'question', optionIndex: 2 },
    { id: 'index-null', url: '/b', caption: 'Picture B', order: 1, role: 'question', optionIndex: null },
    { id: 'both-null', url: '/c', caption: null, order: 2, role: 'question', optionIndex: null, extra: 'kept' },
    { id: 'absent', url: '/d', order: 3, role: 'question' },
    { id: 'zero', url: '/e', caption: 'Choice A', order: 4, role: 'option', optionIndex: 0 },
    { id: 'nonzero', url: '/f', caption: 'Choice B', order: 5, role: 'option', optionIndex: 3 },
  ];
  const snapshots = Array.from({ length: 8 }, (_, index) => ({
    id: `q${index + 1}`, questionId: `q${index + 1}`, groupName: 'General',
    difficulty: 'Medium', content: `Question ${index + 1}`, points: 2,
    timeAllowedSeconds: 30, correctAnswer: 'A', images: index === 6 ? images : [],
  }));
  const original = structuredClone(snapshots);
  const liveQuestions = snapshots.map((snapshot) => ({
    _id: snapshot.id, groupName: snapshot.groupName, difficulty: snapshot.difficulty,
    content: snapshot.content, points: snapshot.points, timeSeconds: 30,
    correctAnswer: 'A', answerType: 'single', images: [],
  }));
  const response = await invokeImageDetail({ historySnapshots: snapshots, liveQuestions });
  assert.equal(response.status, 200);
  assert.equal(response.body.questions.length, 8);
  assert.equal(response.body.questionsSnapshot.length, 8);
  assert.equal(isPublishHistoryDetail(response.body), true);
  for (const field of ['questions', 'questionsSnapshot']) {
    const actual = response.body[field][6].images;
    assert.deepEqual(actual.map((image: any) => image.id), images.map((image) => image.id));
    assert.deepEqual(actual.map((image: any) => image.order), [0, 1, 2, 3, 4, 5]);
    assert.equal('caption' in actual[0], false);
    assert.equal(actual[0].optionIndex, 2);
    assert.equal(actual[1].caption, 'Picture B');
    assert.equal('optionIndex' in actual[1], false);
    assert.equal('caption' in actual[2], false);
    assert.equal('optionIndex' in actual[2], false);
    assert.equal(actual[2].extra, 'kept');
    assert.deepEqual(actual[3], images[3]);
    assert.deepEqual(actual[4], images[4]);
    assert.deepEqual(actual[5], images[5]);
  }
  assert.deepEqual(snapshots, original);
  assert.equal(response.body.status, 'ACTIVE');
  assert.equal(response.body.studentsStatus.length, 0);
  assert.equal(response.body.totalQuestionsCount, 8);
  assert.equal(response.body.questions[6].points, 2);
  assert.equal(response.body.questions[6].timeAllowedSeconds, 30);
  assert.equal(response.body.questions[6].correctAnswer, 'A');
});

test('Publish History detail normalizes published, live, and legacy assignment image fallbacks', async () => {
  for (const source of ['published', 'live', 'assignment'] as const) {
    const image = { id: source, url: `/${source}`, label: 'Picture A', caption: null,
      order: 0, role: 'question', optionIndex: null };
    const question = { id: 'q1', questionId: 'q1', groupName: 'General',
      difficulty: 'Medium', content: 'Question', images: [image] };
    const liveQuestion = { _id: 'q1', groupName: 'General', difficulty: 'Medium',
      content: 'Question', answerType: 'single', images: source === 'live' ? [image] : [] };
    const response = await invokeImageDetail({
      historyQuestionIds: source === 'live' ? ['q1'] : [],
      publishedSnapshots: source === 'published' ? [question] : [],
      assignmentQuestions: source === 'assignment' ? [question] : [],
      liveQuestions: [liveQuestion],
    });
    assert.equal(response.status, 200, source);
    assert.equal(isPublishHistoryDetail(response.body), true, source);
    assert.deepEqual(response.body.questions[0].images, [{ id: source, url: `/${source}`,
      label: 'Picture A', order: 0, role: 'question' }]);
    if (source === 'published') {
      assert.deepEqual(response.body.questionsSnapshot[0].images, response.body.questions[0].images);
    }
    assert.equal(image.caption, null);
    assert.equal(image.optionIndex, null);
  }
});

test('Publish History detail leaves malformed non-null image metadata for strict validation', async () => {
  for (const invalid of [{ caption: 4 }, { optionIndex: '0' }]) {
    const image = { id: 'bad', url: '/bad', order: 0, ...invalid };
    const question = { id: 'q1', questionId: 'q1', groupName: 'General',
      difficulty: 'Medium', content: 'Question', images: [image] };
    const response = await invokeImageDetail({ historySnapshots: [question], liveQuestions: [{
      _id: 'q1', groupName: 'General', difficulty: 'Medium', content: 'Question', answerType: 'single',
    }] });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.questions[0].images[0], image);
    assert.equal(isPublishHistoryDetail(response.body), false);
  }
});

async function invokeImageDetail({ historySnapshots = [], publishedSnapshots = [], historyQuestionIds = [],
  assignmentQuestions = [], liveQuestions = [] }: {
  historySnapshots?: any[]; publishedSnapshots?: any[]; historyQuestionIds?: string[];
  assignmentQuestions?: any[]; liveQuestions?: any[];
}) {
  const restores: Array<() => void> = [];
  const history = { publishId: 'publish-1', publishName: 'Assessment 4', schoolName: 'School',
    status: 'ACTIVE', totalRecipients: assignmentQuestions.length ? 1 : 0,
    questionsSnapshot: historySnapshots, questionIds: historyQuestionIds, targets: [] };
  const assignments = assignmentQuestions.length ? [{ studentId: 'student-1',
    schoolName: 'School', questions: assignmentQuestions }] : [];
  const statuses = assignmentQuestions.length ? [{ publishId: 'publish-1',
    studentId: 'student-1', status: 'NOT_STARTED' }] : [];
  replace(PublishHistoryModel, 'findOne', () => Promise.resolve(history), restores);
  replace(PublishedTestModel, 'findById', () => query({ status: 'ACTIVE', questionsSnapshot: publishedSnapshots }), restores);
  replace(StudentTestAssignmentModel, 'find', async () => assignments, restores);
  replace(PublishHistoryStudentsModel, 'find', () => query(statuses), restores);
  replace(UserModel, 'find', () => query([]), restores);
  replace(SchoolModel, 'find', async () => [], restores);
  replace(QuestionModel, 'find', () => query(liveQuestions), restores);
  replace(QuestionGroupModel, 'find', () => query([]), restores);
  try {
    return await invoke(getHandler(makeRouter(), '/publish-history/:publishId', 'get'));
  } finally {
    restores.reverse().forEach((restore) => restore());
  }
}

test('student resume preserves the active deadline and repairs legacy progress past timed-out questions', async () => {
  const restores: Array<() => void> = [];
  const pass = () => {};
  const router = createStudentAssessmentsRouter({
    parseJson1MiB: pass, parseJson5MiB: pass, answerRateLimiter: pass, requireStudentRole: () => pass,
    getServerAuthoritativeNow: () => new Date(), escapeRegExp: value => value,
  });
  const studentId = 'student-1';
  const questions = [
    { questionId: 'q1', studentAnswer: 'B', writtenExplanation: 'Reason', timeTakenSeconds: 5 },
    { questionId: 'q2', studentAnswer: null, timeTakenSeconds: 30, timeAllowedSeconds: 30 },
    { questionId: 'q3', studentAnswer: null, timeAllowedSeconds: 60, points: 9, correctAnswer: 'A' },
  ];
  const deadline = new Date(Date.now() + 60_000);
  const assignment = {
    _id: 'assignment', publishedTestId: 'pub', studentId, status: 'IN_PROGRESS', questions,
    activeQuestionId: 'q3', activeQuestionStartedAt: new Date(), activeQuestionDeadlineAt: deadline as Date | null,
    timerVersion: 3,
  };
  let writes = 0;
  replace(PublishedTestModel, 'findById', async () => ({ startDate: 'Today', endDate: 'Open' }), restores);
  replace(StudentTestAssignmentModel, 'findOne', async () => assignment, restores);
  replace(PublishHistoryStudentsModel, 'find', () => ({
    exec: async () => [{ _id: 'row', studentId, status: 'IN_PROGRESS' }],
  }), restores);
  replace(StudentTestAssignmentModel, 'findOneAndUpdate', async (_filter: unknown, update: any) => {
    writes++;
    return Object.assign(assignment, update.$set);
  }, restores);
  const start = () => getHandler(router, '/student/tests/:assignmentId/start', 'post')(
    { user: { role: 'student', studentId }, params: { assignmentId: assignment._id } },
    { set() { return this; }, json: (body: unknown) => body },
    (err: unknown) => { throw err; },
  );
  try {
    const resumed = await start();
    assert.equal(writes, 0);
    assert.equal(resumed.activeQuestionId, 'q3');
    assert.equal(resumed.activeQuestionDeadlineAt, deadline.toISOString());
    assert.equal(resumed.timerVersion, 3);
    assert.deepEqual(resumed.questions.map((q: any) => q.questionId), ['q3']);
    assert.equal(resumed.questions[0].points, undefined);
    assert.equal(resumed.questions[0].correctAnswer, undefined);
    assert.equal(assignment.questions[2].points, 9);
    assert.equal(assignment.questions[0].studentAnswer, 'B');
    assert.equal(assignment.questions[0].writtenExplanation, 'Reason');
    assert.equal(assignment.questions[1].timeTakenSeconds, 30);

    assignment.activeQuestionId = 'missing';
    assignment.activeQuestionDeadlineAt = null;
    const repaired = await start();
    assert.equal(writes, 1);
    assert.equal(repaired.activeQuestionId, 'q3');
    assert.equal(repaired.timerVersion, 1);
    assert.ok(repaired.remainingSeconds > 0);
  } finally {
    restores.reverse().forEach(restore => restore());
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
