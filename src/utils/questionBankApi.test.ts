import '../../backend/testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildQuestionQuery,
  filterQuestionsForRandomPool,
  mergeOrderedQuestionIds,
  requestAllQuestionPages,
  toggleQuestionIds,
} from './questionBankApi.ts';

test('Question Bank query builder keeps filters and pagination explicit', () => {
  const query = new URLSearchParams(buildQuestionQuery({
    page: 2, limit: 25, groupId: 'group-a', difficulty: 'Hard', search: '  orbit  ',
  }));
  assert.equal(query.get('page'), '2');
  assert.equal(query.get('limit'), '25');
  assert.equal(query.get('groupId'), 'group-a');
  assert.equal(query.get('difficulty'), 'Hard');
  assert.equal(query.get('search'), 'orbit');
});

test('complete question loading visits every page in server order', async () => {
  const requestedPages: number[] = [];
  const fetcher = async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    const page = Number(url.searchParams.get('page'));
    assert.equal(url.searchParams.get('limit'), '100');
    assert.equal(url.searchParams.get('groupId'), 'group-a');
    assert.equal(url.searchParams.get('difficulty'), 'Easy');
    assert.equal(url.searchParams.get('search'), 'sun');
    requestedPages.push(page);
    return new Response(JSON.stringify({
      questions: page === 1
        ? [{ id: 'q-1', groupName: 'Math', difficulty: 'Easy' }, { id: 'q-2', groupName: 'Science', difficulty: 'Hard' }]
        : [{ id: 'q-3', groupName: 'Math', difficulty: 'Easy' }],
      total: 3,
      page,
      limit: 2,
      totalPages: 2,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await requestAllQuestionPages({ groupId: 'group-a', difficulty: 'Easy', search: 'sun' }, {}, fetcher as typeof fetch);
  assert.deepEqual(requestedPages, [1, 2]);
  assert.deepEqual(result.questions.map((question) => question.id), ['q-1', 'q-2', 'q-3']);
  assert.equal(result.total, 3);
  assert.deepEqual(
    filterQuestionsForRandomPool(result.questions, new Set(['Math::Easy'])).map((question) => question.id),
    ['q-1', 'q-3'],
  );
});

test('selection updates preserve existing order and do not duplicate IDs across pages', () => {
  const selected = mergeOrderedQuestionIds(['q-3', 'q-1'], ['q-1', 'q-2', 'q-3', 'q-4']);
  assert.deepEqual(selected, ['q-3', 'q-1', 'q-2', 'q-4']);
  assert.deepEqual(toggleQuestionIds(selected, ['q-2', 'q-4'], false), ['q-3', 'q-1']);
});
