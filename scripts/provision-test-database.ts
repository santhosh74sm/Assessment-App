import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

export const TEST_PROVISIONING_DATABASE_NAME = 'puzzles_assessment_local_test' as const;

export function assertTestProvisioningTarget(
  targetDatabaseName: string,
  connection?: { isConnected: boolean; dbName: string },
): void {
  if (targetDatabaseName !== TEST_PROVISIONING_DATABASE_NAME) {
    throw new Error('Test provisioning requires MONGO_TEST_DB_NAME=puzzles_assessment_local_test.');
  }
  if (connection && (!connection.isConnected || connection.dbName !== TEST_PROVISIONING_DATABASE_NAME)) {
    throw new Error('Test provisioning requires a verified connection to puzzles_assessment_local_test.');
  }
}

async function provisionTestDatabase(): Promise<void> {
  process.env.APP_ENV = 'test';

  const username = process.env.INITIAL_SUPER_ADMIN_USERNAME?.trim();
  const password = process.env.INITIAL_SUPER_ADMIN_PASSWORD;
  if (!username) throw new Error('INITIAL_SUPER_ADMIN_USERNAME is required.');
  if (!password?.trim()) throw new Error('INITIAL_SUPER_ADMIN_PASSWORD is required.');

  const database = await import('../backend/database.ts');
  const { provisionFirstSuperAdmin } = await import('../backend/services/firstAdminBootstrap.ts');
  const targetDatabaseName = database.getTargetDatabaseName();
  assertTestProvisioningTarget(targetDatabaseName);

  try {
    const connection = await database.connectMongoDB();
    assertTestProvisioningTarget(targetDatabaseName, connection);
    if (!database.isMongoReady()) {
      throw new Error('Test provisioning refused an unverified MongoDB connection.');
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);
    // provisionFirstSuperAdmin initializes only the first-admin singleton, then atomically
    // creates the first user and marks setup complete on this verified connection.
    const result = await provisionFirstSuperAdmin({
      username,
      passwordHash,
      mustChangePassword: true,
    });
    console.log(`[Test Database Provisioning] ${result.status} in ${TEST_PROVISIONING_DATABASE_NAME}.`);
  } finally {
    await database.closeMongoDB();
  }
}

const invokedScript = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedScript) {
  try {
    await provisionTestDatabase();
  } catch (error: any) {
    const name = typeof error?.name === 'string' ? error.name : 'UnknownError';
    const safeMessage = error?.name === 'DatabaseConfigurationError' || error?.message?.startsWith('INITIAL_SUPER_ADMIN_') ||
      error?.message?.startsWith('Test provisioning')
      ? error.message
      : `Provisioning failed (${name}); details withheld.`;
    console.error(`[Test Database Provisioning] ${safeMessage}`);
    process.exitCode = 1;
  }
}
