import '../testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AssessmentTemplateModel } from '../../database/models.ts';
import { errorHandler } from '../middleware/errorHandler.ts';
import { authenticate } from '../middleware/auth.ts';
import { createAssessmentTemplateRouter } from './assessmentTemplates.ts';

function createRouter() {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return createAssessmentTemplateRouter({
    parseJson2MiB: pass as any,
    formatDoc: <T = unknown>(doc: unknown) => doc as T,
    formatDocs: <T = unknown>(docs: unknown) => docs as T[],
    escapeRegExp: (value) => value,
  });
}

function findRoute(router: ReturnType<typeof createRouter>, path: string, method: 'get' | 'post' | 'delete') {
  const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
  assert.ok(layer, `${method.toUpperCase()} ${path} is registered`);
  return layer.route;
}

function createResponse() {
  const state: { status: number; body?: unknown; headersSent: boolean } = { status: 200, headersSent: false };
  const response = {
    get statusCode() { return state.status; },
    get headersSent() { return state.headersSent; },
    status(status: number) { state.status = status; return response; },
    json(body: unknown) { state.body = body; return response; },
  };
  return { state, response };
}

test('GET /templates returns the standard data envelope and preserves template fields', async () => {
  const model = AssessmentTemplateModel as any;
  const originalFind = model.find;
  const templates = [{
    id: 'template-1',
    name: 'Geometry',
    publishMode: 'Selected Questions',
    selectedQuestionIds: ['question-1'],
    shuffleQuestions: true,
    randomCount: 5,
    targets: [],
  }];
  try {
    model.find = () => ({ sort: async () => templates });
    const route = findRoute(createRouter(), '/templates', 'get');
    assert.equal(route.stack[0].handle, authenticate);
    const { state, response } = createResponse();
    await route.stack.at(-1).handle({}, response, (error?: unknown) => { throw error; });
    assert.equal(state.status, 200);
    assert.deepEqual(state.body, { data: templates });
  } finally {
    model.find = originalFind;
  }
});

test('GET /templates returns an empty data array when no templates exist', async () => {
  const model = AssessmentTemplateModel as any;
  const originalFind = model.find;
  try {
    model.find = () => ({ sort: async () => [] });
    const route = findRoute(createRouter(), '/templates', 'get');
    const { state, response } = createResponse();
    await route.stack.at(-1).handle({}, response, (error?: unknown) => { throw error; });
    assert.equal(state.status, 200);
    assert.deepEqual(state.body, { data: [] });
  } finally {
    model.find = originalFind;
  }
});

test('GET /templates forwards failures through API-02 error response handling', async () => {
  const model = AssessmentTemplateModel as any;
  const originalFind = model.find;
  const privateError = new Error('private database detail');
  let forwarded: unknown;
  try {
    model.find = () => ({ sort: async () => { throw privateError; } });
    const route = findRoute(createRouter(), '/templates', 'get');
    await route.stack.at(-1).handle({}, createResponse().response, (error?: unknown) => { forwarded = error; });
    assert.ok(forwarded instanceof Error);
    const { state, response } = createResponse();
    const originalConsoleError = console.error;
    console.error = () => undefined;
    try {
      errorHandler(forwarded, {
        method: 'GET', path: '/api/templates', baseUrl: '/api', route: { path: '/templates' }, requestId: 'template-request-1',
      } as any, response as any, () => undefined);
    } finally {
      console.error = originalConsoleError;
    }
    assert.equal(state.status, 500);
    assert.deepEqual(state.body, {
      error: 'Failed to fetch templates',
      message: 'Failed to fetch templates',
      code: 'TEMPLATE_LIST_FAILED',
      requestId: 'template-request-1',
    });
    assert.equal(JSON.stringify(state.body).includes('private database detail'), false);
  } finally {
    model.find = originalFind;
  }
});

test('POST and DELETE /templates retain their existing success response formats', async () => {
  const model = AssessmentTemplateModel as any;
  const originalFindOne = model.findOne;
  const originalCreate = model.create;
  const originalFindOneAndDelete = model.findOneAndDelete;
  const template = { id: 'template-1', name: 'Geometry', publishMode: 'Selected Questions' };
  try {
    model.findOne = async () => null;
    model.create = async () => template;
    model.findOneAndDelete = async () => template;

    const router = createRouter();
    const postRoute = findRoute(router, '/templates', 'post');
    const postResponse = createResponse();
    await postRoute.stack.at(-1).handle({ body: { name: 'Geometry', publishMode: 'Selected Questions', selectedQuestionIds: ['question-1'] } }, postResponse.response, (error?: unknown) => { throw error; });
    assert.equal(postResponse.state.status, 201);
    assert.deepEqual(postResponse.state.body, { message: "Template 'Geometry' saved successfully.", template });

    const deleteRoute = findRoute(router, '/templates/:id', 'delete');
    const deleteResponse = createResponse();
    await deleteRoute.stack.at(-1).handle({ params: { id: 'template-name' } }, deleteResponse.response, (error?: unknown) => { throw error; });
    assert.equal(deleteResponse.state.status, 200);
    assert.deepEqual(deleteResponse.state.body, { message: 'Template deleted successfully' });
  } finally {
    model.findOne = originalFindOne;
    model.create = originalCreate;
    model.findOneAndDelete = originalFindOneAndDelete;
  }
});
