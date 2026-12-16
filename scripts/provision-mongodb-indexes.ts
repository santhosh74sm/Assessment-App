import 'dotenv/config';

import {
  closeMongoDB,
  connectMongoDB,
  REQUIRED_DATABASE_NAME,
} from '../backend/database.ts';
import {
  AssessmentTemplateModel,
  AuthSessionModel,
  PublishedTestModel,
  PublishHistoryModel,
  PublishHistoryStudentsModel,
  QuestionGroupModel,
  QuestionModel,
  SchoolModel,
  StudentTestAssignmentModel,
  UserModel,
} from '../database/models.ts';

const applicationModels = [
  UserModel,
  AuthSessionModel,
  SchoolModel,
  QuestionGroupModel,
  QuestionModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
  PublishHistoryModel,
  PublishHistoryStudentsModel,
  AssessmentTemplateModel,
];

async function provisionIndexes(): Promise<void> {
  let failed = false;

  try {
    const connection = await connectMongoDB();
    if (!connection.isConnected || connection.dbName !== REQUIRED_DATABASE_NAME) {
      throw new Error('The permitted database is unavailable. No indexes were provisioned.');
    }

    console.log(`[Index Provisioning] Explicit index provisioning started for ${REQUIRED_DATABASE_NAME}.`);
    for (const model of applicationModels) {
      try {
        // createIndexes adds declared indexes and does not remove existing indexes.
        await model.createIndexes();
        console.log(`[Index Provisioning] Index provisioning completed for ${model.modelName} in ${REQUIRED_DATABASE_NAME}.`);
      } catch (error: any) {
        failed = true;
        const code = error?.code !== undefined ? ` (code ${error.code})` : '';
        console.error(`[Index Provisioning] Failed for ${model.modelName}${code}; details withheld.`);
      }
    }
  } catch (error: any) {
    failed = true;
    const errorName = typeof error?.name === 'string' ? error.name : 'UnknownError';
    console.error(`[Index Provisioning] Failed (${errorName}); connection details withheld.`);
  } finally {
    await closeMongoDB();
  }

  if (failed) {
    process.exitCode = 1;
  } else {
    console.log(`[Index Provisioning] Explicit index provisioning completed for ${REQUIRED_DATABASE_NAME}.`);
  }
}

await provisionIndexes();
