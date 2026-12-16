import '../testRuntime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ClientSession } from 'mongoose';
import { syncStudentProfileHistory } from './schoolsStudents.ts';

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
