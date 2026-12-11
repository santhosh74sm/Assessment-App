import 'dotenv/config';

import {
  closeMongoDB,
  connectMongoDB,
  ensureCollectionStructures,
  ensureInitialSuperAdmin,
  REQUIRED_DATABASE_NAME,
} from '../backend/database.ts';

async function provisionDatabase(): Promise<void> {
  let failed = false;
  try {
    const connection = await connectMongoDB();
    if (!connection.isConnected || connection.dbName !== REQUIRED_DATABASE_NAME) {
      throw new Error('The permitted database is unavailable. No provisioning was attempted.');
    }

    console.log(`[Database Provisioning] Explicit provisioning started for ${REQUIRED_DATABASE_NAME}.`);
    await ensureCollectionStructures();
    await ensureInitialSuperAdmin();
    console.log(`[Database Provisioning] Explicit provisioning completed for ${REQUIRED_DATABASE_NAME}.`);
  } catch (error: any) {
    failed = true;
    const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
    console.error(`[Database Provisioning] Failed (${errorName}); connection details withheld.`);
  } finally {
    await closeMongoDB();
  }

  if (failed) process.exitCode = 1;
}

await provisionDatabase();
