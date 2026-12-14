import mongoose from 'mongoose';
import { AuthSessionModel, FirstAdminSetupStateModel, UserModel } from '../database/models.ts';
import bcrypt from 'bcryptjs';
import { provisionFirstSuperAdmin } from './services/firstAdminBootstrap.ts';

// Fail fast rather than buffering commands while MongoDB is unavailable.
mongoose.set('bufferCommands', false);

export const REQUIRED_DATABASE_NAME = 'puzzles_assessment_dev' as const;

export class DatabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConfigurationError';
  }
}

const MONGO_URI_PATTERN = /^mongodb(?:\+srv)?:\/\/[^/?#]+(?:\/[^?#]*)?(?:\?[^#]*)?$/i;

/** Return the sole supported database, rejecting any legacy override that disagrees. */
export function getTargetDatabaseName(): typeof REQUIRED_DATABASE_NAME {
  const configuredName = process.env.MONGO_DB_NAME?.trim();
  if (configuredName && configuredName !== REQUIRED_DATABASE_NAME) {
    throw new DatabaseConfigurationError(
      `MONGO_DB_NAME must be ${REQUIRED_DATABASE_NAME}; refusing to select another database.`
    );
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
  return uri;
}

/** Validate any URI path, then force the connection URI to the sole supported database. */
export function buildTargetUri(baseUri: string): string {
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
  if (uriDatabaseName && uriDatabaseName !== REQUIRED_DATABASE_NAME) {
    throw new DatabaseConfigurationError(
      `MONGO_URI names a database other than ${REQUIRED_DATABASE_NAME}; refusing to connect.`
    );
  }
  return `${parts[1]}/${REQUIRED_DATABASE_NAME}${parts[3] || ''}`;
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

function assertConnectedToRequiredDatabase(): void {
  const actualName = mongoose.connection.name;
  if (mongoose.connection.readyState !== 1 || actualName !== REQUIRED_DATABASE_NAME) {
    throw new DatabaseConfigurationError(
      `Database provisioning requires an active connection to ${REQUIRED_DATABASE_NAME}.`
    );
  }
}

/** Connect only to the fixed target. Provisioning is deliberately not part of connection. */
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
  assertConnectedToRequiredDatabase();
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
      console.log(`[Database Provisioning] Created collection '${collectionName}' in ${REQUIRED_DATABASE_NAME}.`);
    } catch (error: any) {
      // Another explicit provisioner may have created it after listCollections.
      if (error?.code !== 48) throw new Error(`Could not create collection '${collectionName}'.`);
    }
  }

  await UserModel.createIndexes();
  console.log(`[Database Provisioning] User indexes provisioned in ${REQUIRED_DATABASE_NAME}.`);
  await AuthSessionModel.createIndexes();
  console.log(`[Database Provisioning] Authentication-session indexes provisioned in ${REQUIRED_DATABASE_NAME}.`);
  await FirstAdminSetupStateModel.createIndexes();
  console.log(`[Database Provisioning] Setup-state indexes provisioned in ${REQUIRED_DATABASE_NAME}.`);
  console.log(`[Database Provisioning] Collection and critical-index provisioning completed for ${REQUIRED_DATABASE_NAME}.`);
}

/** Explicit provisioning only. Existing administrator accounts and credentials are preserved. */
export async function ensureInitialSuperAdmin(): Promise<void> {
  assertConnectedToRequiredDatabase();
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
      console.log(`[Database Provisioning] Initial administrator created in ${REQUIRED_DATABASE_NAME}.`);
    } else {
      console.log(`[Database Provisioning] Existing users or completed setup found in ${REQUIRED_DATABASE_NAME}; accounts preserved.`);
    }
  } catch (error: any) {
    const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
    console.error(`[Database Provisioning] Administrator provisioning failed (${errorName}) for ${REQUIRED_DATABASE_NAME}; details withheld.`);
    throw error;
  }
}

export function isMongoReady(): boolean {
  return mongoose.connection.readyState === 1 && mongoose.connection.name === REQUIRED_DATABASE_NAME;
}

let hasRegisteredListeners = false;
export function registerConnectionListeners(): void {
  if (hasRegisteredListeners) return;
  hasRegisteredListeners = true;

  mongoose.connection.on('disconnected', () => {
    console.warn(`[Database] Connection to ${REQUIRED_DATABASE_NAME} lost.`);
  });
  mongoose.connection.on('reconnected', () => {
    if (mongoose.connection.name === REQUIRED_DATABASE_NAME) {
      console.log(`[Database] Connection re-established for ${REQUIRED_DATABASE_NAME}.`);
    } else {
      void disconnectSilently();
      console.error(`[Database] Reconnection target mismatch; connection closed. Required target: ${REQUIRED_DATABASE_NAME}.`);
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
    console.log(`[Database] Retrying connection to permitted database ${REQUIRED_DATABASE_NAME}.`);
    try {
      const result = await connectMongoDB();
      if (result.isConnected) {
        console.log(`[Database] Reconnection verified for ${REQUIRED_DATABASE_NAME}.`);
        stopBackgroundMongoReconnect();
      }
    } catch (error: any) {
      const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
      console.error(`[Database] Reconnection stopped (${errorName}); required target is ${REQUIRED_DATABASE_NAME}.`);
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
