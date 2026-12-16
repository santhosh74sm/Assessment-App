import mongoose from 'mongoose';
import type { ClientSession } from 'mongoose';
import {
  PublishHistoryModel,
  PublishHistoryStudentsModel,
  type IPublishHistoryStudentDocument,
} from '../../database/models.ts';

export type PublishHistoryStudentStatusErrorCode =
  | 'INVALID_PUBLICATION_REFERENCE'
  | 'MISSING_STUDENT_IDENTITY'
  | 'MISSING_STATUS_RECORD'
  | 'DUPLICATE_STATUS_RECORD'
  | 'CREATE_FAILED'
  | 'UPDATE_FAILED'
  | 'DELETE_FAILED';

export class PublishHistoryStudentStatusError extends Error {
  constructor(code: PublishHistoryStudentStatusErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PublishHistoryStudentStatusError';
    this.code = code;
  }

  readonly code: PublishHistoryStudentStatusErrorCode;
}

export interface PublishHistoryStudentIdentity {
  publishId: string;
  studentId?: string;
  uniqueStudentId?: string;
}

export interface CreatePublishHistoryStudentStatusInput extends PublishHistoryStudentIdentity {
  publishHistoryId: string | mongoose.Types.ObjectId;
  studentName?: string;
  schoolAdmissionNumber?: string;
  schoolId?: string;
  schoolName?: string;
  className?: string;
  section?: string;
  status?: string;
  scoreOutOf100?: number;
  exitType?: string | null;
  completionDate?: string;
  completionTime?: string;
  [key: string]: unknown;
}

export type PublishHistoryStudentStatusUpdate = Partial<Pick<
  IPublishHistoryStudentDocument,
  | 'studentName'
  | 'schoolAdmissionNumber'
  | 'schoolId'
  | 'schoolName'
  | 'className'
  | 'section'
  | 'status'
  | 'scoreOutOf100'
  | 'exitType'
  | 'completionDate'
  | 'completionTime'
>>;

export interface DuplicateStatusResult {
  publishId: string;
  studentId: string;
  count: number;
  isDuplicate: boolean;
}

interface QueryLike<T> {
  session(session: ClientSession): QueryLike<T>;
  exec(): Promise<T>;
}

interface HelperModels {
  history: {
    findOne(filter: Record<string, unknown>): QueryLike<unknown>;
  };
  statuses: {
    find(filter: Record<string, unknown>): QueryLike<IPublishHistoryStudentDocument[]>;
    create(
      documents: Record<string, unknown>[],
      options?: { session?: ClientSession },
    ): Promise<IPublishHistoryStudentDocument[]>;
    updateOne(
      filter: Record<string, unknown>,
      update: { $set: Record<string, unknown> },
      options?: { session?: ClientSession },
    ): Promise<{ matchedCount?: number; modifiedCount?: number }>;
    deleteOne(filter: Record<string, unknown>, options?: { session?: ClientSession }): Promise<{ deletedCount?: number }>;
  };
}

const defaultModels = {
  history: PublishHistoryModel,
  statuses: PublishHistoryStudentsModel,
} as unknown as HelperModels;

const mutableFields = new Set([
  'studentName',
  'schoolAdmissionNumber',
  'schoolId',
  'schoolName',
  'className',
  'section',
  'status',
  'scoreOutOf100',
  'exitType',
  'completionDate',
  'completionTime',
]);

function requiredString(value: unknown, code: PublishHistoryStudentStatusErrorCode, message: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PublishHistoryStudentStatusError(code, message);
  }
  return value.trim();
}

function normalizeIdentity(identity: PublishHistoryStudentIdentity) {
  const publishId = requiredString(
    identity?.publishId,
    'INVALID_PUBLICATION_REFERENCE',
    'A non-empty publishId is required for a student status operation.',
  );
  const studentId = typeof identity?.studentId === 'string' ? identity.studentId.trim() : '';
  const uniqueStudentId = typeof identity?.uniqueStudentId === 'string' ? identity.uniqueStudentId.trim() : '';
  const canonicalStudentId = studentId || uniqueStudentId;
  if (!canonicalStudentId) {
    throw new PublishHistoryStudentStatusError(
      'MISSING_STUDENT_IDENTITY',
      'studentId or uniqueStudentId is required for a student status operation.',
    );
  }

  const identifiers = Array.from(new Set([studentId, uniqueStudentId].filter(Boolean)));
  return { publishId, studentId: canonicalStudentId, uniqueStudentId, identifiers };
}

function identityFilter(publishId: string, identifiers: string[]) {
  return {
    publishId,
    $or: identifiers.flatMap((id) => [{ studentId: id }, { uniqueStudentId: id }]),
  };
}

async function executeQuery<T>(query: QueryLike<T>, session?: ClientSession): Promise<T> {
  return (session ? query.session(session) : query).exec();
}

async function matchingStatuses(
  models: HelperModels,
  identity: PublishHistoryStudentIdentity,
  session?: ClientSession,
): Promise<IPublishHistoryStudentDocument[]> {
  const normalized = normalizeIdentity(identity);
  return executeQuery(
    models.statuses.find(identityFilter(normalized.publishId, normalized.identifiers)),
    session,
  );
}

function exactlyOneStatus(
  records: IPublishHistoryStudentDocument[],
  publishId: string,
  studentId: string,
): IPublishHistoryStudentDocument {
  if (records.length === 0) {
    throw new PublishHistoryStudentStatusError(
      'MISSING_STATUS_RECORD',
      `No student status record exists for publication ${publishId} and student ${studentId}.`,
    );
  }
  if (records.length > 1) {
    throw new PublishHistoryStudentStatusError(
      'DUPLICATE_STATUS_RECORD',
      `Found ${records.length} student status records for publication ${publishId} and student ${studentId}.`,
    );
  }
  return records[0];
}

function assertValidParentId(value: unknown): mongoose.Types.ObjectId {
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new PublishHistoryStudentStatusError(
      'INVALID_PUBLICATION_REFERENCE',
      'publishHistoryId must be a valid PublishHistory ObjectId.',
    );
  }
  return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(String(value));
}

export function createPublishHistoryStudentStatusHelpers(models: HelperModels = defaultModels) {
  async function createStudentStatus(
    input: CreatePublishHistoryStudentStatusInput,
    session?: ClientSession,
  ): Promise<IPublishHistoryStudentDocument> {
    const publishHistoryId = assertValidParentId(input?.publishHistoryId);
    const identity = normalizeIdentity(input);
    const parentQuery = models.history.findOne({ _id: publishHistoryId, publishId: identity.publishId });
    const parent = await executeQuery(parentQuery, session);
    if (!parent) {
      throw new PublishHistoryStudentStatusError(
        'INVALID_PUBLICATION_REFERENCE',
        `Publish History ${identity.publishId} was not found for publishHistoryId ${publishHistoryId.toString()}.`,
      );
    }

    const existing = await matchingStatuses(models, identity, session);
    if (existing.length > 0) {
      throw new PublishHistoryStudentStatusError(
        'DUPLICATE_STATUS_RECORD',
        `A student status record already exists for publication ${identity.publishId} and student ${identity.studentId}.`,
      );
    }

    const document = {
      ...input,
      publishHistoryId,
      publishId: identity.publishId,
      studentId: identity.studentId,
      ...(identity.uniqueStudentId ? { uniqueStudentId: identity.uniqueStudentId } : {}),
    };
    try {
      const created = await models.statuses.create([document], session ? { session } : {});
      if (created.length !== 1) {
        throw new Error(`Expected one created status document; received ${created.length}.`);
      }
      return created[0];
    } catch (error) {
      if (error instanceof PublishHistoryStudentStatusError) throw error;
      if ((error as { code?: number })?.code === 11000) {
        throw new PublishHistoryStudentStatusError(
          'DUPLICATE_STATUS_RECORD',
          `A student status record already exists for publication ${identity.publishId} and student ${identity.studentId}.`,
          { cause: error },
        );
      }
      throw new PublishHistoryStudentStatusError(
        'CREATE_FAILED',
        `Failed to create student status for publication ${identity.publishId} and student ${identity.studentId}.`,
        { cause: error },
      );
    }
  }

  async function findStudentStatus(
    identity: PublishHistoryStudentIdentity,
    session?: ClientSession,
  ): Promise<IPublishHistoryStudentDocument> {
    const normalized = normalizeIdentity(identity);
    const records = await matchingStatuses(models, identity, session);
    return exactlyOneStatus(records, normalized.publishId, normalized.studentId);
  }

  async function detectDuplicateStudentStatuses(
    publishIdInput: string,
    studentIdInput: string,
    session?: ClientSession,
  ): Promise<DuplicateStatusResult> {
    const publishId = requiredString(
      publishIdInput,
      'INVALID_PUBLICATION_REFERENCE',
      'A non-empty publishId is required for duplicate detection.',
    );
    const studentId = requiredString(
      studentIdInput,
      'MISSING_STUDENT_IDENTITY',
      'studentId is required for duplicate detection.',
    );
    const records = await executeQuery(
      models.statuses.find({ publishId, studentId }),
      session,
    );
    return { publishId, studentId, count: records.length, isDuplicate: records.length > 1 };
  }

  async function updateStudentStatus(
    identity: PublishHistoryStudentIdentity,
    updates: PublishHistoryStudentStatusUpdate,
    session?: ClientSession,
  ): Promise<{ matchedCount: 1; modifiedCount: number; updated: true }> {
    const normalized = normalizeIdentity(identity);
    const record = exactlyOneStatus(
      await matchingStatuses(models, identity, session),
      normalized.publishId,
      normalized.studentId,
    );
    const requested = updates as Record<string, unknown>;
    const entries = Object.entries(requested || {});
    const unsupportedFields = entries.map(([key]) => key).filter((key) => !mutableFields.has(key));
    if (unsupportedFields.length > 0) {
      throw new PublishHistoryStudentStatusError(
        'UPDATE_FAILED',
        `Unsupported student status update field(s): ${unsupportedFields.join(', ')}.`,
      );
    }
    const selectedFields = Object.fromEntries(entries);
    if (Object.keys(selectedFields).length === 0) {
      throw new PublishHistoryStudentStatusError('UPDATE_FAILED', 'At least one supported student status field must be provided.');
    }

    try {
      const result = await models.statuses.updateOne(
        { _id: (record as any)._id, publishId: normalized.publishId, studentId: (record as any).studentId },
        { $set: selectedFields },
        session ? { session } : {},
      );
      if (result.matchedCount !== 1) {
        throw new Error(`Expected one matching status document; matched ${result.matchedCount ?? 0}.`);
      }
      return { matchedCount: 1, modifiedCount: result.modifiedCount ?? 0, updated: true };
    } catch (error) {
      if (error instanceof PublishHistoryStudentStatusError) throw error;
      throw new PublishHistoryStudentStatusError(
        'UPDATE_FAILED',
        `Failed to update student status for publication ${normalized.publishId} and student ${normalized.studentId}.`,
        { cause: error },
      );
    }
  }

  async function deleteStudentStatus(
    identity: PublishHistoryStudentIdentity,
    session?: ClientSession,
  ): Promise<{ deletedCount: 1; deleted: true }> {
    const normalized = normalizeIdentity(identity);
    const record = exactlyOneStatus(
      await matchingStatuses(models, identity, session),
      normalized.publishId,
      normalized.studentId,
    );
    try {
      const result = await models.statuses.deleteOne({
        _id: (record as any)._id,
        publishId: normalized.publishId,
        studentId: (record as any).studentId,
      }, session ? { session } : {});
      if (result.deletedCount !== 1) {
        throw new Error(`Expected one deleted status document; deleted ${result.deletedCount ?? 0}.`);
      }
      return { deletedCount: 1, deleted: true };
    } catch (error) {
      if (error instanceof PublishHistoryStudentStatusError) throw error;
      throw new PublishHistoryStudentStatusError(
        'DELETE_FAILED',
        `Failed to delete student status for publication ${normalized.publishId} and student ${normalized.studentId}.`,
        { cause: error },
      );
    }
  }

  return {
    createStudentStatus,
    findStudentStatus,
    detectDuplicateStudentStatuses,
    updateStudentStatus,
    deleteStudentStatus,
  };
}

const defaultHelpers = createPublishHistoryStudentStatusHelpers();

export const createStudentStatus = defaultHelpers.createStudentStatus;
export const findStudentStatus = defaultHelpers.findStudentStatus;
export const detectDuplicateStudentStatuses = defaultHelpers.detectDuplicateStudentStatuses;
export const updateStudentStatus = defaultHelpers.updateStudentStatus;
export const deleteStudentStatus = defaultHelpers.deleteStudentStatus;
