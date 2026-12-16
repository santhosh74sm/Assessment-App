import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import {
  PublishHistoryModel,
  PublishHistoryStudentSchema,
  PublishHistoryStudentsModel,
} from './models.ts';

test('PublishHistoryStudents schema defines the separate status collection without changing embedded history', () => {
  assert.equal(PublishHistoryStudentsModel.collection.collectionName, 'PublishHistoryStudents');
  assert.ok(PublishHistoryStudentSchema.path('publishHistoryId') instanceof mongoose.Schema.Types.ObjectId);
  assert.equal(PublishHistoryStudentSchema.path('publishHistoryId').options.ref, 'PublishHistory');
  assert.equal(PublishHistoryStudentSchema.path('publishHistoryId').options.required, true);
  assert.equal(PublishHistoryStudentSchema.path('publishId').options.required, true);
  assert.equal(PublishHistoryStudentSchema.path('studentId').options.required, true);
  assert.equal(PublishHistoryStudentSchema.path('status').options.default, undefined);
  assert.deepEqual(PublishHistoryStudentSchema.path('status').options.enum, undefined);
  assert.equal(PublishHistoryStudentSchema.options.timestamps, true);
  assert.equal(PublishHistoryStudentSchema.options.strict, false);

  const addedIndexes = PublishHistoryStudentSchema.indexes();
  assert.deepEqual(addedIndexes, [
    [{ publishHistoryId: 1 }, {}],
    [{ publishId: 1, studentId: 1 }, { unique: true }],
  ]);
  assert.ok(PublishHistoryModel.schema.path('studentsStatus') instanceof mongoose.Schema.Types.Array);
});
