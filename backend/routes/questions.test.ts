import '../testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { QuestionGroupModel, QuestionModel, StudentTestAssignmentModel, PublishedTestModel, PublishHistoryModel } from '../../database/models.ts';
import { authenticate } from '../middleware/auth.ts';
import { createQuestionsRouter, evaluateQuestionCorrectness } from './questions.ts';
import { errorHandler } from '../middleware/errorHandler.ts';
import { hasAutomaticallyScorableAnswer } from '../services/questionScoring.ts';
import { isMatchingPairsConfiguration, serializeQuestionForRole, serializeStudentQuestion } from '../services/studentQuestionSerializer.ts';

test('new matching configurations are identified without rejecting supported question modes', () => {
  for (const question of [
    { questionType: 'Matching Pairs' },
    { questionType: 'MatchingPairs' },
    { metadata: { pairs: [{ left: 'L', right: 'R' }] } },
    { pairs: [] },
    { correctAnswer: { L: 'R' } },
  ]) assert.equal(isMatchingPairsConfiguration(question), true);
  for (const question of [
    { questionType: 'Single Selection', correctAnswer: 'A' },
    { questionType: 'Multiple Selection', correctAnswer: 'A, B' },
    { questionType: 'Ranking', correctAnswer: ['A', 'B'] },
    { defaultInput: true, correctAnswer: null },
  ]) assert.equal(isMatchingPairsConfiguration(question), false);
});

test('student serialization omits unsupported pair metadata and answer keys', () => {
  const serialized = serializeStudentQuestion({
    questionId: 'q', content: 'Prompt', options: ['A', 'B'],
    pairs: [{ left: 'L', right: 'R' }], metadata: { pairs: [{ left: 'L', right: 'R' }] },
    correctAnswer: { L: 'R' },
  });
  assert.equal('pairs' in serialized, false);
  assert.equal('metadata' in serialized, false);
  assert.equal('correctAnswer' in serialized, false);
  assert.deepEqual(serialized.options, ['A', 'B']);
});

test('P5-02 student question serialization excludes points without changing stored or admin questions', () => {
  const stored = { questionId: 'q1', content: 'Prompt', options: ['A', 'B'],
    points: 7, correctAnswer: 'A', images: [{ id: 'image', url: '/image', order: 0, role: 'question' }] };
  const before = structuredClone(stored);
  const student = serializeStudentQuestion(stored);
  assert.equal('points' in student, false);
  assert.equal('correctAnswer' in student, false);
  assert.deepEqual(student.options, ['A', 'B']);
  assert.deepEqual(serializeQuestionForRole(stored, 'admin'), before);
  assert.deepEqual(stored, before);
});

test('an array-only ranking key is eligible and grades in order', () => {
  const question = { questionType: 'Ranking', correctAnswers: ['B', 'A'] };
  assert.equal(hasAutomaticallyScorableAnswer(question), true);
  assert.equal(evaluateQuestionCorrectness(question, ['B', 'A']), true);
  assert.equal(evaluateQuestionCorrectness(question, ['A', 'B']), false);
});

test('ranking accepts comma-separated and metadata keys and supported student answer formats', () => {
  for (const key of [
    { correctAnswer: 'B, A' },
    { correctAnswer: ['B', 'A'] },
    { metadata: { expectedOrder: 'B, A' } },
    { metadata: { expectedOrder: [{ text: 'B' }, { id: 'A' }] } },
  ]) {
    const question = { isRanking: true, ...key };
    assert.equal(hasAutomaticallyScorableAnswer(question), true);
    assert.equal(evaluateQuestionCorrectness(question, ' b, a '), true);
    assert.equal(evaluateQuestionCorrectness(question, ['B', 'A']), true);
    assert.equal(evaluateQuestionCorrectness(question, [
      { id: 'stmt-1', text: 'B', rank: 1 }, { id: 'stmt-0', text: 'A', rank: 2 },
    ]), true);
    assert.equal(evaluateQuestionCorrectness(question, 'A, B'), false);
    assert.equal(evaluateQuestionCorrectness(question, ['B']), false);
    assert.equal(evaluateQuestionCorrectness(question, null), false);
  }
});

test('ranking keeps scalar then metadata key precedence and skips invalid keys', () => {
  const question = {
    isRankingQuestion: true,
    correctAnswer: 'A, B, C',
    metadata: { expectedOrder: ['B', 'C', 'A'] },
    correctAnswers: ['C', 'A', 'B'],
  };
  assert.equal(evaluateQuestionCorrectness(question, 'A, B, C'), true);
  assert.equal(evaluateQuestionCorrectness(question, 'B, C, A'), false);
  const withMetadata = { ...question, correctAnswer: '' };
  assert.equal(evaluateQuestionCorrectness(withMetadata, 'B, C, A'), true);
  assert.equal(evaluateQuestionCorrectness(withMetadata, 'C, A, B'), false);
  assert.equal(evaluateQuestionCorrectness({ ...withMetadata, metadata: { expectedOrder: [] } }, 'C, A, B'), true);
});

test('ranking without a valid explicit order remains assessor-only', () => {
  for (const key of [
    {},
    { correctAnswer: ', ,' },
    { correctAnswer: 'A, , B' },
    { correctAnswers: ['A', ''] },
    { correctAnswers: ['A', 'A'] },
    { metadata: { expectedOrder: [{}, null] } },
    { metadata: { expectedOrder: 'Review manually' } },
  ]) {
    const question = {
      isRanking: true,
      expectedResponse: 'A, B',
      metadata: { expectedResponse: 'A, B' },
      ...key,
    };
    assert.equal(hasAutomaticallyScorableAnswer(question), false);
    assert.equal(evaluateQuestionCorrectness(question, ['A', 'B']), undefined);
    assert.equal(evaluateQuestionCorrectness(question, null), undefined);
  }
});

test('non-ranking single answers retain their grading', () => {
  assert.equal(evaluateQuestionCorrectness({ correctAnswer: 'Red' }, 'Red'), true);
  assert.equal(evaluateQuestionCorrectness({ correctAnswer: 'Red' }, 'Blue'), false);
  assert.equal(evaluateQuestionCorrectness({ correctAnswer: 2 }, '2'), true);
  assert.equal(evaluateQuestionCorrectness({}, 'Red'), undefined);
});

function createRouter() {
  const pass = (_req: any, _res: any, next: () => void) => next();
  return createQuestionsRouter({
    parseJson1MiB: pass as any,
    parseStudentListPagination: () => ({ page: 1, pageSize: 20, offset: 0 }),
    escapeRegExp: (value) => value,
    formatDoc: <T = any>(doc: unknown) => doc as T,
    formatDocs: <T = any>(docs: unknown) => docs as T[],
    handleSingleImageUpload: pass as any,
    handleMultipleImagesUpload: pass as any,
    handleExcelUpload: pass as any,
  });
}

test('question create and edit reject new matching configuration before persistence', async t => {
  const router = createRouter() as any;
  const create = router.stack.find((layer: any) => layer.route?.path === '/questions' && layer.route.methods.post).route.stack.at(-1).handle;
  const edit = router.stack.find((layer: any) => layer.route?.path === '/questions/:id' && layer.route.methods.put).route.stack.at(-1).handle;
  let writes = 0;
  t.mock.method(QuestionModel, 'create', async () => { writes++; throw new Error('unexpected create'); });
  t.mock.method(QuestionModel, 'findById', async () => ({ questionType: 'Single Selection', metadata: {}, correctAnswer: 'A' }));
  const invoke = async (handler: any, body: any) => {
    let status = 200;
    await handler({ body, params: { id: 'existing' } }, {
      status(code: number) { status = code; return this; }, json() { return this; },
    }, (error: unknown) => { if (error) throw error; });
    assert.equal(status, 400);
  };
  for (const body of [{ questionType: 'Matching Pairs' }, { metadata: { pairs: [] } }, { correctAnswer: { A: 'B' } }]) {
    await invoke(create, body);
    await invoke(edit, body);
  }
  assert.equal(writes, 0);
});

test('multiple-choice creation requires a valid answer before persistence', async t => {
  const create = (createRouter() as any).stack.find((layer: any) =>
    layer.route?.path === '/questions' && layer.route.methods.post).route.stack.at(-1).handle;
  t.mock.method(QuestionGroupModel, 'findById', async () => ({ _id: 'group', name: 'Math' }));
  const persist = t.mock.method(QuestionModel, 'create', async () => assert.fail('Unexpected create'));
  for (const correctAnswer of [undefined, '', 'Unknown']) {
    let status = 200;
    await create({ body: { groupId: 'group', content: 'Q', difficulty: 'Easy',
      answerType: 'multiple', options: ['Red', 'Blue'], correctAnswer } }, {
      status(code: number) { status = code; return this; }, json() {},
    }, (error: unknown) => { throw error; });
    assert.equal(status, 400);
  }
  assert.equal(persist.mock.callCount(), 0);
});

test('multiple-choice edits preserve omitted keys, validate replacements and grade unordered answers', async t => {
  const router = createRouter() as any;
  const edit = router.stack.find((layer: any) => layer.route?.path === '/questions/:id' && layer.route.methods.put)
    .route.stack.at(-1).handle;
  const save = t.mock.fn(async () => {});
  const question = {
    _id: 'q', answerType: 'multiple' as const, options: ['Red', 'Blue', 'Green'],
    correctAnswer: 'Red + Blue', correctAnswers: ['Red', 'Blue'], content: 'Original', difficulty: 'Easy' as 'Easy' | 'Hard', save,
  };
  t.mock.method(QuestionModel, 'findById', async () => question);
  for (const model of [StudentTestAssignmentModel, PublishedTestModel, PublishHistoryModel]) {
    t.mock.method(model, 'find', async () => []);
  }
  async function update(body: object) {
    let status = 200;
    await edit({ params: { id: 'q' }, body }, {
      status(code: number) { status = code; return this; }, json() {},
    }, (error: unknown) => { throw error; });
    return status;
  }
  assert.equal(await update({ content: 'Edited' }), 200);
  assert.equal(await update({ difficulty: 'Hard' }), 200);
  assert.equal(question.content, 'Edited');
  assert.equal(question.difficulty, 'Hard');
  assert.equal(question.correctAnswer, 'Red + Blue');
  assert.deepEqual(question.correctAnswers, ['Red', 'Blue']);
  assert.equal(evaluateQuestionCorrectness(question, ['Blue', 'Red']), true);
  assert.equal(await update({ correctAnswers: ['Green', 'Blue'] }), 200);
  assert.equal(question.correctAnswer, 'Green, Blue');
  assert.equal(evaluateQuestionCorrectness(question, ['Blue', 'Green']), true);
  assert.equal(evaluateQuestionCorrectness(question, ['Blue']), false);
  assert.equal(await update({ correctAnswer: 'A + C' }), 200);
  assert.deepEqual(question.correctAnswers, ['A', 'C']);
  assert.equal(evaluateQuestionCorrectness(question, ['Green', 'Red']), true);
  assert.equal(save.mock.callCount(), 4);
  for (const invalid of [
    { correctAnswers: [] }, { correctAnswer: null }, { correctAnswer: ' ' }, { correctAnswers: null },
    { correctAnswer: 'Red,' }, { correctAnswers: ['Blue', ''] }, { correctAnswers: ['Blue', 'Unknown'] },
    { correctAnswers: [false] }, { correctAnswer: {} }, { correctAnswers: ['A', 'Red'] },
    { correctAnswers: ['Blue'], correctAnswer: 'Red' }, { options: ['Red', 'Blue'] },
  ]) {
    const before = JSON.stringify(question);
    assert.equal(await update({ content: 'Rejected', ...invalid }), 400);
    assert.equal(JSON.stringify(question), before);
    assert.equal(save.mock.callCount(), 4);
  }
});

test('/question-groups returns group summaries from counts without loading Question documents', async () => {
  const groups = [
    { _id: { toString: () => 'group-a' }, name: 'Math', description: 'Math questions', createdAt: new Date('2025-01-01') },
    { _id: { toString: () => 'group-b' }, name: 'Science', description: 'Science questions', createdAt: new Date('2025-01-02') },
  ];
  const aggregatedCounts = [
    { _id: { groupId: 'group-a', groupName: 'math', difficulty: 'easy' }, count: 2 },
    { _id: { groupId: 'group-a', groupName: 'math', difficulty: 'medium' }, count: 1 },
    // Preserve the legacy group-name fallback when a question's groupId is stale.
    { _id: { groupId: 'old-group-id', groupName: 'math', difficulty: 'hard' }, count: 1 },
    { _id: { groupId: 'group-b', groupName: 'science', difficulty: 'medium' }, count: 3 },
  ];

  const originalGroupFind = QuestionGroupModel.find;
  const originalQuestionFind = QuestionModel.find;
  const originalAggregate = QuestionModel.aggregate;
  let findCalled = false;
  let aggregatePipeline: any[] | undefined;

  try {
    (QuestionGroupModel as any).find = () => ({ sort: async () => groups });
    (QuestionModel as any).find = () => {
      findCalled = true;
      throw new Error('Question documents must not be loaded by /question-groups.');
    };
    (QuestionModel as any).aggregate = async (pipeline: any[]) => {
      aggregatePipeline = pipeline;
      return aggregatedCounts;
    };

    const router = createRouter();
    const routeLayer = (router as any).stack.find((layer: any) =>
      layer.route?.path === '/question-groups' && layer.route.methods.get
    );
    assert.ok(routeLayer, 'GET /question-groups route is registered');
    assert.equal(routeLayer.route.stack[0].handle, authenticate, 'authentication middleware remains enabled');
    assert.equal(routeLayer.route.stack.length, 3, 'role authorization and route handler remain registered');

    let responseBody: any;
    let responseStatus = 200;
    const response = {
      status(status: number) { responseStatus = status; return this; },
      json(body: unknown) { responseBody = body; return this; },
    };
    const handler = routeLayer.route.stack.at(-1).handle;
    await handler({ user: { role: 'super_admin' } }, response, () => {});

    assert.equal(responseStatus, 200);
    assert.equal(findCalled, false);
    assert.ok(aggregatePipeline, 'Question Bank summary aggregation was executed');
    assert.deepEqual(Object.keys(aggregatePipeline[0].$project).sort(), ['difficulty', 'groupId', 'groupName']);
    assert.deepEqual(aggregatePipeline[1].$group._id, {
      groupId: '$groupId', groupName: '$groupName', difficulty: '$difficulty',
    });

    assert.deepEqual(responseBody.map((group: any) => ({
      id: group.id,
      _id: group._id,
      name: group.name,
      questionCount: group.questionCount,
      easyCount: group.easyCount,
      mediumCount: group.mediumCount,
      hardCount: group.hardCount,
    })), [
      { id: 'group-a', _id: 'group-a', name: 'Math', questionCount: 4, easyCount: 2, mediumCount: 1, hardCount: 1 },
      { id: 'group-b', _id: 'group-b', name: 'Science', questionCount: 3, easyCount: 0, mediumCount: 3, hardCount: 0 },
    ]);
    assert.deepEqual(responseBody[0].breakdown.Easy, { count: 2, questions: [] });
    assert.deepEqual(responseBody[0].breakdown.Hard, { count: 1, questions: [] });
  } finally {
    (QuestionGroupModel as any).find = originalGroupFind;
    (QuestionModel as any).find = originalQuestionFind;
    (QuestionModel as any).aggregate = originalAggregate;
  }
});

test('/questions returns a validated page and matching filtered total', async () => {
  const originalFind = QuestionModel.find;
  const originalCountDocuments = QuestionModel.countDocuments;
  let capturedQuery: any;
  let capturedProjection: any;
  let capturedSort: any;
  let capturedSkip: number | undefined;
  let capturedLimit: number | undefined;
  try {
    (QuestionModel as any).find = (query: any, projection: any) => {
      capturedQuery = query;
      capturedProjection = projection;
      return {
        sort(value: any) {
          capturedSort = value;
          return {
            skip(value: number) {
              capturedSkip = value;
              return {
                limit(value: number) {
                  capturedLimit = value;
                  return Promise.resolve([{ _id: 'question-3', content: 'page result' }]);
                },
              };
            },
          };
        },
      };
    };
    (QuestionModel as any).countDocuments = async (query: any) => {
      if (query === capturedQuery) return 123;
      return 7;
    };

    const router = createRouter();
    const routeLayer = (router as any).stack.find((layer: any) =>
      layer.route?.path === '/questions' && layer.route.methods.get
    );
    assert.ok(routeLayer, 'GET /questions route is registered');
    assert.equal(routeLayer.route.stack[0].handle, authenticate, 'authentication middleware remains enabled');
    let responseBody: any;
    let responseStatus = 200;
    const response = {
      status(status: number) { responseStatus = status; return this; },
      json(body: unknown) { responseBody = body; return this; },
    };
    await routeLayer.route.stack.at(-1).handle({
      user: { role: 'super_admin' },
      query: { page: '3', limit: '25', groupId: 'group-a', difficulty: 'Easy', search: '  circle  ' },
    }, response, () => {});

    assert.equal(responseStatus, 200);
    assert.deepEqual(capturedQuery.groupId, 'group-a');
    assert.deepEqual(capturedQuery.difficulty, 'Easy');
    assert.ok(capturedQuery.$or.some((clause: any) => clause.content?.source === 'circle'));
    assert.equal(capturedProjection, undefined);
    assert.deepEqual(capturedSort, { createdAt: -1, _id: -1 });
    assert.equal(capturedSkip, 50);
    assert.equal(capturedLimit, 25);
    assert.deepEqual(responseBody, {
      questions: [{ _id: 'question-3', content: 'page result' }],
      total: 123,
      page: 3,
      limit: 25,
      totalPages: 5,
      difficultyCounts: { Easy: 7, Medium: 7, Hard: 7 },
    });
  } finally {
    (QuestionModel as any).find = originalFind;
    (QuestionModel as any).countDocuments = originalCountDocuments;
  }
});

test('/questions rejects invalid page and limit values before querying', async () => {
  const originalFind = QuestionModel.find;
  let findCalled = false;
  try {
    (QuestionModel as any).find = () => { findCalled = true; throw new Error('must not query'); };
    const router = createRouter();
    const routeLayer = (router as any).stack.find((layer: any) =>
      layer.route?.path === '/questions' && layer.route.methods.get
    );
    const response = { statusCode: 200, body: undefined as any,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; },
    };
    for (const query of [{ page: '0' }, { limit: '101' }, { page: '1.5' }]) {
      response.statusCode = 200;
      await routeLayer.route.stack.at(-1).handle({ user: { role: 'super_admin' }, query }, response, () => {});
      assert.equal(response.statusCode, 400);
    }
    assert.equal(findCalled, false);
  } finally {
    (QuestionModel as any).find = originalFind;
  }
});

test('/questions uses page 1 and limit 50 by default', async () => {
  const originalFind = QuestionModel.find;
  const originalCountDocuments = QuestionModel.countDocuments;
  let capturedSkip: number | undefined;
  let capturedLimit: number | undefined;
  try {
    (QuestionModel as any).find = () => ({
      sort: () => ({
        skip(value: number) {
          capturedSkip = value;
          return { limit(value: number) { capturedLimit = value; return Promise.resolve([]); } };
        },
      }),
    });
    (QuestionModel as any).countDocuments = async () => 0;
    const router = createRouter();
    const routeLayer = (router as any).stack.find((layer: any) =>
      layer.route?.path === '/questions' && layer.route.methods.get
    );
    let responseBody: any;
    const response = { status: () => response, json: (body: unknown) => { responseBody = body; return response; } };
    await routeLayer.route.stack.at(-1).handle({ user: { role: 'super_admin' }, query: {} }, response, () => {});
    assert.equal(capturedSkip, 0);
    assert.equal(capturedLimit, 50);
    assert.deepEqual(responseBody, { questions: [], total: 0, page: 1, limit: 50, totalPages: 0 });
  } finally {
    (QuestionModel as any).find = originalFind;
    (QuestionModel as any).countDocuments = originalCountDocuments;
  }
});

test('/question-groups forwards unexpected failures with a safe centralized response', async () => {
  const originalFind = QuestionGroupModel.find;
  const originalLog = console.error;
  const logs: string[] = [];
  try {
    (QuestionGroupModel as any).find = () => { throw new Error('mongodb://user:secret@private-host student personal data'); };
    console.error = (value?: any) => { logs.push(String(value)); };
    const router = createRouter();
    const routeLayer = (router as any).stack.find((layer: any) =>
      layer.route?.path === '/question-groups' && layer.route.methods.get
    );
    const response: any = {
      statusCode: 200,
      headersSent: false,
      status(status: number) { this.statusCode = status; return this; },
      json(body: unknown) { this.body = body; return this; },
    };
    const request: any = {
      user: { role: 'super_admin' }, method: 'GET', path: '/api/question-groups',
      baseUrl: '/api', route: { path: '/question-groups' }, requestId: 'question-test-123',
    };
    await routeLayer.route.stack.at(-1).handle(request, response, (error?: unknown) => {
      if (error) errorHandler(error, request, response, () => {});
    });
    assert.equal(response.statusCode, 500);
    assert.equal(response.body.error, 'Failed to fetch question groups');
    assert.equal(response.body.code, 'QUESTION_GROUP_LIST_FAILED');
    assert.equal(response.body.requestId, 'question-test-123');
    assert.equal(JSON.stringify(response.body).includes('secret'), false);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].includes('private-host'), false);
    assert.equal(logs[0].includes('personal data'), false);
  } finally {
    console.error = originalLog;
    (QuestionGroupModel as any).find = originalFind;
  }
});
