import '../testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { bootstrapFirstSuperAdmin, FirstAdminBootstrapError, initializeFirstAdminSetupState, provisionFirstSuperAdmin } from './firstAdminBootstrap.ts';

let nextId = 0;
class FakeSession {
  active = false;
  snapshotVersion = 0;
  transactionState: any;
  transactionUsers: any[] = [];

  startTransaction() {
    this.active = true;
    this.snapshotVersion = fakeDb.version;
    this.transactionState = fakeDb.state ? { ...fakeDb.state } : null;
    this.transactionUsers = fakeDb.users.map((user) => ({ ...user }));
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

const fakeDb: { state: any; users: any[]; version: number; failCreate: boolean; transientCommits: number; ambiguousCommit: boolean } = {
  state: null,
  users: [],
  version: 0,
  failCreate: false,
  transientCommits: 0,
  ambiguousCommit: false,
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
    return query((session) => session ? session.transactionState : fakeDb.state);
  },
  updateOne(filter: any, update: any, options: any = {}) {
    return query((querySession) => {
      const session = querySession || options.session;
      if (options.upsert && !fakeDb.state) {
        fakeDb.state = { _id: filter._id, ...update.$setOnInsert };
        fakeDb.version += 1;
        return { upsertedCount: 1 };
      }
      const state = session ? session.transactionState : fakeDb.state;
      if (!state || state._id !== filter._id || (filter.status && state.status !== filter.status)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      Object.assign(state, update.$set);
      return { matchedCount: 1, modifiedCount: 1 };
    });
  },
};

const fakeUserModel: any = {
  base: { Types: { ObjectId: class {
    private readonly id = (++nextId).toString(16).padStart(24, '0');
    toString() { return this.id; }
  } } },
  findOne() {
    return query((session) => (session ? session.transactionUsers : fakeDb.users)[0] ?? null);
  },
  async create(docs: any[], options: any) {
    if (fakeDb.failCreate) throw new Error('injected create failure');
    options.session.transactionUsers.push(docs[0]);
    return [docs[0]];
  },
};

function reset(state: any = { _id: 'first-admin', status: 'uninitialized' }, users: any[] = []) {
  fakeDb.state = state;
  fakeDb.users = users;
  fakeDb.version = 0;
  fakeDb.failCreate = false;
  fakeDb.transientCommits = 0;
  fakeDb.ambiguousCommit = false;
  nextId = 0;
}

function bootstrap(username: string) {
  return bootstrapFirstSuperAdmin(
    { username, passwordHash: 'test-hash' },
    {
      startSession: async () => new FakeSession() as any,
      setupStateModel: fakeSetupStateModel,
      userModel: fakeUserModel,
    } as any,
  );
}

function provision(username: string) {
  return provisionFirstSuperAdmin(
    { username, passwordHash: 'test-hash', mustChangePassword: true },
    {
      startSession: async () => new FakeSession() as any,
      setupStateModel: fakeSetupStateModel,
      userModel: fakeUserModel,
    } as any,
  );
}

test('only one of two simultaneous different usernames can bootstrap', async () => {
  reset();
  const results = await Promise.allSettled([bootstrap('admin-one'), bootstrap('admin-two')]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1, results.map((result: any) => result.reason?.stack || result.value).join('\n'));
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
  assert.equal(fakeDb.users.length, 1);
  assert.equal(fakeDb.state.status, 'completed');
});

test('same-username race still produces one winner and no duplicate user', async () => {
  reset();
  const results = await Promise.allSettled([bootstrap('same-admin'), bootstrap('same-admin')]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1, results.map((result: any) => result.reason?.stack || result.value).join('\n'));
  assert.equal(fakeDb.users.length, 1);
});

test('missing state fails closed without creating a user', async () => {
  reset(null);
  await assert.rejects(bootstrap('admin'), (error: any) =>
    error instanceof FirstAdminBootstrapError && error.code === 'SETUP_STATE_MISSING');
  assert.equal(fakeDb.state, null);
  assert.equal(fakeDb.users.length, 0);
});

test('existing users complete setup without changing accounts', async () => {
  const existing = { _id: '000000000000000000000099', role: 'super_admin', username: 'existing' };
  reset({ _id: 'first-admin', status: 'uninitialized' }, [existing]);
  const result = await bootstrap('new-admin');
  assert.equal(result.status, 'already-completed');
  assert.deepEqual(fakeDb.users, [existing]);
  assert.equal(fakeDb.state.status, 'completed');
});

test('transaction failure rolls back both claim and user creation', async () => {
  reset();
  fakeDb.failCreate = true;
  await assert.rejects(bootstrap('admin'));
  assert.equal(fakeDb.state.status, 'uninitialized');
  assert.equal(fakeDb.users.length, 0);
});

test('sequential provisioning rerun after completion is a successful no-op', async () => {
  reset();
  assert.equal((await provision('san')).status, 'created');
  const existingAccounts = [...fakeDb.users];
  const rerun = await provision('san');
  assert.equal(rerun.status, 'already-completed');
  assert.deepEqual(fakeDb.users, existingAccounts);
});

test('two concurrent provisioning processes converge to one account and both succeed', async () => {
  reset();
  const results = await Promise.all([provision('san'), provision('san')]);
  assert.deepEqual(results.map((result) => result.status).sort(), ['already-completed', 'created']);
  assert.equal(fakeDb.users.length, 1);
  assert.equal(fakeDb.users[0].role, 'super_admin');
});

test('existing users with completed state are preserved as a successful no-op', async () => {
  const existing = { _id: '000000000000000000000099', role: 'super_admin', username: 'existing' };
  reset({
    _id: 'first-admin',
    status: 'completed',
    completedAt: new Date(),
    initialAdminId: existing._id,
  }, [existing]);
  assert.equal((await provision('san')).status, 'already-completed');
  assert.deepEqual(fakeDb.users, [existing]);
});

test('explicit provisioning initializes missing state, while invalid state remains fail-closed', async () => {
  reset(null);
  assert.equal((await provision('san')).status, 'created');
  assert.equal(fakeDb.users.length, 1);

  reset({ _id: 'first-admin', status: 'invalid' });
  await assert.rejects(provision('san'), (error: any) =>
    error instanceof FirstAdminBootstrapError && error.code === 'BOOTSTRAP_UNAVAILABLE');
  assert.equal(fakeDb.users.length, 0);
});

test('genuine transaction failure is not converted into successful provisioning no-op', async () => {
  reset();
  fakeDb.failCreate = true;
  await assert.rejects(provision('san'), (error: any) => !(error instanceof FirstAdminBootstrapError));
  assert.equal(fakeDb.state.status, 'uninitialized');
  assert.equal(fakeDb.users.length, 0);
});

test('transient transaction conflict is retried within the bounded policy', async () => {
  reset();
  fakeDb.transientCommits = 1;
  const result = await bootstrap('admin');
  assert.equal(result.status, 'created');
  assert.equal(fakeDb.users.length, 1);
  assert.equal(fakeDb.state.status, 'completed');
});

test('ambiguous commit succeeds only when state confirms this attempt', async () => {
  reset();
  fakeDb.ambiguousCommit = true;
  const result = await bootstrap('admin');
  assert.equal(result.status, 'created');
  assert.equal(fakeDb.users.length, 1);
});

test('concurrent provisioning initialization keeps one singleton and never resets completed state', async () => {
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
