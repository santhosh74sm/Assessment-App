import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { loadSchoolList } from './SchoolsSection.tsx';

function list(url: string) {
  const request = { current: null as AbortController | null };
  const statuses: string[] = [];
  const accepted: unknown[] = [];
  return {
    request,
    statuses,
    accepted,
    load: (nextUrl = url) => loadSchoolList(
      request, nextUrl, {}, (body) => accepted.push(body), (status) => statuses.push(status),
    ),
  };
}

const studentsUrl = '/api/students?schoolId=a&page=2&pageSize=50&search=Sam&className=7&section=B';
const adminsUrl = '/api/schools/a/admins';
const students = { students: [{ id: 'student-a' }], pagination: { total: 51 } };
const admins = [{ id: 'admin-a' }];

test('successful responses preserve the request query and return both lists', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.ok(url === studentsUrl || url === adminsUrl);
    return Response.json(url === studentsUrl ? students : admins);
  });
  const roster = list(studentsUrl);
  const staff = list(adminsUrl);
  await Promise.all([roster.load(), staff.load()]);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(roster.statuses, ['loading', 'success']);
  assert.deepEqual(staff.statuses, ['loading', 'success']);
  assert.deepEqual(roster.accepted, [students]);
  assert.deepEqual(staff.accepted, [admins]);
});

test('a successful empty roster is accepted', async (t) => {
  const empty = { students: [], pagination: { total: 0 } };
  t.mock.method(globalThis, 'fetch', async () => Response.json(empty));
  const roster = list(studentsUrl);
  await roster.load();
  assert.deepEqual(roster.statuses, ['loading', 'success']);
  assert.deepEqual(roster.accepted, [empty]);
});

async function checkFailureAndRetry(t: TestContext, failingUrl: string, fail: () => Response) {
  let attempts = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === failingUrl && attempts++ === 0) return fail();
    return Response.json(url === studentsUrl ? students : admins);
  });
  const roster = list(studentsUrl);
  const staff = list(adminsUrl);
  const [failed, succeeded] = failingUrl === studentsUrl ? [roster, staff] : [staff, roster];
  await Promise.all([roster.load(), staff.load()]);
  assert.deepEqual(failed.statuses, ['loading', 'error']);
  assert.deepEqual(failed.accepted, []);
  assert.deepEqual(succeeded.statuses, ['loading', 'success']);
  assert.equal(succeeded.accepted.length, 1);
  await failed.load();
  assert.deepEqual(failed.statuses, ['loading', 'error', 'loading', 'success']);
  assert.deepEqual(failed.accepted, [failingUrl === studentsUrl ? students : admins]);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(fetch.mock.calls[2].arguments[0], failingUrl);
}

test('roster HTTP 500 cannot become an empty success or block admins, and roster retry works', (t) =>
  checkFailureAndRetry(t, studentsUrl, () => Response.json({ students: [] }, { status: 500 })));

test('admin network failure cannot block the roster, and admin retry works', (t) =>
  checkFailureAndRetry(t, adminsUrl, () => { throw new TypeError('Network error'); }));

test('switching schools discards late student and admin responses', async (t) => {
  const pending: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, 'fetch', async () => new Promise<Response>((resolve) => pending.push(resolve)));
  const roster = list(studentsUrl);
  const staff = list(adminsUrl);
  const previous = [roster.load(), staff.load()];
  const oldSignals = [roster.request.current?.signal, staff.request.current?.signal];
  const next = [roster.load('/api/students?schoolId=b'), staff.load('/api/schools/b/admins')];
  assert.ok(oldSignals.every((signal) => signal?.aborted));
  const nextStudents = [{ id: 'student-b' }];
  const nextAdmins = [{ id: 'admin-b' }];
  pending[2](Response.json(nextStudents));
  pending[3](Response.json(nextAdmins));
  await Promise.all(next);
  pending[0](Response.json(students));
  pending[1](Response.json(admins, { status: 500 }));
  await Promise.all(previous);
  assert.deepEqual(roster.accepted, [nextStudents]);
  assert.deepEqual(staff.accepted, [nextAdmins]);
  assert.deepEqual(roster.statuses, ['loading', 'loading', 'success']);
  assert.deepEqual(staff.statuses, ['loading', 'loading', 'success']);
});
