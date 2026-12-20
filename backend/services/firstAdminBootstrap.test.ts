import '../testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FirstAdminBootstrapError,
  getConnectedDatabaseName,
  hasSuperAdmin,
  initializeFirstAdminSetupState,
  provisionInitialSuperAdmin,
  validateSuperAdminUsername,
} from './firstAdminBootstrap.ts';

let nextId = 0;

function matchesFilter(doc: any, filter: Record<string, any>): boolean {
  if (!filter || Object.keys(filter).length === 0) return true;
  if (filter.$or) {
    return filter.$or.some((clause: Record<string, any>) => matchesFilter(doc, clause));
  }
  for (const [key, expected] of Object.entries(filter)) {
    const actual = doc[key];
    if (expected && typeof expected === 'object' && !(expected instanceof Date) && !(expected instanceof RegExp)) {
      if ('$exists' in expected) {
        const exists = actual !== undefined;
        if (exists !== expected.$exists) return false;
        continue;
      }
      if ('$regex' in expected) {
        if (typeof actual !== 'string' || !expected.$regex.test(actual)) return false;
        continue;
      }
    }
    if (expected instanceof Date) {
      if (!(actual instanceof Date) || actual.getTime() !== expected.getTime()) return false;
      continue;
    }
    if (String(actual ?? '') !== String(expected ?? '') || actual === undefined && expected !== undefined) {
      if (actual !== expected) return false;
    }
  }
  return true;
}

class FakeSession {
  active = false;
  snapshotVersion = 0;
  transactionState: any;
  transactionUsers: any[] = [];
  transactionSessions: any[] = [];

  startTransaction() {
    this.active = true;
    this.snapshotVersion = fakeDb.version;
    this.transactionState = fakeDb.state ? { ...fakeDb.state } : null;
    this.transactionUsers = fakeDb.users.map((user) => ({ ...user }));
    this.transactionSessions = fakeDb.sessions.map((item) => ({ ...item }));
  }
  inTransaction() { return this.active; }
  async abortTransaction() { this.active = false; }
  async commitTransaction() {
    if (fakeDb.ambiguousCommit && !this.active) {
      const unknown: any = new Error('commit result unknown');
      unknown.hasErrorLabel = (label: string) => label === 'UnknownTransactionCommitResult';
      throw unknown;
    }
    if (fakeDb.transientCommits > 0) {
      fakeDb.transientCommits -= 1;
      const conflict: any = new Error('transient transaction conflict');
      conflict.hasErrorLabel = (label: string) => label === 'TransientTransactionError';
      throw conflict;
    }
    if (this.snapshotVersion !== fakeDb.version) {
      const conflict: any = new Error('write conflict');
      conflict.hasErrorLabel = (label: string) => label === 'TransientTransactionError';
      throw conflict;
    }
    fakeDb.state = this.transactionState;
    fakeDb.users = this.transactionUsers;
    fakeDb.sessions = this.transactionSessions;
    fakeDb.version += 1;
    this.active = false;
    if (fakeDb.ambiguousCommit) {
      const unknown: any = new Error('commit result unknown');
      unknown.hasErrorLabel = (label: string) => label === 'UnknownTransactionCommitResult';
      throw unknown;
    }
  }
  async endSession() { this.active = false; }
}

const fakeDb: {
  state: any;
  users: any[];
  sessions: any[];
  version: number;
  failCreate: Error | null;
  transientCommits: number;
  ambiguousCommit: boolean;
  ambiguousOtherSuperAdmin: boolean;
} = {
  state: null,
  users: [],
  sessions: [],
  version: 0,
  failCreate: null,
  transientCommits: 0,
  ambiguousCommit: false,
  ambiguousOtherSuperAdmin: false,
};

function query<T>(execute: (session?: FakeSession) => T | Promise<T>) {
  let session: FakeSession | undefined;
  const q: any = {
    session(value: FakeSession) { session = value; return q; },
    select() { return q; },
    readConcern() { return q; },
    lean() { return q; },
    exec() { return execute(session); },
  };
  return q;
}

const fakeSetupStateModel: any = {
  findById() {
    return query((session) => (session ? session.transactionState : fakeDb.state));
  },
  updateOne(filter: any, update: any, options: any = {}) {
    return query((querySession) => {
      const session = querySession || options.session;
      if (options.upsert && !fakeDb.state) {
        fakeDb.state = { _id: filter._id, ...update.$setOnInsert };
        fakeDb.version += 1;
        return { upsertedCount: 1 };
      }
      if (options.upsert && fakeDb.state) {
        return { matchedCount: 1, modifiedCount: 0, upsertedCount: 0 };
      }
      const state = session ? session.transactionState : fakeDb.state;
      if (!state || !matchesFilter(state, filter)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      Object.assign(state, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    });
  },
};

const fakeUserModel: any = {
  base: {
    Types: {
      ObjectId: class {
        private readonly id = (++nextId).toString(16).padStart(24, '0');
        toString() { return this.id; }
      },
    },
  },
  findOne(filter: Record<string, any> = {}) {
    return query((session) => {
      if (fakeDb.ambiguousOtherSuperAdmin && filter.role === 'super_admin' && !session) {
        return { _id: 'other-admin', role: 'super_admin' };
      }
      const list = session ? session.transactionUsers : fakeDb.users;
      return list.find((user) => matchesFilter(user, filter)) ?? null;
    });
  },
  async create(docs: any[], options: any) {
    if (fakeDb.failCreate) throw fakeDb.failCreate;
    options.session.transactionUsers.push(docs[0]);
    return [docs[0]];
  },
};

const fakeAuthSessionModel: any = {
  findOne(filter: Record<string, any> = {}) {
    return query((session) => {
      const list = session ? session.transactionSessions : fakeDb.sessions;
      return list.find((item) => matchesFilter(item, filter)) ?? null;
    });
  },
};

function reset(
  state: any = { _id: 'first-admin', status: 'uninitialized' },
  users: any[] = [],
  sessions: any[] = [],
) {
  fakeDb.state = state;
  fakeDb.users = users;
  fakeDb.sessions = sessions;
  fakeDb.version = 0;
  fakeDb.failCreate = null;
  fakeDb.transientCommits = 0;
  fakeDb.ambiguousCommit = false;
  fakeDb.ambiguousOtherSuperAdmin = false;
  nextId = 0;
}

function provision(username: string, overrides: Record<string, any> = {}) {
  return provisionInitialSuperAdmin(
    { username, passwordHash: 'hashed-password' },
    {
      startSession: async () => new FakeSession() as any,
      setupStateModel: fakeSetupStateModel,
      userModel: fakeUserModel,
      authSessionModel: fakeAuthSessionModel,
      ...overrides,
    },
  );
}

test('getConnectedDatabaseName reads actual active connection name and fails closed when disconnected', () => {
  assert.equal(getConnectedDatabaseName({ readyState: 1, name: 'fallback_name', db: { databaseName: 'actual_db_one' } } as any), 'actual_db_one');
  assert.equal(getConnectedDatabaseName({ readyState: 1, name: 'actual_db_two' } as any), 'actual_db_two');
  assert.throws(() => getConnectedDatabaseName({ readyState: 0, name: 'actual_db_two' } as any), FirstAdminBootstrapError);
  assert.throws(() => getConnectedDatabaseName({ readyState: 1, name: '' } as any), FirstAdminBootstrapError);
});

test('validateSuperAdminUsername enforces trimmed non-empty rules without spaces or control chars', () => {
  assert.deepEqual(validateSuperAdminUsername('  primary_admin-1  '), { valid: true, username: 'primary_admin-1' });
  assert.equal(validateSuperAdminUsername('').valid, false);
  assert.equal(validateSuperAdminUsername('   ').valid, false);
  assert.equal(validateSuperAdminUsername('has space').valid, false);
  assert.equal(validateSuperAdminUsername('bad\nname').valid, false);
  assert.equal(validateSuperAdminUsername('a'.repeat(65)).valid, false);
});

test('hasSuperAdmin checks strictly by role and propagates query failures', async () => {
  reset(null, [{ _id: 's1', role: 'student', username: 'STU-1A-1000' }]);
  assert.equal(await hasSuperAdmin(fakeUserModel), false);

  reset(null, [{ _id: 'a1', role: 'super_admin', username: 'owner' }]);
  assert.equal(await hasSuperAdmin(fakeUserModel), true);

  await assert.rejects(
    hasSuperAdmin({
      findOne() {
        return query(() => { throw new Error('query failed'); });
      },
    } as any),
    /query failed/,
  );
});

test('two concurrent startups with different usernames create exactly one Super Admin', async () => {
  reset();
  const results = await Promise.all([provision('admin-one'), provision('admin-two')]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['already-exists', 'created']);
  assert.equal(fakeDb.users.length, 1);
  assert.equal(fakeDb.users[0].role, 'super_admin');
  assert.equal(fakeDb.users[0].mustChangePassword, false);
  assert.equal(fakeDb.state.status, 'completed');
});

test('same-username race creates exactly one Super Admin and no duplicates', async () => {
  reset();
  const results = await Promise.all([provision('same-admin'), provision('same-admin')]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['already-exists', 'created']);
  assert.equal(fakeDb.users.length, 1);
});

test('Case D: missing Super Admin with existing students and stale completed state recovers safely', async () => {
  const student = { _id: 'student-1', role: 'student', username: 'STU-5A-1234', uniqueStudentId: 'STU-5A-1234' };
  const completedAt = new Date('2026-01-01T00:00:00.000Z');
  reset({ _id: 'first-admin', status: 'completed', completedAt, initialAdminId: 'removed-admin-id' }, [student]);

  const results = await Promise.all([provision('new-admin-a'), provision('new-admin-b')]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['already-exists', 'created']);
  assert.equal(fakeDb.users.filter((u) => u.role === 'super_admin').length, 1);
  assert.deepEqual(fakeDb.users.find((u) => u.role === 'student'), student);
});

test('existing Super Admin is preserved without modification', async () => {
  const existing = { _id: 'existing-id', role: 'super_admin', username: 'existing', passwordHash: 'orig-hash', tokenVersion: 3 };
  const originalState = { _id: 'first-admin', status: 'uninitialized' };
  reset(originalState, [existing]);

  const result = await provision('another-admin');
  assert.equal(result.status, 'already-exists');
  assert.deepEqual(fakeDb.users, [existing]);
  assert.deepEqual(fakeDb.state, originalState);
});

test('duplicate username is rejected case-insensitively against username and uniqueStudentId', async () => {
  const student = { _id: 'student-1', role: 'student', username: 'stu-user', uniqueStudentId: 'STU-9B-2222' };
  reset({ _id: 'first-admin', status: 'uninitialized' }, [student]);

  await assert.rejects(
    provision('STU-USER'),
    (error: any) => error instanceof FirstAdminBootstrapError && error.code === 'USERNAME_TAKEN',
  );
  await assert.rejects(
    provision('stu-9b-2222'),
    (error: any) => error instanceof FirstAdminBootstrapError && error.code === 'USERNAME_TAKEN',
  );
  assert.equal(fakeDb.users.length, 1);
  assert.equal(fakeDb.state.status, 'uninitialized');
});

test('transaction failure and duplicate key error roll back cleanly without partial records', async () => {
  reset();
  fakeDb.failCreate = new Error('injected create failure');
  await assert.rejects(provision('admin-user'), /injected create failure/);
  assert.equal(fakeDb.state.status, 'uninitialized');
  assert.equal(fakeDb.users.length, 0);

  const dupErr: any = new Error('duplicate key');
  dupErr.code = 11000;
  fakeDb.failCreate = dupErr;
  await assert.rejects(
    provision('admin-user'),
    (error: any) => error instanceof FirstAdminBootstrapError && error.code === 'USERNAME_TAKEN',
  );
  assert.equal(fakeDb.state.status, 'uninitialized');
  assert.equal(fakeDb.users.length, 0);
});

test('missing state is initialized automatically while invalid state fails closed', async () => {
  reset(null);
  assert.equal((await provision('admin-user')).status, 'created');
  assert.equal(fakeDb.users.length, 1);

  reset({ _id: 'first-admin', status: 'corrupted' });
  await assert.rejects(
    provision('admin-user'),
    (error: any) => error instanceof FirstAdminBootstrapError && error.code === 'BOOTSTRAP_UNAVAILABLE',
  );
  assert.equal(fakeDb.users.length, 0);
});

test('unsupported transaction errors fail closed without creating an account', async () => {
  reset();
  await assert.rejects(
    provision('admin-user', {
      startSession: async () => {
        const err: any = new Error('Transaction numbers are only allowed on a replica set member or mongos');
        err.code = 20;
        throw err;
      },
    }),
    (error: any) => error instanceof FirstAdminBootstrapError && error.code === 'BOOTSTRAP_UNAVAILABLE',
  );
  assert.equal(fakeDb.users.length, 0);
});

test('transient transaction conflict retries within bounded policy', async () => {
  reset();
  fakeDb.transientCommits = 1;
  const result = await provision('admin-user');
  assert.equal(result.status, 'created');
  assert.equal(fakeDb.users.length, 1);
  assert.equal(fakeDb.state.status, 'completed');
});

test('ambiguous commit succeeds only when state confirms this attempt', async () => {
  reset();
  fakeDb.ambiguousCommit = true;
  const result = await provision('admin-user');
  assert.equal(result.status, 'created');
  assert.equal(fakeDb.users.length, 1);
});

test('pre-existing session referencing generated userId aborts cleanly', async () => {
  reset({ _id: 'first-admin', status: 'uninitialized' }, [], [{ _id: 's1', userId: '000000000000000000000001' }]);
  await assert.rejects(
    provision('admin-user'),
    (error: any) => error instanceof FirstAdminBootstrapError && error.code === 'BOOTSTRAP_UNAVAILABLE',
  );
  assert.equal(fakeDb.users.length, 0);
  assert.equal(fakeDb.state.status, 'uninitialized');
});

test('concurrent singleton initialization keeps one document and never resets completed state', async () => {
  reset(null);
  await Promise.all([
    initializeFirstAdminSetupState(fakeSetupStateModel),
    initializeFirstAdminSetupState(fakeSetupStateModel),
  ]);
  assert.deepEqual(fakeDb.state, { _id: 'first-admin', status: 'uninitialized' });
  fakeDb.state.status = 'completed';
  await initializeFirstAdminSetupState(fakeSetupStateModel);
  assert.equal(fakeDb.state.status, 'completed');
});
