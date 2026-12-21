import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ClientSession } from 'mongoose';
import crypto from 'node:crypto';
import { SchoolModel, UserModel, UserSchema } from '../../database/models.ts';
import { createSchoolsStudentsRouter, syncStudentProfileHistory } from './schoolsStudents.ts';

test('student ID uniqueness spans schools and preserves existing user indexes', () => {
  const indexes = UserSchema.indexes();
  const entry = indexes.find(([, options]) => options.name === 'student_uniqueStudentId_ci');
  assert.ok(entry);
  assert.deepEqual(Object.entries(entry[0]), [['role', 1], ['uniqueStudentId', 1]]);
  assert.equal(entry[1].unique, true);
  assert.deepEqual(entry[1].collation, { locale: 'en', strength: 2 });
  assert.deepEqual(entry[1].partialFilterExpression, { role: 'student', uniqueStudentId: { $type: 'string' } });
  assert.ok(indexes.some(([k, o]) => k.uniqueStudentId && !k.role && !o.unique));
  assert.ok(indexes.some(([k, o]) => k.username && o.unique));
  assert.ok(indexes.some(([k, o]) => k.schoolId && k.schoolAdmissionNumber && o.unique));
});

test('registration retries only generated identity collisions within one candidate budget', async t => {
  const pass = () => {};
  const router = createSchoolsStudentsRouter({
    parseJson1MiB: pass, rejectStudentRole: () => pass,
    parseStudentListPagination: () => ({ page: 1, pageSize: 10, offset: 0 }),
    escapeRegExp: s => s, formatDoc: (d: any) => d, formatDocs: () => [],
    generateSecureTemporaryPassword: () => 'temporary-test-value',
  });
  const handler = (router as any).stack.find((l: any) => l.route?.path === '/students' && l.route.methods.post).route.stack.at(-1).handle;
  const body = { schoolId: 'school', className: 'Class 5', section: 'a', studentName: 'Test', schoolAdmissionNumber: '1' };
  let suffix = 1000;
  let attempts = 0;
  const inserts: any[] = [];
  const occupied = new Set(['STU-5A-1000', 'stu-5a-1001']);
  const duplicate = (keyPattern: object) => ({ code: 11000, keyPattern });
  const collisions = [duplicate({ username: 1 }), duplicate({ role: 1, uniqueStudentId: 1 })];
  const failures: unknown[] = [...collisions];
  t.mock.method(crypto, 'randomInt', () => suffix++);
  t.mock.method(SchoolModel, 'findById', async () => ({ _id: 'school', name: 'School' }));
  t.mock.method(UserModel, 'findOne', (filter: any, _: any, options: any) => {
    if (filter.schoolAdmissionNumber) return null;
    attempts++;
    const id = filter.$or[0].username;
    assert.deepEqual(filter, { $or: [{ username: id }, { uniqueStudentId: id }] });
    assert.deepEqual(options.collation, { locale: 'en', strength: 2 });
    return { lean: async () => occupied.has(id) || occupied.has(id.toLowerCase()) };
  });
  t.mock.method(UserModel, 'create', async (doc: any) => {
    inserts.push(doc);
    if (failures.length) throw failures.shift();
    return doc;
  });
  const register = async () => {
    attempts = inserts.length = 0;
    const res = { status(n: number) { return { json: (data: any) => ({ status: n, data }) }; } };
    return handler({ body, user: { role: 'super_admin' } }, res, (error: any) => error);
  };
  const success = await register();
  assert.equal(success.status, 201);
  assert.equal(success.data.credentials.username, 'STU-5A-1004');
  assert.equal(attempts, 5);
  assert.equal(inserts.length, 3);
  assert.ok(inserts.every(d => d.username === d.uniqueStudentId && d.passwordHash === inserts[0].passwordHash));
  for (const [failure, status] of [
    [duplicate({ schoolId: 1, schoolAdmissionNumber: 1 }), 400],
    [duplicate({ other: 1 }), 409],
    [{ name: 'MongoNetworkError' }, 503],
  ] as const) {
    failures.push(failure);
    assert.equal((await register()).status, status);
    assert.equal(attempts, 1);
    assert.equal(inserts.length, 1);
  }
  occupied.add('STU-5A-' + suffix);
  failures.push(...Array(15).fill(collisions[1]));
  assert.equal((await register()).code, 'STUDENT_ID_GENERATION_FAILED');
  assert.equal(attempts, 15);
  assert.equal(inserts.length, 14);
});

function createProfileHarness(statuses: any[]) {
  const state = {
    profile: { studentName: 'Old', schoolAdmissionNumber: 'A1', className: 'Class 1', section: 'A' },
    assignments: [{ studentName: 'Old', className: 'Class 1', section: 'A', scoreOutOf100: 72, status: 'COMPLETED' }],
    statuses: structuredClone(statuses),
  };
  const session: any = {
    async withTransaction(callback: () => Promise<void>) {
      const draft = structuredClone(state);
      session.draft = draft;
      await callback();
      Object.assign(state, draft);
    },
    async endSession() {},
  };
  const assignmentModel = {
    find() {
      const q: any = {
        session(value: ClientSession) { assert.equal(value, session); return q; },
        async lean() { return [{ publishedTestId: 'pub-1', studentId: 'student-1' }]; },
      };
      return q;
    },
    async updateMany(_filter: any, update: any, options: any) {
      assert.equal(options.session, session);
      session.draft.assignments.forEach((row: any) => Object.assign(row, update.$set));
    },
  };
  const statusModel = {
    find(filter: any) {
      const query: any = {
        session(value: ClientSession) { assert.equal(value, session); return query; },
        async lean() {
          return session.draft.statuses.filter((row: any) =>
            filter.$or.some((condition: any) =>
              condition.studentId?.$in?.includes(row.studentId) || condition.uniqueStudentId?.$in?.includes(row.uniqueStudentId)
            )
          );
        },
      };
      return query;
    },
    async updateMany(_filter: any, update: any, options: any) {
      assert.equal(options.session, session);
      session.draft.statuses.forEach((row: any) => Object.assign(row, update.$set));
      return { matchedCount: session.draft.statuses.length };
    },
  };
  const student: any = {
    ...state.profile,
    schoolId: 'school-1',
    async save({ session: activeSession }: any) {
      assert.equal(activeSession, session);
      Object.assign(session.draft.profile, {
        studentName: this.studentName,
        schoolAdmissionNumber: this.schoolAdmissionNumber,
        className: this.className,
        section: this.section,
      });
    },
  };
  return { state, session, student, assignmentModel, statusModel };
}

const changedStudent = {
  studentName: 'New Name', schoolAdmissionNumber: 'A2', className: 'Class 2', section: 'B', schoolId: 'school-1',
};

test('student profile sync updates child details in the same transaction and preserves result fields', async () => {
  const harness = createProfileHarness([{
    publishId: 'pub-1', studentId: 'student-1', uniqueStudentId: 'unique-1', status: 'COMPLETED',
    className: 'Class 1', section: 'A', scoreOutOf100: 90, completionDate: '2026-01-01', exitType: null,
  }]);
  Object.assign(harness.student, changedStudent);
  await syncStudentProfileHistory(harness.student, ['student-1', 'unique-1'], {
    startSession: async () => harness.session,
    assignmentModel: harness.assignmentModel as any,
    statusModel: harness.statusModel as any,
  });
  const status = harness.state.statuses[0];
  assert.equal(status.studentName, 'New Name');
  assert.equal(status.schoolAdmissionNumber, 'A2');
  assert.equal(harness.state.profile.className, 'Class 2');
  assert.equal(harness.state.profile.section, 'B');
  for (const row of [status, harness.state.assignments[0]]) {
    assert.equal(row.className, 'Class 1');
    assert.equal(row.section, 'A');
  }
  assert.equal(status.status, 'COMPLETED');
  assert.equal(status.scoreOutOf100, 90);
  assert.equal(status.completionDate, '2026-01-01');
  assert.equal(harness.state.assignments[0].scoreOutOf100, 72);
});

test('duplicate student status records abort profile and assignment synchronization', async () => {
  const duplicate = { publishId: 'pub-1', studentId: 'student-1', uniqueStudentId: 'unique-1', status: 'IN_PROGRESS' };
  const harness = createProfileHarness([duplicate, { ...duplicate, _id: 'duplicate' }]);
  Object.assign(harness.student, changedStudent);
  await assert.rejects(syncStudentProfileHistory(harness.student, ['student-1', 'unique-1'], {
    startSession: async () => harness.session,
    assignmentModel: harness.assignmentModel as any,
    statusModel: harness.statusModel as any,
  }), /Duplicate PublishHistoryStudents/);
  assert.equal(harness.state.profile.studentName, 'Old');
  assert.equal(harness.state.assignments[0].studentName, 'Old');
});

test('missing student status aborts profile synchronization instead of silently skipping it', async () => {
  const harness = createProfileHarness([]);
  Object.assign(harness.student, changedStudent);
  await assert.rejects(syncStudentProfileHistory(harness.student, ['student-1', 'unique-1'], {
    startSession: async () => harness.session,
    assignmentModel: harness.assignmentModel as any,
    statusModel: harness.statusModel as any,
  }), /record is missing/);
  assert.equal(harness.state.profile.studentName, 'Old');
  assert.equal(harness.state.assignments[0].studentName, 'Old');
});

test('student deletion removes only NOT_STARTED child rows before assignments and keeps attempts for audit', () => {
  const source = readFileSync(new URL('./schoolsStudents.ts', import.meta.url), 'utf8');
  const deleteStart = source.indexOf("router.delete('/students/:id'");
  const handler = source.slice(deleteStart);
  assert.match(handler, /session\.withTransaction/);
  assert.match(handler, /status: 'NOT_STARTED'/);
  assert.match(handler, /deleteStudentStatus\(/);
  assert.match(handler, /StudentTestAssignmentModel\.deleteMany/);
  assert.match(handler, /totalRecipients: \{ \$gte: count \}/);
  assert.match(handler, /StudentTestAssignmentModel\.updateMany\(/);
  assert.doesNotMatch(handler, /StudentTestAssignmentModel\.deleteMany\([\s\S]{0,100}status:\s*\{\s*\$ne/);
  assert.doesNotMatch(handler, /\$pull:\s*\{\s*studentsStatus/);
});
