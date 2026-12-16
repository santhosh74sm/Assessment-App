import '../../backend/testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiEmptySuccessResponse } from '../../shared/types/api.ts';
import {
  isApiErrorResponse,
  normalizeListResponse,
  normalizePaginatedResponse,
  unwrapSuccessResponse,
} from './apiResponses.ts';

test('list normalization accepts legacy raw arrays', () => {
  const normalized = normalizeListResponse(['one', 'two']);
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  assert.deepEqual(normalized.data, ['one', 'two']);
  assert.deepEqual(normalized.metadata, {});
});

test('list normalization accepts legacy wrapped lists and preserves endpoint metadata', () => {
  const normalized = normalizeListResponse({
    students: [{ id: 'student-1' }],
    selectionTotal: 4,
    matchingSelectedIds: ['student-1'],
    requestId: 'request-1234',
  });
  assert.equal(normalized.ok, true);
  if (!normalized.ok) return;
  assert.deepEqual(normalized.data, [{ id: 'student-1' }]);
  assert.equal(normalized.metadata.selectionTotal, 4);
  assert.deepEqual(normalized.metadata.matchingSelectedIds, ['student-1']);
  assert.equal(normalized.metadata.requestId, 'request-1234');
});

test('standard list envelopes and legitimate empty lists are accepted', () => {
  const standard = normalizeListResponse({ data: ['standard-item'], requestId: 'request-1234' });
  assert.equal(standard.ok, true);
  if (!standard.ok) return;
  assert.deepEqual(standard.data, ['standard-item']);
  assert.equal(standard.metadata.requestId, 'request-1234');

  const rawEmpty = normalizeListResponse([]);
  const wrappedEmpty = normalizeListResponse({ students: [] });
  assert.equal(rawEmpty.ok, true);
  assert.equal(wrappedEmpty.ok, true);
  if (rawEmpty.ok && wrappedEmpty.ok) {
    assert.deepEqual(rawEmpty.data, []);
    assert.deepEqual(wrappedEmpty.data, []);
  }
});

test('malformed or missing list fields are detectable instead of becoming empty lists', () => {
  assert.deepEqual(normalizeListResponse({}), { ok: false, error: 'INVALID_LIST_RESPONSE' });
  assert.deepEqual(normalizeListResponse({ studnets: [{ id: 'typo' }] }), { ok: false, error: 'INVALID_LIST_RESPONSE' });
  assert.deepEqual(normalizeListResponse({ data: 'not-a-list' }), { ok: false, error: 'INVALID_LIST_RESPONSE' });
});

test('template lists preserve IDs, names, and publish modes in legacy and standard formats', () => {
  interface TemplateFixture {
    id: string;
    name: string;
    publishMode: 'Selected Questions' | 'Random Questions';
  }
  const isTemplateFixture = (value: unknown): value is TemplateFixture => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const candidate = value as Record<string, unknown>;
    return typeof candidate.id === 'string' && typeof candidate.name === 'string' &&
      (candidate.publishMode === 'Selected Questions' || candidate.publishMode === 'Random Questions');
  };
  const templates: TemplateFixture[] = [
    { id: 'template-1', name: 'Geometry', publishMode: 'Selected Questions' },
    { id: 'template-2', name: 'Algebra', publishMode: 'Random Questions' },
  ];
  for (const response of [templates, { data: templates }]) {
    const normalized = normalizeListResponse(response, isTemplateFixture);
    assert.equal(normalized.ok, true);
    if (!normalized.ok) continue;
    assert.deepEqual(normalized.data, templates);
  }
  const emptyStandard = normalizeListResponse({ data: [] }, isTemplateFixture);
  assert.equal(emptyStandard.ok, true);
  if (emptyStandard.ok) assert.deepEqual(emptyStandard.data, []);
});

test('standard envelopes unwrap while legacy domain objects with data fields remain intact', () => {
  assert.deepEqual(unwrapSuccessResponse({ data: { id: 'item-1' }, requestId: 'request-1234' }), { id: 'item-1' });
  const legacy = { id: 'legacy-item', data: { source: 'domain-value' } };
  assert.deepEqual(unwrapSuccessResponse(legacy), legacy);
});

test('empty-success response has the standard null data payload', () => {
  const response: ApiEmptySuccessResponse = { data: null, requestId: 'request-1234' };
  assert.equal(unwrapSuccessResponse(response), null);
});

test('pagination normalization supports question pages and wrapped standard pages', () => {
  const legacy = normalizePaginatedResponse({
    questions: [{ id: 'q-1' }],
    page: 2,
    limit: 25,
    total: 30,
    totalPages: 2,
    difficultyCounts: { Easy: 12 },
  });
  assert.equal(legacy.ok, true);
  if (!legacy.ok) return;
  assert.deepEqual(legacy.pagination, { page: 2, pageSize: 25, total: 30, totalPages: 2 });
  assert.equal(legacy.metadata.limit, 25);
  assert.deepEqual(legacy.metadata.difficultyCounts, { Easy: 12 });

  const standard = normalizePaginatedResponse({
    data: ['a', 'b'],
    pagination: { page: 1, pageSize: 2, total: 5, totalPages: 3 },
    selectionTotal: 8,
  });
  assert.equal(standard.ok, true);
  if (!standard.ok) return;
  assert.deepEqual(standard.data, ['a', 'b']);
  assert.deepEqual(standard.pagination, { page: 1, pageSize: 2, total: 5, totalPages: 3 });
  assert.equal(standard.metadata.selectionTotal, 8);
});

test('pagination rejects invalid ranges and accepts valid empty-result metadata', () => {
  const invalidResponses = [
    { data: [], pagination: { page: 0, pageSize: 10, total: 0, totalPages: 0 } },
    { data: [], pagination: { page: 1, pageSize: 0, total: 0, totalPages: 0 } },
    { data: [], pagination: { page: 1, pageSize: 10, total: -1, totalPages: 0 } },
    { data: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: -1 } },
    { questions: [], page: 1.5, limit: 10, total: 0, totalPages: 0 },
  ];
  for (const response of invalidResponses) {
    assert.deepEqual(normalizePaginatedResponse(response), { ok: false, error: 'INVALID_PAGINATION' });
  }

  const emptyPage = normalizePaginatedResponse({
    data: [],
    pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
  });
  assert.equal(emptyPage.ok, true);
  if (emptyPage.ok) {
    assert.deepEqual(emptyPage.pagination, { page: 1, pageSize: 10, total: 0, totalPages: 0 });
  }
});

test('error compatibility guard accepts API-02 metadata and legacy error strings', () => {
  assert.equal(isApiErrorResponse({}), false);
  assert.equal(isApiErrorResponse({ error: 'Denied' }), true);
  assert.equal(isApiErrorResponse({ error: '' }), false);
  assert.equal(isApiErrorResponse({ error: { message: 'not a string' } }), false);
  assert.equal(isApiErrorResponse({
    error: 'Try later',
    message: 'Try later',
    code: 'RATE_LIMITED',
    requestId: 'request-1234',
    retryAfterSeconds: 30,
    isConnected: false,
  }), true);
});
