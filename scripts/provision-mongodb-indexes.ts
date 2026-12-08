import 'dotenv/config';

import mongoose from 'mongoose';
import {
  AssessmentTemplateModel,
  AuthSessionModel,
  PublishedTestModel,
  PublishHistoryModel,
  QuestionGroupModel,
  QuestionModel,
  SchoolModel,
  StudentTestAssignmentModel,
  UserModel,
} from '../database/models.ts';
import { buildTargetUri, getTargetDatabaseName, resolveMongoUri } from '../backend/database.ts';

const applicationModels = [
  UserModel,
  AuthSessionModel,
  SchoolModel,
  QuestionGroupModel,
  QuestionModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
  PublishHistoryModel,
  AssessmentTemplateModel,
];

async function provisionIndexes(): Promise<void> {
  let failed = false;

  try {
    const baseUri = resolveMongoUri();
    if (!baseUri || (!baseUri.startsWith('mongodb://') && !baseUri.startsWith('mongodb+srv://'))) {
      throw new Error('A valid MONGO_URI or MONGODB_URI must be configured.');
    }

    const databaseName = getTargetDatabaseName();
    await mongoose.connect(buildTargetUri(baseUri, databaseName), {
      dbName: databaseName,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      autoIndex: false,
    });
    console.log(`[Index Provisioning] Connected to configured database '${mongoose.connection.name}'.`);

    for (const model of applicationModels) {
      const declaredIndexes = model.schema.indexes();
      console.log(`[Index Provisioning] Processing ${model.modelName} (${declaredIndexes.length} declared index specs).`);
      for (const [keys, options] of declaredIndexes) {
        console.log(`[Index Provisioning] ${model.modelName}: ${JSON.stringify(keys)} ${JSON.stringify(options)}`);
      }
      try {
        // createIndexes adds declared indexes and does not remove indexes absent from the schema.
        await model.createIndexes();
        console.log(`[Index Provisioning] Completed ${model.modelName}.`);
      } catch (error: any) {
        failed = true;
        const code = error?.code !== undefined ? ` (code ${error.code})` : '';
        console.error(`[Index Provisioning] FAILED ${model.modelName}${code}: ${error?.message || 'Unknown error'}`);
      }
    }
  } catch (error: any) {
    failed = true;
    console.error(`[Index Provisioning] FAILED to initialize: ${error?.message || 'Unknown error'}`);
  } finally {
    if (mongoose.connection.readyState !== 0) {
      try {
        await mongoose.disconnect();
        console.log('[Index Provisioning] MongoDB connection closed.');
      } catch (error: any) {
        failed = true;
        console.error(`[Index Provisioning] FAILED to close MongoDB connection: ${error?.message || 'Unknown error'}`);
      }
    }
  }

  if (failed) {
    process.exitCode = 1;
  } else {
    console.log('[Index Provisioning] All application model index specs processed successfully.');
  }
}

await provisionIndexes();
