import mongoose from 'mongoose';
import { AuthSessionModel, FirstAdminSetupStateModel, UserModel } from '../database/models.ts';
import bcrypt from 'bcryptjs';
import { provisionFirstSuperAdmin } from './services/firstAdminBootstrap.ts';

// Fail fast rather than buffering commands while MongoDB is unavailable.
mongoose.set('bufferCommands', false);

export const REQUIRED_DATABASE_NAME = 'puzzles_assessment_dev' as const;
export const TEST_DATABASE_ENV_NAME = 'MONGO_TEST_DB_NAME' as const;
const DATABASE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,63}$/;

export class DatabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConfigurationError';
  }
}

const MONGO_URI_PATTERN = /^mongodb(?:\+srv)?:\/\/[^/?#]+(?:\/[^?#]*)?(?:\?[^#]*)?$/i;

function assertNonLocalIsolatedMongoUri(uri: string): void {
  if (!isIsolatedDatabaseRuntime()) return;
  const authority = uri.match(/^mongodb(?:\+srv)?:\/\/([^/?#]+)/i)?.[1];
  const hostname = authority?.slice(authority.lastIndexOf('@') + 1).split(':')[0]
    .replace(/^\[|\]$/g, '').toLowerCase();
  const isLocalIpv4 = Boolean(hostname && /^127(?:\.\d{1,3}){3}$/.test(hostname));
  const isLocalHost = !hostname || hostname === 'localhost' || hostname.endsWith('.localhost') ||
    hostname === '::1' || hostname === '0.0.0.0' || hostname === '::' || isLocalIpv4;
  if (isLocalHost) {
    throw new DatabaseConfigurationError(
      'Isolated database runtime requires the configured non-local MONGO_URI cluster; local MongoDB targets are not permitted.'
    );
  }
}

function mongoUriHosts(uri: string): { srvHost?: string; hosts?: string[] } {
  const authority = uri.match(/^mongodb(?:\+srv)?:\/\/([^/?#]+)/i)?.[1] || '';
  const hostList = authority.slice(authority.lastIndexOf('@') + 1).split(',').map((entry) => {
    if (entry.startsWith('[')) {
      const closeBracket = entry.indexOf(']');
      const host = entry.slice(1, closeBracket).toLowerCase();
      const port = entry.slice(closeBracket + 1).replace(/^:/, '') || '27017';
      return `${host}:${port}`;
    }
    const separator = entry.lastIndexOf(':');
    const host = (separator < 0 ? entry : entry.slice(0, separator)).toLowerCase();
    const port = separator < 0 ? '27017' : entry.slice(separator + 1);
    return `${host}:${port}`;
  }).sort();
  if (/^mongodb\+srv:/i.test(uri)) {
    return { srvHost: hostList[0]?.replace(/:\d+$/, '') };
  }
  return { hosts: hostList };
}

export function isTestRuntime(): boolean {
  return process.env.APP_ENV === 'test' || process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
}

function isIsolatedDatabaseRuntime(): boolean {
  return isTestRuntime() || process.env.MONGO_TEST_DB_NAME !== undefined;
}

/** Select the primary database normally and require an explicit isolated database in tests. */
export function getTargetDatabaseName(): string {
  const configuredName = process.env.MONGO_DB_NAME?.trim();
  if (configuredName && !DATABASE_NAME_PATTERN.test(configuredName)) {
    throw new DatabaseConfigurationError('MONGO_DB_NAME must be a valid MongoDB database name.');
  }
  if (configuredName && !isIsolatedDatabaseRuntime()) {
    return configuredName;
  }

  const configuredTestDatabaseName = process.env[TEST_DATABASE_ENV_NAME];
  if (isTestRuntime() || configuredTestDatabaseName !== undefined) {
    const testDatabaseName = configuredTestDatabaseName?.trim();
    if (!testDatabaseName || !DATABASE_NAME_PATTERN.test(testDatabaseName)) {
      throw new DatabaseConfigurationError(
        isTestRuntime()
          ? `${TEST_DATABASE_ENV_NAME} is required in test runtime and must be a valid MongoDB database name.`
          : `${TEST_DATABASE_ENV_NAME} must be a valid MongoDB database name when configured.`
      );
    }
    if (testDatabaseName === REQUIRED_DATABASE_NAME) {
      throw new DatabaseConfigurationError(
        `${TEST_DATABASE_ENV_NAME} must not match the primary database ${REQUIRED_DATABASE_NAME}.`
      );
    }
    return testDatabaseName;
  }

  return REQUIRED_DATABASE_NAME;
}

export function sanitizeMongoUri(raw?: string): string {
  if (!raw) return '';
  let uri = raw.trim();
  while (
    (uri.startsWith('"') && uri.endsWith('"')) ||
    (uri.startsWith("'") && uri.endsWith("'"))
  ) {
    uri = uri.slice(1, -1).trim();
  }
  return uri;
}

/** Read only MONGO_URI. Errors intentionally omit the URI, host, and credentials. */
export function resolveMongoUri(): string {
  const uri = sanitizeMongoUri(process.env.MONGO_URI);
  if (!uri) return '';
  if (
    !MONGO_URI_PATTERN.test(uri) ||
    /[\s\u0000-\u001f]/.test(uri) ||
    uri.includes('<db_password>') ||
    uri.includes('<password>')
  ) {
    throw new DatabaseConfigurationError(
      'MONGO_URI is invalid or incomplete. Use a valid mongodb:// or mongodb+srv:// URI.'
    );
  }
  assertNonLocalIsolatedMongoUri(uri);
  return uri;
}

/** Keep the configured cluster and URI options while selecting the runtime's verified database. */
export function buildTargetUri(baseUri: string, targetDb = getTargetDatabaseName()): string {
  const uri = sanitizeMongoUri(baseUri);
  if (!MONGO_URI_PATTERN.test(uri) || /[\s\u0000-\u001f]/.test(uri)) {
    throw new DatabaseConfigurationError(
      'MONGO_URI is invalid. Use a valid mongodb:// or mongodb+srv:// URI.'
    );
  }

  const parts = uri.match(/^(mongodb(?:\+srv)?:\/\/[^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i);
  if (!parts) {
    throw new DatabaseConfigurationError(
      'MONGO_URI is invalid. Use a valid mongodb:// or mongodb+srv:// URI.'
    );
  }
  const uriDatabaseName = parts[2]?.slice(1) || '';
  if (uriDatabaseName && uriDatabaseName !== REQUIRED_DATABASE_NAME && uriDatabaseName !== targetDb) {
    throw new DatabaseConfigurationError(
      `MONGO_URI names a database other than the permitted target; refusing to connect.`
    );
  }
  return `${parts[1]}/${targetDb}${parts[3] || ''}`;
}

export function prepareIsolatedMongoConnection(
  _requestedUri: string,
  options: Record<string, any> = {},
): { uri: string; options: Record<string, any> } {
  const targetDb = getTargetDatabaseName();
  if (options.dbName && options.dbName !== targetDb) {
    throw new DatabaseConfigurationError(
      'Isolated database runtime rejected a MongoDB connection requesting a different database.'
    );
  }
  const configuredUri = resolveMongoUri();
  if (!configuredUri) {
    throw new DatabaseConfigurationError('Isolated database runtime requires MONGO_URI before any MongoDB connection.');
  }
  return {
    uri: buildTargetUri(configuredUri, targetDb),
    options: { ...options, dbName: targetDb },
  };
}

/** Fail before test files run when test isolation has not been configured. */
if (isTestRuntime()) getTargetDatabaseName();

const TEST_GUARDS_INSTALLED = Symbol.for('puzzles-assessment.test-mongo-guards');

export function assertTestDatabaseOperationAllowed(databaseName: string | undefined, operation: string): void {
  if (!isIsolatedDatabaseRuntime()) return;
  const targetDb = getTargetDatabaseName();
  if (databaseName !== targetDb) {
    throw new DatabaseConfigurationError(
      `Isolated database runtime blocked MongoDB ${operation} outside its verified target database.`
    );
  }
}

function installTestDatabaseGuards(): void {
  const mongooseAny = mongoose as any;
  if (mongooseAny[TEST_GUARDS_INSTALLED]) return;
  mongooseAny[TEST_GUARDS_INSTALLED] = true;

  const connectionPrototype = mongooseAny.Connection.prototype;
  const originalOpenUri = connectionPrototype.openUri;
  connectionPrototype.openUri = function guardedOpenUri(uri: string, options: Record<string, any> = {}) {
    if (!isIsolatedDatabaseRuntime()) return originalOpenUri.call(this, uri, options);
    const safeConnection = prepareIsolatedMongoConnection(uri, options);
    return originalOpenUri.call(this, safeConnection.uri, safeConnection.options);
  };

  const guardConnectionMethods = ['createCollection', 'createCollections', 'dropDatabase', 'bulkWrite', 'syncIndexes'];
  for (const methodName of guardConnectionMethods) {
    const original = connectionPrototype[methodName];
    if (typeof original !== 'function') continue;
    connectionPrototype[methodName] = function guardedConnectionMutation(...args: any[]) {
      assertTestDatabaseOperationAllowed(this.name, methodName);
      return original.apply(this, args);
    };
  }

  const driver = mongooseAny.mongo;
  const originalClientDb = driver.MongoClient.prototype.db;
  driver.MongoClient.prototype.db = function guardedClientDb(databaseName?: string, options?: Record<string, any>) {
    if (!isIsolatedDatabaseRuntime()) return originalClientDb.call(this, databaseName, options);
    const targetDb = getTargetDatabaseName();
    if (databaseName && databaseName !== targetDb) {
      throw new DatabaseConfigurationError(
        'Isolated database runtime rejected MongoDB client selection outside its configured target.'
      );
    }
    return originalClientDb.call(this, targetDb, options);
  };

  const originalClientConnect = driver.MongoClient.prototype.connect;
  driver.MongoClient.prototype.connect = function guardedClientConnect(...args: any[]) {
    if (isIsolatedDatabaseRuntime()) {
      const expected = mongoUriHosts(resolveMongoUri());
      const actual = this.options?.srvHost
        ? { srvHost: String(this.options.srvHost).toLowerCase() }
        : { hosts: (this.options?.hosts || []).map((host: any) => `${String(host.host).toLowerCase()}:${host.port || 27017}`).sort() };
      if ((expected.srvHost && actual.srvHost !== expected.srvHost) ||
          (!expected.srvHost && JSON.stringify(actual.hosts) !== JSON.stringify(expected.hosts))) {
        throw new DatabaseConfigurationError(
          'Isolated database runtime blocked a MongoDB client using a cluster other than the configured MONGO_URI.'
        );
      }
    }
    return originalClientConnect.apply(this, args);
  };

  const collectionMethods = [
    'insertOne', 'insertMany', 'bulkWrite', 'updateOne', 'updateMany', 'replaceOne',
    'deleteOne', 'deleteMany', 'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete',
    'findAndModify', 'createIndex', 'createIndexes', 'dropIndex', 'dropIndexes', 'drop', 'rename',
    'initializeOrderedBulkOp', 'initializeUnorderedBulkOp', 'createSearchIndex', 'createSearchIndexes',
    'updateSearchIndex', 'dropSearchIndex', 'dropSearchIndexes',
  ];
  for (const methodName of collectionMethods) {
    const original = driver.Collection.prototype[methodName];
    if (typeof original !== 'function') continue;
    driver.Collection.prototype[methodName] = function guardedCollectionMutation(...args: any[]) {
      assertTestDatabaseOperationAllowed(this.dbName, methodName);
      return original.apply(this, args);
    };
  }
  const originalAggregate = driver.Collection.prototype.aggregate;
  if (typeof originalAggregate === 'function') {
    driver.Collection.prototype.aggregate = function guardedAggregate(pipeline: Array<Record<string, any>>, ...args: any[]) {
      if (pipeline?.some((stage) => stage?.$out !== undefined || stage?.$merge !== undefined)) {
        assertTestDatabaseOperationAllowed(this.dbName, 'aggregate write');
      }
      return originalAggregate.call(this, pipeline, ...args);
    };
  }
  const originalDbAggregate = driver.Db.prototype.aggregate;
  if (typeof originalDbAggregate === 'function') {
    driver.Db.prototype.aggregate = function guardedDbAggregate(pipeline: Array<Record<string, any>>, ...args: any[]) {
      if (pipeline?.some((stage) => stage?.$out !== undefined || stage?.$merge !== undefined)) {
        assertTestDatabaseOperationAllowed(this.databaseName, 'database aggregate write');
      }
      return originalDbAggregate.call(this, pipeline, ...args);
    };
  }

  const dbMethods = ['createCollection', 'createIndex', 'dropCollection', 'dropDatabase', 'renameCollection'];
  for (const methodName of dbMethods) {
    const original = driver.Db.prototype[methodName];
    if (typeof original !== 'function') continue;
    driver.Db.prototype[methodName] = function guardedDatabaseMutation(...args: any[]) {
      assertTestDatabaseOperationAllowed(this.databaseName, methodName);
      return original.apply(this, args);
    };
  }

  const originalCommand = driver.Db.prototype.command;
  driver.Db.prototype.command = function guardedDatabaseCommand(command: Record<string, unknown>, ...args: any[]) {
    const mutatingCommands = new Set([
      'insert', 'update', 'delete', 'findAndModify', 'create', 'createIndexes', 'dropIndexes', 'drop',
      'dropDatabase', 'renameCollection', 'collMod', 'applyOps', 'createUser', 'dropUser', 'updateUser',
      'grantRolesToUser', 'revokeRolesFromUser', 'createRole', 'dropRole', 'updateRole', 'grantRolesToRole',
      'revokeRolesFromRole', 'dropAllUsersFromDatabase', 'mapReduce', 'convertToCapped', 'emptycapped',
    ]);
    const commandName = Object.keys(command || {}).find((key) => mutatingCommands.has(key));
    if (commandName) assertTestDatabaseOperationAllowed(this.databaseName, commandName);
    return originalCommand.call(this, command, ...args);
  };
}

installTestDatabaseGuards();

if (isTestRuntime()) {
  const { acquireTestRunLock } = await import('../scripts/testRunLock.mjs');
  const testRunLock = await acquireTestRunLock({ inheritedToken: process.env.PUZZLES_TEST_RUN_LOCK_TOKEN });
  process.once('exit', testRunLock.releaseSync);
}

function databaseErrorCode(error: any): string {
  return typeof error?.code === 'string' || typeof error?.code === 'number'
    ? ` (code ${error.code})`
    : '';
}

async function disconnectSilently(): Promise<void> {
  try {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  } catch {
    // Never log a driver error that could contain connection details.
  }
}

function assertConnectedToTargetDatabase(targetDb = getTargetDatabaseName()): void {
  const actualName = mongoose.connection.name;
  if (mongoose.connection.readyState !== 1 || actualName !== targetDb) {
    throw new DatabaseConfigurationError(
      `Database provisioning requires an active connection to its configured target.`
    );
  }
}

/** Connect only to the runtime's validated target. Provisioning is deliberately not part of connection. */
export async function connectMongoDB(): Promise<{ isConnected: boolean; dbName: string }> {
  const targetDb = getTargetDatabaseName();
  const rawUri = resolveMongoUri();

  if (!rawUri) {
    console.warn(`[Database] MONGO_URI is not configured. Offline mode; permitted target remains ${targetDb}.`);
    return { isConnected: false, dbName: 'none' };
  }

  const finalUri = buildTargetUri(rawUri);
  try {
    await mongoose.connect(finalUri, {
      dbName: targetDb,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      autoIndex: false,
      autoCreate: false,
    });

    const connectedDbName = mongoose.connection.name;
    if (connectedDbName !== targetDb) {
      await disconnectSilently();
      throw new DatabaseConfigurationError(
        `Connected database did not match the required target ${targetDb}; connection was closed.`
      );
    }

    console.log(`[Database] Connection verified for permitted database: ${targetDb}.`);
    return { isConnected: true, dbName: targetDb };
  } catch (error: any) {
    if (error instanceof DatabaseConfigurationError) throw error;

    const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
    console.warn(`[Database] Connection unavailable (${errorName}${databaseErrorCode(error)}).`);
    await disconnectSilently();
    return { isConnected: false, dbName: 'none' };
  }
}

/** Explicit provisioning only: create missing collections and provision critical indexes. */
export async function ensureCollectionStructures(): Promise<void> {
  const targetDb = getTargetDatabaseName();
  assertConnectedToTargetDatabase(targetDb);
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB database handle is unavailable for provisioning.');

  const existingCollections = new Set((await db.listCollections().toArray()).map((collection) => collection.name));
  const requiredCollections = [
    'users',
    'schools',
    'questiongroups',
    'questions',
    'publishedtests',
    'studenttestassignments',
    'publishhistories',
    'assessmenttemplates',
    'authsessions',
    'firstadminsetupstates',
  ];

  for (const collectionName of requiredCollections) {
    if (existingCollections.has(collectionName)) continue;
    try {
      await db.createCollection(collectionName);
      console.log(`[Database Provisioning] Created collection '${collectionName}' in ${targetDb}.`);
    } catch (error: any) {
      // Another explicit provisioner may have created it after listCollections.
      if (error?.code !== 48) throw new Error(`Could not create collection '${collectionName}'.`);
    }
  }

  await UserModel.createIndexes();
  console.log(`[Database Provisioning] User indexes provisioned in ${targetDb}.`);
  await AuthSessionModel.createIndexes();
  console.log(`[Database Provisioning] Authentication-session indexes provisioned in ${targetDb}.`);
  await FirstAdminSetupStateModel.createIndexes();
  console.log(`[Database Provisioning] Setup-state indexes provisioned in ${targetDb}.`);
  console.log(`[Database Provisioning] Collection and critical-index provisioning completed for ${targetDb}.`);
}

/** Explicit provisioning only. Existing administrator accounts and credentials are preserved. */
export async function ensureInitialSuperAdmin(): Promise<void> {
  const targetDb = getTargetDatabaseName();
  assertConnectedToTargetDatabase(targetDb);
  try {
    // This helper is invoked only by the explicit provisioning command.
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash('san', salt);
    const result = await provisionFirstSuperAdmin({
      username: 'san',
      passwordHash,
      mustChangePassword: true,
    });
    if (result.status === 'created') {
      console.log(`[Database Provisioning] Initial administrator created in ${targetDb}.`);
    } else {
      console.log(`[Database Provisioning] Existing users or completed setup found in ${targetDb}; accounts preserved.`);
    }
  } catch (error: any) {
    const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
    console.error(`[Database Provisioning] Administrator provisioning failed (${errorName}) for ${targetDb}; details withheld.`);
    throw error;
  }
}

export function isMongoReady(): boolean {
  try {
    return mongoose.connection.readyState === 1 && mongoose.connection.name === getTargetDatabaseName();
  } catch {
    return false;
  }
}

let hasRegisteredListeners = false;
export function registerConnectionListeners(): void {
  if (hasRegisteredListeners) return;
  hasRegisteredListeners = true;

  mongoose.connection.on('disconnected', () => {
    console.warn(`[Database] Connection to the permitted database lost.`);
  });
  mongoose.connection.on('reconnected', () => {
    let targetDb: string;
    try {
      targetDb = getTargetDatabaseName();
    } catch {
      void disconnectSilently();
      console.error('[Database] Reconnection target could not be verified; connection closed.');
      return;
    }
    if (mongoose.connection.name === targetDb) {
      console.log(`[Database] Connection re-established for the permitted database: ${targetDb}.`);
    } else {
      void disconnectSilently();
      console.error('[Database] Reconnection target mismatch; connection closed.');
    }
  });
  mongoose.connection.on('error', (error: any) => {
    const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
    console.warn(`[Database] Connection event error (${errorName}${databaseErrorCode(error)}); details withheld.`);
  });
}

let reconnectTimer: NodeJS.Timeout | null = null;
export function startBackgroundMongoReconnect(intervalMs = 15000): void {
  if (reconnectTimer) return;
  reconnectTimer = setInterval(async () => {
    if (mongoose.connection.readyState !== 0) return;
    console.log('[Database] Retrying connection to the permitted database.');
    try {
      const result = await connectMongoDB();
      if (result.isConnected) {
        console.log(`[Database] Reconnection verified for ${result.dbName}.`);
        stopBackgroundMongoReconnect();
      }
    } catch (error: any) {
      const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
      console.error(`[Database] Reconnection stopped (${errorName}); refusing an unverified database target.`);
      stopBackgroundMongoReconnect();
    }
  }, intervalMs);
  if (reconnectTimer.unref) reconnectTimer.unref();
}

export function stopBackgroundMongoReconnect(): void {
  if (reconnectTimer) {
    clearInterval(reconnectTimer);
    reconnectTimer = null;
  }
}

export function getMongoConnectionInfo() {
  const isConnected = isMongoReady();
  return {
    isConnected,
    readyState: mongoose.connection.readyState,
    status: isConnected ? 'connected' : 'disconnected',
  };
}

export async function closeMongoDB(): Promise<void> {
  stopBackgroundMongoReconnect();
  await disconnectSilently();
}
