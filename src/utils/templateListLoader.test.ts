import '../../backend/testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchTemplateListWithRetry } from './templateListLoader.ts';

interface TemplateFixture {
  id: string;
  name: string;
  publishMode: 'Selected Questions' | 'Random Questions';
}

const isTemplate = (value: unknown): value is TemplateFixture => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.id === 'string' && typeof candidate.name === 'string' &&
    (candidate.publishMode === 'Selected Questions' || candidate.publishMode === 'Random Questions');
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

test('loading stays active through an automatic retry and a successful envelope returns templates', async () => {
  let attempts = 0;
  let loading = false;
  const loadingChanges: boolean[] = [];
  const retryGate = deferred<void>();
  const retryScheduled = deferred<void>();
  const templates: TemplateFixture[] = [{ id: 'template-1', name: 'Geometry', publishMode: 'Selected Questions' }];

  const pending = (async () => {
    loading = true;
    loadingChanges.push(true);
    try {
      return await fetchTemplateListWithRetry(
        async () => {
          attempts += 1;
          return attempts === 1 ? jsonResponse({ error: 'Temporarily unavailable' }, 503) : jsonResponse({ data: templates });
        },
        isTemplate,
        {
          delay: async (milliseconds) => {
            assert.equal(milliseconds, 800);
            retryScheduled.resolve();
            await retryGate.promise;
          },
        },
      );
    } finally {
      loading = false;
      loadingChanges.push(false);
    }
  })();

  await retryScheduled.promise;
  assert.equal(loading, true);
  assert.deepEqual(loadingChanges, [true]);
  retryGate.resolve();
  const result = await pending;
  assert.deepEqual(result, { ok: true, data: templates });
  assert.equal(loading, false);
  assert.deepEqual(loadingChanges, [true, false]);
});

test('empty state is reached only after a successful empty response', async () => {
  let attempts = 0;
  let loading = false;
  let templates: TemplateFixture[] = [];
  let error: string | null = null;
  const retryGate = deferred<void>();
  const retryScheduled = deferred<void>();

  const pending = (async () => {
    loading = true;
    try {
      const result = await fetchTemplateListWithRetry(
        async () => {
          attempts += 1;
          return attempts === 1 ? jsonResponse({ error: 'Try again' }, 503) : jsonResponse({ data: [] });
        },
        isTemplate,
        { delay: async () => { retryScheduled.resolve(); await retryGate.promise; } },
      );
      if (result.ok) {
        templates = result.data;
        error = null;
      } else if (!result.cancelled) {
        error = result.error;
      }
    } finally {
      loading = false;
    }
  })();

  await retryScheduled.promise;
  assert.equal(loading, true);
  assert.equal(error, null);
  assert.equal(!loading && !error && templates.length === 0, false);
  retryGate.resolve();
  await pending;
  assert.equal(loading, false);
  assert.equal(error, null);
  assert.equal(!loading && !error && templates.length === 0, true);
});

test('retry exhaustion returns an explicit API-02 error instead of an empty list', async () => {
  let attempts = 0;
  const delays: number[] = [];
  const result = await fetchTemplateListWithRetry(
    async () => {
      attempts += 1;
      return jsonResponse({ error: 'Service unavailable', code: 'DATABASE_UNAVAILABLE' }, 503);
    },
    isTemplate,
    { delay: async (milliseconds) => { delays.push(milliseconds); } },
  );

  assert.deepEqual(result, { ok: false, error: 'Service unavailable' });
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [800, 800]);
});

test('an older pending retry cannot overwrite a newer successful result', async () => {
  const oldResponse = deferred<Response>();
  const oldRequestStarted = deferred<void>();
  let oldIsCurrent = true;
  let templates: TemplateFixture[] = [];

  const oldRequest = fetchTemplateListWithRetry(
    async () => { oldRequestStarted.resolve(); return oldResponse.promise; },
    isTemplate,
    { isCurrent: () => oldIsCurrent },
  );
  await oldRequestStarted.promise;

  const newerTemplates: TemplateFixture[] = [{ id: 'new', name: 'New template', publishMode: 'Random Questions' }];
  const newerResult = await fetchTemplateListWithRetry(
    async () => jsonResponse({ data: newerTemplates }),
    isTemplate,
  );
  if (newerResult.ok) templates = newerResult.data;

  oldIsCurrent = false;
  oldResponse.resolve(jsonResponse([{ id: 'old', name: 'Old template', publishMode: 'Selected Questions' }]));
  assert.deepEqual(await oldRequest, { ok: false, error: '', cancelled: true });
  assert.deepEqual(templates, newerTemplates);
});
