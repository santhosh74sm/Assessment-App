import './testRuntime.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import mongoose from 'mongoose';
import { acquireTestRunLock } from '../scripts/testRunLock.mjs';
import {
  assertTestProvisioningTarget,
  TEST_PROVISIONING_DATABASE_NAME,
} from '../scripts/provision-test-database.ts';
import {
  assertTestDatabaseOperationAllowed,
  buildTargetUri,
  DatabaseConfigurationError,
  getTargetDatabaseName,
  isTestRuntime,
  prepareIsolatedMongoConnection,
  REQUIRED_DATABASE_NAME,
  resolveMongoUri,
} from './database.ts';

const TEST_DATABASE_NAME = 'puzzles_assessment_local_test';
const ATLAS_URI = 'mongodb+srv://user:secret@example.mongodb.net/puzzles_assessment_dev?retryWrites=true&w=majority';

test('test provisioning requires the exact isolated target and a verified connection before writes', () => {
  assert.doesNotThrow(() => assertTestProvisioningTarget(TEST_PROVISIONING_DATABASE_NAME));
  assert.doesNotThrow(() => assertTestProvisioningTarget(TEST_PROVISIONING_DATABASE_NAME, {
    isConnected: true,
    dbName: TEST_PROVISIONING_DATABASE_NAME,
  }));
  assert.throws(() => assertTestProvisioningTarget(REQUIRED_DATABASE_NAME), /requires MONGO_TEST_DB_NAME/);
  assert.throws(() => assertTestProvisioningTarget(TEST_PROVISIONING_DATABASE_NAME, {
    isConnected: true,
    dbName: REQUIRED_DATABASE_NAME,
  }), /verified connection/);
  assert.throws(() => assertTestProvisioningTarget(TEST_PROVISIONING_DATABASE_NAME, {
    isConnected: false,
    dbName: TEST_PROVISIONING_DATABASE_NAME,
  }), /verified connection/);
});

function withEnvironment(values: Record<string, string | undefined>, run: () => void) {
  const prior = new Map<string, string | undefined>();
  const changes = { ...values };
  if (!Object.hasOwn(values, 'NODE_TEST_CONTEXT')) changes.NODE_TEST_CONTEXT = undefined;
  for (const [key, value] of Object.entries(changes)) {
    prior.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('normal runtime remains bound to the primary database when no test database is configured', () => {
  withEnvironment({ APP_ENV: undefined, NODE_ENV: undefined, MONGO_TEST_DB_NAME: undefined }, () => {
    assert.equal(isTestRuntime(), false);
    assert.equal(getTargetDatabaseName(), REQUIRED_DATABASE_NAME);
    assert.equal(buildTargetUri(ATLAS_URI), `mongodb+srv://user:secret@example.mongodb.net/${REQUIRED_DATABASE_NAME}?retryWrites=true&w=majority`);
  });
});

test('normal application runtime selects a valid configured MONGO_TEST_DB_NAME', () => {
  withEnvironment({ APP_ENV: undefined, NODE_ENV: undefined, MONGO_TEST_DB_NAME: TEST_DATABASE_NAME }, () => {
    assert.equal(isTestRuntime(), false);
    assert.equal(getTargetDatabaseName(), TEST_DATABASE_NAME);
    assert.equal(buildTargetUri(ATLAS_URI), `mongodb+srv://user:secret@example.mongodb.net/${TEST_DATABASE_NAME}?retryWrites=true&w=majority`);
  });
});

test('normal runtime rejects an empty, invalid, or primary-matching MONGO_TEST_DB_NAME', () => {
  for (const configuredName of ['', '../other', REQUIRED_DATABASE_NAME]) {
    withEnvironment({ APP_ENV: undefined, NODE_ENV: undefined, MONGO_TEST_DB_NAME: configuredName }, () => {
      assert.throws(() => getTargetDatabaseName(), DatabaseConfigurationError);
    });
  }
});

test('test runtime selects only the configured test database on the existing cluster', () => {
  withEnvironment({ APP_ENV: 'test', NODE_ENV: undefined, MONGO_TEST_DB_NAME: TEST_DATABASE_NAME }, () => {
    assert.equal(getTargetDatabaseName(), TEST_DATABASE_NAME);
    const targetUri = buildTargetUri(ATLAS_URI);
    assert.equal(targetUri, `mongodb+srv://user:secret@example.mongodb.net/${TEST_DATABASE_NAME}?retryWrites=true&w=majority`);
    assert.equal(new URL(targetUri).host, new URL(ATLAS_URI).host);
  });
});

test('test runtime rejects missing, empty, invalid, and primary database names', () => {
  const cases = [undefined, '', '../other', 'puzzles_assessment_dev'];
  for (const testDatabaseName of cases) {
    withEnvironment({ APP_ENV: 'test', NODE_ENV: undefined, MONGO_TEST_DB_NAME: testDatabaseName }, () => {
      assert.throws(() => getTargetDatabaseName(), DatabaseConfigurationError);
    });
  }
});

test('test database configuration is rejected during module startup when missing', () => {
  const source = "process.env.APP_ENV='test'; delete process.env.MONGO_TEST_DB_NAME; await import('./backend/database.ts');";
  const result = spawnSync(process.execPath, [
    '--import', './scripts/tsx-os-preload.mjs',
    '--import', 'tsx',
    '--input-type=module', '-e', source,
  ], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, APP_ENV: 'test' } });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /MONGO_TEST_DB_NAME is required in test runtime/);
});

test('test mode rejects a URI naming an unrelated database and accepts the primary URI path for override', () => {
  withEnvironment({ APP_ENV: 'test', NODE_ENV: undefined, MONGO_TEST_DB_NAME: TEST_DATABASE_NAME }, () => {
    assert.throws(
      () => buildTargetUri('mongodb+srv://user:secret@example.mongodb.net/other'),
      DatabaseConfigurationError,
    );
    assert.equal(
      buildTargetUri(ATLAS_URI),
      `mongodb+srv://user:secret@example.mongodb.net/${TEST_DATABASE_NAME}?retryWrites=true&w=majority`,
    );
  });
});

test('test runtime rejects local MongoDB hosts before any connection is attempted', () => {
  withEnvironment({
    APP_ENV: 'test',
    NODE_ENV: undefined,
    MONGO_TEST_DB_NAME: TEST_DATABASE_NAME,
    MONGO_URI: 'mongodb://127.0.0.1:27017/puzzles_assessment_dev',
  }, () => {
    assert.throws(() => resolveMongoUri(), DatabaseConfigurationError);
  });
});

test('Node test-runner context cannot fall back to the primary database when the launcher is bypassed', () => {
  withEnvironment({ APP_ENV: undefined, NODE_ENV: undefined, NODE_TEST_CONTEXT: 'child-v8', MONGO_TEST_DB_NAME: TEST_DATABASE_NAME }, () => {
    assert.equal(isTestRuntime(), true);
    assert.equal(getTargetDatabaseName(), TEST_DATABASE_NAME);
  });
});

test('direct Mongoose connections are rewritten to the configured test target', () => {
  withEnvironment({
    APP_ENV: 'test',
    NODE_ENV: undefined,
    MONGO_TEST_DB_NAME: TEST_DATABASE_NAME,
    MONGO_URI: ATLAS_URI,
  }, () => {
    const prepared = prepareIsolatedMongoConnection(
      'mongodb://localhost:27017/puzzles_assessment_dev',
      {},
    );
    assert.equal(prepared.uri, `mongodb+srv://user:secret@example.mongodb.net/${TEST_DATABASE_NAME}?retryWrites=true&w=majority`);
    assert.equal(prepared.options.dbName, TEST_DATABASE_NAME);
    const client = new mongoose.mongo.MongoClient('mongodb://example.invalid:27017');
    assert.equal(client.db().databaseName, TEST_DATABASE_NAME);
    assert.throws(() => client.db(REQUIRED_DATABASE_NAME), DatabaseConfigurationError);
    assert.throws(
      () => mongoose.createConnection('mongodb://localhost:27017/puzzles_assessment_dev', { dbName: REQUIRED_DATABASE_NAME }),
      DatabaseConfigurationError,
    );
  });
});

test('direct native clients cannot connect to a different cluster in test runtime', () => {
  withEnvironment({
    APP_ENV: 'test',
    NODE_ENV: undefined,
    MONGO_TEST_DB_NAME: TEST_DATABASE_NAME,
    MONGO_URI: ATLAS_URI,
  }, () => {
    const client = new mongoose.mongo.MongoClient('mongodb://example.invalid:27017');
    assert.throws(() => client.connect(), DatabaseConfigurationError);
  });
});

test('driver-level primary writes, deletes, collection creation, and index creation are blocked offline', () => {
  withEnvironment({ APP_ENV: 'test', NODE_ENV: undefined, MONGO_TEST_DB_NAME: TEST_DATABASE_NAME }, () => {
    const primaryDb = Object.create(mongoose.mongo.Db.prototype);
    Object.defineProperty(primaryDb, 'databaseName', { value: REQUIRED_DATABASE_NAME });
    const collection = Object.create(mongoose.mongo.Collection.prototype);
    Object.defineProperty(collection, 'dbName', { value: REQUIRED_DATABASE_NAME });
    const blockedOperations = [
      () => collection.insertOne({ value: 1 }),
      () => collection.insertMany([{ value: 1 }]),
      () => collection.updateOne({}, { $set: { value: 1 } }),
      () => collection.updateMany({}, { $set: { value: 1 } }),
      () => collection.deleteOne({}),
      () => collection.deleteMany({}),
      () => collection.bulkWrite([]),
      () => primaryDb.createCollection('review-only'),
      () => collection.createIndex({ value: 1 }),
      () => collection.createIndexes([{ key: { value: 1 }, name: 'value_1' }]),
      () => collection.findOneAndUpdate({}, { $set: { value: 1 } }),
      () => primaryDb.dropCollection('review-only'),
      () => primaryDb.dropDatabase(),
      () => primaryDb.command({ insert: 'review-only', documents: [] }),
    ];
    for (const operation of blockedOperations) assert.throws(operation, DatabaseConfigurationError);
    assert.throws(
      () => assertTestDatabaseOperationAllowed(REQUIRED_DATABASE_NAME, 'test mutation'),
      DatabaseConfigurationError,
    );
  });
});

test('test-run locks serialize simultaneous direct and wrapped test launches', async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'puzzles-assessment-lock-test-'));
  const lockPath = path.join(tempDirectory, 'test.lock');
  const firstLock = await acquireTestRunLock({ lockPath });
  let secondAcquired = false;
  let secondLock: Awaited<ReturnType<typeof acquireTestRunLock>> | undefined;
  const secondPending = acquireTestRunLock({ lockPath }).then((lock) => {
    secondAcquired = true;
    secondLock = lock;
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(secondAcquired, false);
    await firstLock.release();
    await secondPending;
    assert.equal(secondAcquired, true);
  } finally {
    await firstLock.release();
    await secondLock?.release();
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
