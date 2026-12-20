import '../testRuntime.ts';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import {
  isLocalDevelopmentEnvironment,
  isProductionEnvironment,
  readHiddenLine,
  readVisibleLine,
  runLocalSuperAdminStartup,
  TerminalCancelledError,
  TerminalClosedError,
} from './localSuperAdminInit.ts';

function createFakeTTY(initialRaw = false) {
  const input = new PassThrough() as PassThrough & {
    isTTY: boolean;
    isRaw: boolean;
    setRawMode: (mode: boolean) => any;
    rawModeCalls: boolean[];
  };
  input.isTTY = true;
  input.isRaw = initialRaw;
  input.rawModeCalls = [];
  input.setRawMode = (mode: boolean) => {
    input.rawModeCalls.push(mode);
    input.isRaw = mode;
    return input;
  };

  let written = '';
  const output = new PassThrough() as PassThrough & { isTTY: boolean };
  output.isTTY = true;
  output.on('data', (chunk) => { written += chunk.toString('utf8'); });

  return { input, output, getOutput: () => written };
}

function createInMemoryBootstrap(initialDbName: string, initialUsers: any[] = []) {
  const state = {
    dbName: initialDbName,
    readyState: 1,
    users: initialUsers.map((u) => ({ ...u })),
    setupState: { _id: 'first-admin', status: 'uninitialized' } as any,
    failFind: false,
    failCreate: false,
  };
  let seq = 0;

  const matches = (doc: any, filter: Record<string, any>): boolean => {
    if (!filter || Object.keys(filter).length === 0) return true;
    if (filter.$or) return filter.$or.some((clause: any) => matches(doc, clause));
    return Object.entries(filter).every(([key, value]) => {
      const actual = doc[key];
      if (value && typeof value === 'object' && !(value instanceof Date)) {
        if ('$exists' in value) return (actual !== undefined) === value.$exists;
        if ('$regex' in value) return typeof actual === 'string' && value.$regex.test(actual);
      }
      if (value instanceof Date) return actual instanceof Date && actual.getTime() === value.getTime();
      return actual === value;
    });
  };

  const makeQuery = (fn: (session?: any) => any) => {
    let session: any;
    const q: any = {
      session(s: any) { session = s; return q; },
      select() { return q; },
      readConcern() { return q; },
      lean() { return q; },
      exec() { return fn(session); },
    };
    return q;
  };

  const userModel: any = {
    base: {
      Types: {
        ObjectId: class {
          private readonly id = (++seq).toString(16).padStart(24, '0');
          toString() { return this.id; }
        },
      },
    },
    findOne(filter: Record<string, any>) {
      return makeQuery((session) => {
        if (state.failFind) throw new Error('simulated query failure');
        const list = session ? session.users : state.users;
        return list.find((u: any) => matches(u, filter)) ?? null;
      });
    },
    async create(docs: any[], options: any) {
      if (state.failCreate) throw new Error('simulated transaction failure');
      options.session.users.push(docs[0]);
      return [docs[0]];
    },
  };

  const setupStateModel: any = {
    findById() {
      return makeQuery((session) => (session ? session.setupState : state.setupState));
    },
    updateOne(filter: any, update: any, options: any = {}) {
      return makeQuery((querySession) => {
        const session = querySession || options.session;
        if (options.upsert) {
          if (!state.setupState) state.setupState = { _id: filter._id, ...update.$setOnInsert };
          return { matchedCount: 1, modifiedCount: 0 };
        }
        const target = session ? session.setupState : state.setupState;
        if (!target || !matches(target, filter)) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(target, update.$set);
        return { matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  const authSessionModel: any = {
    findOne() { return makeQuery(() => null); },
  };

  const startSession = async () => {
    const session: any = {
      active: false,
      setupState: null,
      users: [],
      startTransaction() {
        this.active = true;
        this.setupState = state.setupState ? { ...state.setupState } : null;
        this.users = state.users.map((u) => ({ ...u }));
      },
      inTransaction() { return this.active; },
      async abortTransaction() { this.active = false; },
      async commitTransaction() {
        state.setupState = this.setupState;
        state.users = this.users;
        this.active = false;
      },
      async endSession() { this.active = false; },
    };
    return session;
  };

  const connection: any = {
    get readyState() { return state.readyState; },
    get name() { return state.dbName; },
    get db() { return { databaseName: state.dbName }; },
  };

  return {
    state,
    connection,
    userModel,
    bootstrapOverrides: { setupStateModel, userModel, authSessionModel, startSession },
  };
}

function createScriptedIO(lines: string[], secrets: string[], isTTY = true) {
  let lineIdx = 0;
  let secretIdx = 0;
  let outputText = '';
  const prompts: string[] = [];

  const io = {
    input: { isTTY, destroyed: false, readableEnded: false } as any,
    output: {
      isTTY,
      write(chunk: string) { outputText += chunk; return true; },
    } as any,
    async readLine(prompt: string) {
      prompts.push(prompt);
      outputText += prompt;
      if (lineIdx >= lines.length) throw new TerminalClosedError();
      return lines[lineIdx++];
    },
    async readSecret(prompt: string) {
      prompts.push(prompt);
      outputText += prompt + '\n';
      if (secretIdx >= secrets.length) throw new TerminalClosedError();
      return secrets[secretIdx++];
    },
  };

  return { io, prompts, getOutput: () => outputText };
}

test('environment detection fails closed for production, staging, test, and unknown environments', () => {
  assert.equal(isProductionEnvironment({ NODE_ENV: 'production' }), true);
  assert.equal(isProductionEnvironment({ APP_ENV: 'production', NODE_ENV: 'development' }), true);
  assert.equal(isLocalDevelopmentEnvironment({ NODE_ENV: 'production' }), false);
  assert.equal(isLocalDevelopmentEnvironment({ APP_ENV: 'production', NODE_ENV: 'development' }), false);
  assert.equal(isLocalDevelopmentEnvironment({ NODE_ENV: 'staging' }), false);
  assert.equal(isLocalDevelopmentEnvironment({ APP_ENV: 'staging', NODE_ENV: 'development' }), false);
  assert.equal(isLocalDevelopmentEnvironment({ NODE_ENV: 'test' }), false);
  assert.equal(isLocalDevelopmentEnvironment({}), false);
  assert.equal(isLocalDevelopmentEnvironment({ NODE_ENV: 'development' }), true);
  assert.equal(isLocalDevelopmentEnvironment({ npm_lifecycle_event: 'dev' }), true);
});

test('Case A: existing Super Admin allows normal startup without prompting or modifying account', async () => {
  const existing = { _id: 'a1', role: 'super_admin', username: 'owner', passwordHash: 'orig', mustChangePassword: false };
  const db = createInMemoryBootstrap('fresh_school_db', [existing]);
  const scripted = createScriptedIO([], []);

  const result = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'development' },
    io: scripted.io,
    bootstrapOverrides: db.bootstrapOverrides,
  });

  assert.deepEqual(result, { status: 'exists', dbName: 'fresh_school_db' });
  assert.equal(scripted.prompts.length, 0);
  assert.equal(scripted.getOutput(), 'Connected database: fresh_school_db\nSuper Admin: Exists\n');
  assert.deepEqual(db.state.users, [existing]);
});

test('Case B: missing Super Admin prompts, validates, hides password, hashes exact password, and preserves students', async () => {
  const student = { _id: 's1', role: 'student', username: 'STU-1A-1111', uniqueStudentId: 'STU-1A-1111' };
  const db = createInMemoryBootstrap('dynamic_db_alpha', [student]);
  const scripted = createScriptedIO(
    ['maybe', 'y', '   ', 'bad name', 'STU-1A-1111', 'owner_admin'],
    [
      'abcdefg',       // too short (7 chars)
      'a'.repeat(73),  // exceeds 72-byte bcrypt limit
      'owner_admin',   // matches username
      'abcdefgh',      // valid 8-char alpha
      'mismatch',      // confirmation mismatch
      '  pass  ',      // valid 8-char with leading/trailing spaces (must NOT be trimmed)
      '  pass  ',      // exact match
    ],
  );

  const result = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'development' },
    io: scripted.io,
    bootstrapOverrides: db.bootstrapOverrides,
    hashFn: (password) => bcrypt.hash(password, 4),
  });

  assert.deepEqual(result, { status: 'created', dbName: 'dynamic_db_alpha' });
  const output = scripted.getOutput();
  assert.match(output, /Connected database: dynamic_db_alpha/);
  assert.match(output, /Super Admin: Not found/);
  assert.match(output, /Invalid input\. Please enter 'y' or 'n'\./);
  assert.match(output, /Username is required\./);
  assert.match(output, /Username must not contain spaces or control characters\./);
  assert.match(output, /Username already exists\./);
  assert.match(output, /Password must be at least 8 characters long\./);
  assert.match(output, /Passwords do not match\./);
  assert.match(output, /Super Admin created successfully\./);
  // Password must never appear in terminal output
  assert.equal(output.includes('  pass  '), false);
  assert.equal(output.includes('abcdefgh'), false);

  const created = db.state.users.find((u) => u.role === 'super_admin');
  assert.ok(created);
  assert.equal(created.username, 'owner_admin');
  assert.equal(created.mustChangePassword, false);
  assert.equal(await bcrypt.compare('  pass  ', created.passwordHash), true);
  assert.equal(await bcrypt.compare('pass', created.passwordHash), false);
  assert.deepEqual(db.state.users.find((u) => u.role === 'student'), student);
});

test('Case C: selecting no leaves database unchanged and exits cleanly', async () => {
  const db = createInMemoryBootstrap('fresh_school_db');
  const scripted = createScriptedIO(['n'], []);

  const result = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'development' },
    io: scripted.io,
    bootstrapOverrides: db.bootstrapOverrides,
  });

  assert.deepEqual(result, { status: 'cancelled', dbName: 'fresh_school_db', exitCode: 0 });
  assert.equal(db.state.users.length, 0);
});

test('database switching checks only the newly connected database', async () => {
  const dbA = createInMemoryBootstrap('db_alpha', [{ _id: '1', role: 'super_admin', username: 'adminA' }]);
  const dbB = createInMemoryBootstrap('db_beta', []);

  const resA = await runLocalSuperAdminStartup({
    connection: dbA.connection,
    userModel: dbA.userModel,
    env: { NODE_ENV: 'development' },
    io: createScriptedIO([], []).io,
    bootstrapOverrides: dbA.bootstrapOverrides,
  });
  assert.deepEqual(resA, { status: 'exists', dbName: 'db_alpha' });

  const resB = await runLocalSuperAdminStartup({
    connection: dbB.connection,
    userModel: dbB.userModel,
    env: { NODE_ENV: 'development' },
    io: createScriptedIO(['n'], []).io,
    bootstrapOverrides: dbB.bootstrapOverrides,
  });
  assert.deepEqual(resB, { status: 'cancelled', dbName: 'db_beta', exitCode: 0 });
});

test('database failure, disconnection, and transaction failure abort safely without creating accounts', async () => {
  // Disconnected before check
  const disconnected = createInMemoryBootstrap('db_x');
  disconnected.state.readyState = 0;
  const r1 = await runLocalSuperAdminStartup({
    connection: disconnected.connection,
    userModel: disconnected.userModel,
    env: { NODE_ENV: 'development' },
    io: createScriptedIO(['y'], []).io,
    bootstrapOverrides: disconnected.bootstrapOverrides,
  });
  assert.equal(r1.status, 'failed');

  // Query failure does not trigger initialization prompt
  const queryFail = createInMemoryBootstrap('db_y');
  queryFail.state.failFind = true;
  const scripted2 = createScriptedIO(['y'], []);
  const r2 = await runLocalSuperAdminStartup({
    connection: queryFail.connection,
    userModel: queryFail.userModel,
    env: { NODE_ENV: 'development' },
    io: scripted2.io,
    bootstrapOverrides: queryFail.bootstrapOverrides,
  });
  assert.equal(r2.status, 'failed');
  assert.equal(scripted2.prompts.length, 0);

  // Transaction failure leaves zero accounts
  const txFail = createInMemoryBootstrap('db_z');
  txFail.state.failCreate = true;
  const r3 = await runLocalSuperAdminStartup({
    connection: txFail.connection,
    userModel: txFail.userModel,
    env: { NODE_ENV: 'development' },
    io: createScriptedIO(['y', 'admin_z'], ['abcdefgh', 'abcdefgh']).io,
    bootstrapOverrides: txFail.bootstrapOverrides,
    hashFn: (p) => bcrypt.hash(p, 4),
  });
  assert.equal(r3.status, 'failed');
  assert.equal(txFail.state.users.length, 0);
});

test('non-interactive, production, and unknown environments never prompt and fail safely when Super Admin missing', async () => {
  const db = createInMemoryBootstrap('prod_db');

  const nonInteractive = createScriptedIO(['y'], [], false);
  const r1 = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'development' },
    io: nonInteractive.io,
    bootstrapOverrides: db.bootstrapOverrides,
  });
  assert.equal(r1.status, 'blocked');
  if (r1.status === 'blocked') assert.equal(r1.reason, 'non-interactive');
  assert.equal(nonInteractive.prompts.length, 0);

  const prodMissing = createScriptedIO(['y'], [], true);
  const r2 = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'production' },
    io: prodMissing.io,
    bootstrapOverrides: db.bootstrapOverrides,
  });
  assert.equal(r2.status, 'blocked');
  if (r2.status === 'blocked') assert.equal(r2.reason, 'production');
  assert.equal(prodMissing.prompts.length, 0);

  const unknownEnv = createScriptedIO(['y'], [], true);
  const r3 = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'staging' },
    io: unknownEnv.io,
    bootstrapOverrides: db.bootstrapOverrides,
  });
  assert.equal(r3.status, 'blocked');
  if (r3.status === 'blocked') assert.equal(r3.reason, 'non-local-env');
  assert.equal(unknownEnv.prompts.length, 0);

  // Production with existing Super Admin starts normally
  const prodExists = createInMemoryBootstrap('prod_db', [{ _id: '1', role: 'super_admin', username: 'prod-owner' }]);
  const r4 = await runLocalSuperAdminStartup({
    connection: prodExists.connection,
    userModel: prodExists.userModel,
    env: { NODE_ENV: 'production' },
    io: createScriptedIO([], [], false).io,
    bootstrapOverrides: prodExists.bootstrapOverrides,
  });
  assert.deepEqual(r4, { status: 'exists', dbName: 'prod_db' });
});

test('Ctrl+C and closed stdin cancel cleanly without creating an account', async () => {
  const db = createInMemoryBootstrap('db_cancel');
  const r1 = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'development' },
    io: {
      input: { isTTY: true, destroyed: false, readableEnded: false } as any,
      output: { isTTY: true, write() { return true; } } as any,
      async readLine() { throw new TerminalCancelledError(); },
    },
    bootstrapOverrides: db.bootstrapOverrides,
  });
  assert.deepEqual(r1, { status: 'cancelled', dbName: 'db_cancel', exitCode: 130 });

  const r2 = await runLocalSuperAdminStartup({
    connection: db.connection,
    userModel: db.userModel,
    env: { NODE_ENV: 'development' },
    io: createScriptedIO([], [], true).io,
    bootstrapOverrides: db.bootstrapOverrides,
  });
  assert.equal(r2.status, 'blocked');
  if (r2.status === 'blocked') assert.equal(r2.reason, 'stdin-closed');
  assert.equal(db.state.users.length, 0);
});

test('readHiddenLine hides input, supports backspace/escape/CRLF, and restores raw mode on success, Ctrl+C, and EOF', async () => {
  // Normal input with escape sequence and backspace
  const tty1 = createFakeTTY(false);
  const p1 = readHiddenLine('Enter password: ', tty1.input, tty1.output);
  tty1.input.write('ab\x1b[Ac\x7fd!');
  tty1.input.write('1234\r\n');
  assert.equal(await p1, 'abd!1234');
  assert.equal(tty1.getOutput(), 'Enter password: \n');
  assert.deepEqual(tty1.input.rawModeCalls, [true, false]);

  // Ctrl+C cancels and restores raw mode
  const tty2 = createFakeTTY(false);
  const p2 = readHiddenLine('Enter password: ', tty2.input, tty2.output);
  tty2.input.write('secret\x03');
  await assert.rejects(p2, TerminalCancelledError);
  assert.equal(tty2.getOutput(), 'Enter password: \n');
  assert.deepEqual(tty2.input.rawModeCalls, [true, false]);

  // Ctrl+D rejects with TerminalClosedError and restores raw mode
  const tty3 = createFakeTTY(false);
  const p3 = readHiddenLine('Enter password: ', tty3.input, tty3.output);
  tty3.input.write('\x04');
  await assert.rejects(p3, TerminalClosedError);
  assert.deepEqual(tty3.input.rawModeCalls, [true, false]);

  // Closed stdin in readVisibleLine rejects immediately without hanging
  const tty4 = createFakeTTY(false);
  tty4.input.end();
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(readVisibleLine('Prompt: ', tty4.input, tty4.output), TerminalClosedError);
});
