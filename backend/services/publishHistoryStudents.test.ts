import '../testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import {
  createPublishHistoryStudentStatusHelpers,
  PublishHistoryStudentStatusError,
  type CreatePublishHistoryStudentStatusInput,
} from './publishHistoryStudents.ts';

function makeHarness(options: { parentExists?: boolean; records?: Array<Record<string, any>>; failCreate?: boolean; duplicateKeyCreate?: boolean; failUpdate?: boolean; failDelete?: boolean } = {}) {
  const records = options.records || [];
  const calls: Array<{ method: string; filter?: any; update?: any; options?: any; session?: unknown }> = [];
  const parentId = new mongoose.Types.ObjectId();
  const parent = options.parentExists === false ? null : { _id: parentId, publishId: 'publish-1' };
  const makeQuery = <T>(method: string, filter: any, result: T) => {
    let session: unknown;
    const query = {
      session(value: unknown) { session = value; return query; },
      async exec() {
        calls.push({ method, filter, session });
        return typeof result === 'function' ? (result as any)() : result;
      },
    };
    return query;
  };
  const statusModel = {
    find(filter: any) {
      return makeQuery('find', filter, () => records.filter((record) => {
        if (record.publishId !== filter.publishId) return false;
        if (filter.studentId) return record.studentId === filter.studentId;
        return filter.$or.some((condition: any) =>
          (condition.studentId && record.studentId === condition.studentId) ||
          (condition.uniqueStudentId && record.uniqueStudentId === condition.uniqueStudentId)
        );
      }));
    },
    async create(documents: Array<Record<string, any>>, createOptions?: any) {
      calls.push({ method: 'create', options: createOptions });
      if (options.failCreate) throw new Error('create failed');
      if (options.duplicateKeyCreate) throw Object.assign(new Error('duplicate key'), { code: 11000 });
      const created = documents.map((document, index) => ({ ...document, _id: `status-${records.length + index + 1}` }));
      records.push(...created);
      return created as any;
    },
    async updateOne(filter: any, update: any, writeOptions?: any) {
      calls.push({ method: 'updateOne', filter, update, options: writeOptions });
      if (options.failUpdate) throw new Error('write failed');
      const record = records.find((row) => row._id === filter._id && row.publishId === filter.publishId && row.studentId === filter.studentId);
      if (!record) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(record, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async deleteOne(filter: any, writeOptions?: any) {
      calls.push({ method: 'deleteOne', filter, options: writeOptions });
      if (options.failDelete) throw new Error('delete failed');
      const index = records.findIndex((row) => row._id === filter._id && row.publishId === filter.publishId && row.studentId === filter.studentId);
      if (index < 0) return { deletedCount: 0 };
      records.splice(index, 1);
      return { deletedCount: 1 };
    },
  };
  const historyModel = {
    findOne(filter: any) {
      return makeQuery('parent', filter, options.parentExists === false ? null : parent);
    },
  };
  const helpers = createPublishHistoryStudentStatusHelpers({
    history: historyModel as any,
    statuses: statusModel as any,
  });
  return { helpers, records, calls, parentId };
}

const baseInput = (parentId: mongoose.Types.ObjectId): CreatePublishHistoryStudentStatusInput => ({
  publishHistoryId: parentId,
  publishId: 'publish-1',
  studentId: 'student-1',
  uniqueStudentId: 'unique-1',
  studentName: 'Test Student',
  schoolAdmissionNumber: 'ADM-1',
  schoolId: 'school-1',
  schoolName: 'School One',
  className: 'Class 5',
  section: 'A',
  status: 'NOT_STARTED',
});

function errorCode(error: unknown, expected: string) {
  assert.ok(error instanceof PublishHistoryStudentStatusError);
  assert.equal(error.code, expected);
}

test('create validates the parent and preserves student detail fields with an optional session', async () => {
  const harness = makeHarness();
  const session = {} as any;
  const created = await harness.helpers.createStudentStatus(baseInput(harness.parentId), session);
  assert.equal(created.publishHistoryId.toString(), harness.parentId.toString());
  assert.equal(created.studentId, 'student-1');
  assert.equal(created.uniqueStudentId, 'unique-1');
  assert.equal(created.schoolAdmissionNumber, 'ADM-1');
  assert.equal(created.schoolName, 'School One');
  assert.equal(harness.calls.find((call) => call.method === 'parent')?.session, session);
  assert.equal(harness.calls.find((call) => call.method === 'find')?.session, session);
  assert.equal(harness.calls.find((call) => call.method === 'create')?.options?.session, session);
});

test('create rejects missing identity and invalid or mismatched publication references', async () => {
  const harness = makeHarness();
  const noIdentity = { ...baseInput(harness.parentId), studentId: '', uniqueStudentId: '' };
  await assert.rejects(harness.helpers.createStudentStatus(noIdentity), (error) => {
    errorCode(error, 'MISSING_STUDENT_IDENTITY');
    return true;
  });
  await assert.rejects(harness.helpers.createStudentStatus({ ...baseInput(harness.parentId), publishHistoryId: 'invalid' }), (error) => {
    errorCode(error, 'INVALID_PUBLICATION_REFERENCE');
    return true;
  });
  const missingParent = makeHarness({ parentExists: false });
  await assert.rejects(missingParent.helpers.createStudentStatus(baseInput(missingParent.parentId)), (error) => {
    errorCode(error, 'INVALID_PUBLICATION_REFERENCE');
    return true;
  });
});

test('find resolves either studentId or uniqueStudentId and fails on missing rows', async () => {
  const records = [{ _id: 'status-1', publishId: 'publish-1', studentId: 'student-1', uniqueStudentId: 'unique-1' }];
  const harness = makeHarness({ records });
  assert.equal((await harness.helpers.findStudentStatus({ publishId: 'publish-1', studentId: 'student-1' }) as any)._id, 'status-1');
  assert.equal((await harness.helpers.findStudentStatus({ publishId: 'publish-1', uniqueStudentId: 'unique-1' }) as any)._id, 'status-1');
  const session = {} as any;
  await harness.helpers.findStudentStatus({ publishId: 'publish-1', studentId: 'student-1' }, session);
  assert.equal(harness.calls.at(-1)?.session, session);
  await assert.rejects(harness.helpers.findStudentStatus({ publishId: 'publish-1', studentId: 'missing' }), (error) => {
    errorCode(error, 'MISSING_STATUS_RECORD');
    return true;
  });
});

test('duplicate detection reports repeated compound keys and find refuses ambiguous identities', async () => {
  const records = [
    { _id: 'status-1', publishId: 'publish-1', studentId: 'student-1', uniqueStudentId: 'unique-1' },
    { _id: 'status-2', publishId: 'publish-1', studentId: 'student-1', uniqueStudentId: 'unique-1' },
  ];
  const harness = makeHarness({ records });
  assert.deepEqual(await harness.helpers.detectDuplicateStudentStatuses('publish-1', 'student-1'), {
    publishId: 'publish-1', studentId: 'student-1', count: 2, isDuplicate: true,
  });
  await assert.rejects(harness.helpers.findStudentStatus({ publishId: 'publish-1', studentId: 'student-1' }), (error) => {
    errorCode(error, 'DUPLICATE_STATUS_RECORD');
    return true;
  });
  await assert.rejects(harness.helpers.createStudentStatus(baseInput(harness.parentId)), (error) => {
    errorCode(error, 'DUPLICATE_STATUS_RECORD');
    return true;
  });
});

test('update changes only allowlisted fields and preserves unrelated data', async () => {
  const records = [{
    _id: 'status-1', publishId: 'publish-1', studentId: 'student-1', uniqueStudentId: 'unique-1',
    status: 'IN_PROGRESS', scoreOutOf100: 20, studentName: 'Before', unrelated: 'keep',
  }];
  const harness = makeHarness({ records });
  const session = {} as any;
  const result = await harness.helpers.updateStudentStatus(
    { publishId: 'publish-1', uniqueStudentId: 'unique-1' },
    { status: 'COMPLETED', scoreOutOf100: 90 },
    session,
  );
  assert.deepEqual(result, { matchedCount: 1, modifiedCount: 1, updated: true });
  assert.equal(records[0].status, 'COMPLETED');
  assert.equal(records[0].scoreOutOf100, 90);
  assert.equal(records[0].studentName, 'Before');
  assert.equal(records[0].unrelated, 'keep');
  const write = harness.calls.find((call) => call.method === 'updateOne');
  assert.deepEqual(write?.update, { $set: { status: 'COMPLETED', scoreOutOf100: 90 } });
  assert.equal(write?.options?.session, session);
  await assert.rejects(harness.helpers.updateStudentStatus(
    { publishId: 'publish-1', studentId: 'student-1' },
    { status: 'IN_PROGRESS', studentId: 'cannot-change' } as any,
  ), (error) => {
    errorCode(error, 'UPDATE_FAILED');
    return true;
  });
});

test('delete requires an exact publication and identity match and propagates its session', async () => {
  const records = [{ _id: 'status-1', publishId: 'publish-1', studentId: 'student-1', uniqueStudentId: 'unique-1' }];
  const harness = makeHarness({ records });
  const session = {} as any;
  assert.deepEqual(await harness.helpers.deleteStudentStatus({ publishId: 'publish-1', studentId: 'student-1' }, session), {
    deletedCount: 1, deleted: true,
  });
  const deletion = harness.calls.find((call) => call.method === 'deleteOne');
  assert.deepEqual(deletion?.filter, { _id: 'status-1', publishId: 'publish-1', studentId: 'student-1' });
  assert.equal(deletion?.options?.session, session);
  await assert.rejects(harness.helpers.deleteStudentStatus({ publishId: 'publish-1', studentId: 'student-1' }), (error) => {
    errorCode(error, 'MISSING_STATUS_RECORD');
    return true;
  });
});

test('failed update and deletion return clear helper errors', async () => {
  const records = [{ _id: 'status-1', publishId: 'publish-1', studentId: 'student-1' }];
  const harness = makeHarness({ records, failUpdate: true, failDelete: true });
  await assert.rejects(harness.helpers.updateStudentStatus(
    { publishId: 'publish-1', studentId: 'student-1' }, { status: 'COMPLETED' },
  ), (error) => {
    errorCode(error, 'UPDATE_FAILED');
    return true;
  });
  await assert.rejects(harness.helpers.deleteStudentStatus({ publishId: 'publish-1', studentId: 'student-1' }), (error) => {
    errorCode(error, 'DELETE_FAILED');
    return true;
  });
});

test('failed create returns a clear helper error', async () => {
  const harness = makeHarness({ failCreate: true });
  await assert.rejects(harness.helpers.createStudentStatus(baseInput(harness.parentId)), (error) => {
    errorCode(error, 'CREATE_FAILED');
    return true;
  });
});

test('duplicate-key errors from the declared compound unique index become explicit duplicate status errors', async () => {
  const harness = makeHarness({ duplicateKeyCreate: true });
  await assert.rejects(harness.helpers.createStudentStatus(baseInput(harness.parentId)), (error) => {
    errorCode(error, 'DUPLICATE_STATUS_RECORD');
    return true;
  });
});
