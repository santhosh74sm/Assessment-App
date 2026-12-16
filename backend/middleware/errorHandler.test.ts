import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError, asHttpError } from '../errors/httpError.ts';
import { errorHandler } from './errorHandler.ts';
import { requestIdMiddleware } from './requestContext.ts';

function invoke(error: unknown, requestId = 'test-request-123') {
  const response: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    status(status: number) { this.statusCode = status; return this; },
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; },
    json(body: unknown) { this.body = body; return this; },
    headersSent: false,
  };
  const request: any = { method: 'POST', path: '/api/example', baseUrl: '/api', route: { path: '/example' }, requestId };
  errorHandler(error, request, response, () => undefined);
  return response;
}

test('HttpError retains status, code, safe-message policy, and cause', () => {
  const cause = new Error('private database detail');
  const error = new HttpError({ status: 409, code: 'CONFLICT', message: 'Already exists.', cause, safeToExpose: true });
  assert.equal(error.status, 409);
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.message, 'Already exists.');
  assert.equal(error.safeToExpose, true);
  assert.equal(error.cause, cause);
});

test('unexpected errors return a safe 500 and include request ID', () => {
  const response = invoke(new Error('C:\\private\\mongo credential=secret'));
  assert.equal(response.statusCode, 500);
  assert.equal(response.body.error, 'An unexpected error occurred.');
  assert.equal(response.body.message, response.body.error);
  assert.equal(response.body.code, 'INTERNAL_ERROR');
  assert.equal(response.body.requestId, 'test-request-123');
});

test('validation, auth, authorization, not-found, conflict, and rate-limit classes are mapped', () => {
  assert.equal(asHttpError(Object.assign(new Error('invalid'), { name: 'ValidationError' })).status, 400);
  assert.equal(asHttpError({ status: 401, message: 'Unauthorized' }).status, 401);
  assert.equal(asHttpError({ status: 403, message: 'Forbidden' }).status, 403);
  assert.equal(asHttpError({ status: 404, message: 'Missing' }).status, 404);
  assert.equal(asHttpError({ code: 11000 }).status, 409);
  assert.equal(asHttpError({ status: 429, message: 'Slow down' }).status, 429);
  assert.equal(asHttpError({ name: 'AssessmentStatusConflictError' }).status, 409);
});

test('database and transaction errors do not expose infrastructure details', () => {
  const database = invoke(Object.assign(new Error('mongodb+srv://user:password@cluster/private'), { name: 'MongoServerSelectionError' }));
  assert.equal(database.statusCode, 503);
  assert.equal(database.body.code, 'DATABASE_UNAVAILABLE');
  assert.equal(database.body.error, 'An unexpected error occurred.');
  assert.equal(JSON.stringify(database.body).includes('password'), false);
  const parser = invoke(Object.assign(new Error('body'), { type: 'entity.parse.failed' }));
  assert.equal(parser.statusCode, 400);
  assert.equal(parser.body.error, 'Invalid JSON request body.');
});

test('payload and upload errors preserve expected statuses', () => {
  assert.equal(invoke({ type: 'entity.too.large' }).statusCode, 413);
  assert.equal(invoke({ name: 'MulterError', code: 'LIMIT_FILE_SIZE' }).statusCode, 413);
  assert.equal(invoke({ name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' }).statusCode, 400);
});

test('rate-limit response retains error, message, retry code compatibility', () => {
  const response = invoke(new HttpError({ status: 429, message: 'Try later.', code: 'RATE_LIMITED' }));
  assert.equal(response.body.error, 'Try later.');
  assert.equal(response.body.message, 'Try later.');
  assert.equal(response.body.code, 'RATE_LIMITED');
});

test('direct rate-limit JSON retains retryAfterSeconds and error compatibility', () => {
  const req: any = { method: 'GET', path: '/api/example', header: () => undefined };
  const res: any = {
    statusCode: 429,
    setHeader() {},
    json(body: unknown) { this.body = body; return this; },
  };
  const original = console.error;
  console.error = () => undefined;
  try {
    requestIdMiddleware(req, res, () => undefined);
    res.json({ error: 'Try later.', retryAfterSeconds: 30 });
  } finally {
    console.error = original;
  }
  assert.equal(res.body.error, 'Try later.');
  assert.equal(res.body.retryAfterSeconds, 30);
  assert.equal(typeof res.body.requestId, 'string');
});

test('request IDs accept validated values and replace invalid values', () => {
  const run = (value?: string) => {
    const req: any = { header: () => value };
    const res: any = { setHeader(name: string, id: string) { this[name] = id; }, json(body: unknown) { this.body = body; return this; } };
    let continued = false;
    requestIdMiddleware(req, res, () => { continued = true; });
    assert.equal(continued, true);
    assert.equal(req.requestId, res['X-Request-Id']);
    return req.requestId as string;
  };
  assert.equal(run('valid-request_12'), 'valid-request_12');
  assert.match(run('bad id with spaces'), /^[0-9a-f-]{36}$/i);
});

test('error logs are structured, omit raw error text, and occur once', () => {
  const original = console.error;
  const entries: string[] = [];
  console.error = (entry?: any) => { entries.push(String(entry)); };
  try {
    invoke(new Error('Bearer secret-token student=personal-data'));
  } finally {
    console.error = original;
  }
  assert.equal(entries.length, 1);
  const log = JSON.parse(entries[0]);
  assert.equal(log.method, 'POST');
  assert.equal(log.path, '/api/example');
  assert.equal(log.requestId, 'test-request-123');
  assert.equal(log.code, 'INTERNAL_ERROR');
  assert.equal(entries[0].includes('secret-token'), false);
  assert.equal(entries[0].includes('personal-data'), false);
});
