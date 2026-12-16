import '../testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { QuestionGroupModel, QuestionModel } from '../../database/models.ts';
import { authenticate } from '../middleware/auth.ts';
import { createQuestionsRouter } from './questions.ts';
import { errorHandler } from '../middleware/errorHandler.ts';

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
