import type { ClientSession, Connection } from 'mongoose';
import mongoose from 'mongoose';
import {
  AuthSessionModel,
  FirstAdminSetupStateModel,
  UserModel,
} from '../../database/models.ts';

const MAX_TRANSACTION_ATTEMPTS = 3;
const MAX_COMMIT_ATTEMPTS = 3;
const USERNAME_MAX_LENGTH = 64;
const SINGLETON_ID = 'first-admin';

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export type FirstAdminBootstrapResult =
  | { status: 'created'; user: any }
  | { status: 'already-exists' };

export type FirstAdminBootstrapErrorCode =
  | 'SETUP_STATE_MISSING'
  | 'BOOTSTRAP_UNAVAILABLE'
  | 'INVALID_USERNAME'
  | 'USERNAME_TAKEN';

export class FirstAdminBootstrapError extends Error {
  constructor(
    public readonly code: FirstAdminBootstrapErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'FirstAdminBootstrapError';
  }
}

export interface FirstAdminBootstrapInput {
  username: string;
  passwordHash: string;
  mustChangePassword?: boolean;
}

export interface UsernameValidationResult {
  valid: boolean;
  username: string;
  error?: string;
}

export interface BootstrapDependencies {
  startSession: () => Promise<ClientSession>;
  setupStateModel: typeof FirstAdminSetupStateModel;
  userModel: typeof UserModel;
  authSessionModel?: typeof AuthSessionModel;
}

const defaultDependencies: BootstrapDependencies = {
  startSession: () => FirstAdminSetupStateModel.db.startSession(),
  setupStateModel: FirstAdminSetupStateModel,
  userModel: UserModel,
  authSessionModel: AuthSessionModel,
};

/** Obtain the actual connected database name from the active connection. */
export function getConnectedDatabaseName(connection: Connection = mongoose.connection): string {
  if (!connection || connection.readyState !== 1) {
    throw new FirstAdminBootstrapError(
      'BOOTSTRAP_UNAVAILABLE',
      'Database connection is not active.',
    );
  }
  const actualName = (connection.db?.databaseName || connection.name || '').trim();
  if (!actualName) {
    throw new FirstAdminBootstrapError(
      'BOOTSTRAP_UNAVAILABLE',
      'Connected database name could not be determined.',
    );
  }
  return actualName;
}

/** Validate a Super Admin username using the application's trimmed non-empty rules. */
export function validateSuperAdminUsername(raw: unknown): UsernameValidationResult {
  if (typeof raw !== 'string') {
    return { valid: false, username: '', error: 'Username is required.' };
  }
  const username = raw.trim();
  if (!username) {
    return { valid: false, username: '', error: 'Username is required.' };
  }
  if (username.length > USERNAME_MAX_LENGTH) {
    return {
      valid: false,
      username: '',
      error: `Username must be at most ${USERNAME_MAX_LENGTH} characters long.`,
    };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(username)) {
    return {
      valid: false,
      username: '',
      error: 'Username must not contain spaces or control characters.',
    };
  }
  return { valid: true, username };
}

function buildCaseInsensitiveIdentityFilter(username: string): Record<string, unknown> {
  const escaped = escapeRegExp(username);
  const matcher = new RegExp(`^${escaped}$`, 'i');
  return {
    $or: [
      { username: { $regex: matcher } },
      { uniqueStudentId: { $regex: matcher } },
    ],
  };
}

/** Check Super Admin existence strictly by role on the active connection. */
export async function hasSuperAdmin(
  userModel: Pick<typeof UserModel, 'findOne'> = UserModel,
  session?: ClientSession,
): Promise<boolean> {
  let query = userModel.findOne({ role: 'super_admin' });
  if (session) query = query.session(session);
  const existing = await query.select('_id').lean().exec();
  return Boolean(existing);
}

/** Check case-insensitive username uniqueness across both username and uniqueStudentId. */
export async function isUsernameTaken(
  username: string,
  userModel: Pick<typeof UserModel, 'findOne'> = UserModel,
  session?: ClientSession,
): Promise<boolean> {
  let query = userModel.findOne(buildCaseInsensitiveIdentityFilter(username));
  if (session) query = query.session(session);
  const existing = await query.select('_id').lean().exec();
  return Boolean(existing);
}

export async function initializeFirstAdminSetupState(
  model: typeof FirstAdminSetupStateModel = FirstAdminSetupStateModel,
): Promise<void> {
  try {
    await model.updateOne(
      { _id: SINGLETON_ID },
      { $setOnInsert: { status: 'uninitialized' } },
      { upsert: true },
    ).exec();
  } catch (error: any) {
    // Concurrent startups can race on the singleton's built-in unique _id index.
    if (error?.code !== 11000) throw error;
    const state = await model.findById(SINGLETON_ID).lean().exec();
    if (!state) throw new Error('First-admin setup-state initialization failed.');
  }
}

function hasErrorLabel(error: any, label: string): boolean {
  return typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel(label);
}

function createTransientConflictError(message: string): Error & { hasErrorLabel: (label: string) => boolean } {
  const err = new Error(message) as Error & { hasErrorLabel: (label: string) => boolean };
  err.hasErrorLabel = (label: string) => label === 'TransientTransactionError';
  return err;
}

function isUnsupportedTransactionError(error: any): boolean {
  return [20, 303].includes(Number(error?.code)) ||
    /transaction numbers are only allowed|transactions are not supported|replica set member or mongos/i
      .test(String(error?.message || ''));
}

async function readSetupState(model: typeof FirstAdminSetupStateModel): Promise<any> {
  return model.findById(SINGLETON_ID).readConcern('majority').lean().exec();
}

function buildClaimFilter(state: any): Record<string, unknown> {
  if (state.status === 'uninitialized') {
    return { _id: SINGLETON_ID, status: 'uninitialized' };
  }
  // When no Super Admin exists but a prior setup state says 'completed', match the exact
  // observed snapshot fields so concurrent initializers serialize on this singleton document.
  const filter: Record<string, unknown> = { _id: SINGLETON_ID, status: 'completed' };
  filter.completedAt = state.completedAt !== undefined ? state.completedAt : { $exists: false };
  filter.initialAdminId = state.initialAdminId !== undefined ? state.initialAdminId : { $exists: false };
  return filter;
}

/**
 * Reusable transactional Super Admin provisioning operation.
 * Ensures the singleton setup state exists, rechecks Super Admin existence by role
 * inside a snapshot transaction, handles stale completed bootstrap state safely when
 * zero Super Admins exist, enforces case-insensitive username uniqueness, and prevents
 * concurrent startups from creating duplicate initial Super Admin accounts.
 */
export async function provisionInitialSuperAdmin(
  input: FirstAdminBootstrapInput,
  overrides: Partial<BootstrapDependencies> = {},
): Promise<FirstAdminBootstrapResult> {
  const usernameCheck = validateSuperAdminUsername(input.username);
  if (!usernameCheck.valid) {
    throw new FirstAdminBootstrapError('INVALID_USERNAME', usernameCheck.error || 'Username is invalid.');
  }
  if (!input.passwordHash || typeof input.passwordHash !== 'string') {
    throw new FirstAdminBootstrapError('BOOTSTRAP_UNAVAILABLE', 'A valid password hash is required.');
  }

  const deps: BootstrapDependencies = { ...defaultDependencies, ...overrides };
  await initializeFirstAdminSetupState(deps.setupStateModel);

  const userId = new deps.userModel.base.Types.ObjectId();
  let session: ClientSession;
  try {
    session = await deps.startSession();
  } catch (error: any) {
    if (isUnsupportedTransactionError(error)) {
      throw new FirstAdminBootstrapError(
        'BOOTSTRAP_UNAVAILABLE',
        'Initial setup requires database transaction support.',
      );
    }
    throw error;
  }

  let committed = false;
  try {
    for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
      let shouldRetry = false;
      session.startTransaction({
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary',
      });

      try {
        // Recheck Super Admin existence strictly by role inside the transaction.
        // Never modify existing accounts or sessions when a Super Admin already exists.
        const superAdminExists = await hasSuperAdmin(deps.userModel, session);
        if (superAdminExists) {
          await session.abortTransaction().catch(() => undefined);
          return { status: 'already-exists' };
        }

        const state = await deps.setupStateModel.findById(SINGLETON_ID).session(session).lean().exec();
        if (!state) {
          throw new FirstAdminBootstrapError(
            'SETUP_STATE_MISSING',
            'Initial setup state is missing.',
          );
        }
        if (state.status !== 'uninitialized' && state.status !== 'completed') {
          throw new FirstAdminBootstrapError(
            'BOOTSTRAP_UNAVAILABLE',
            'Initial setup state is inconsistent or invalid.',
          );
        }

        // Verify username is unique (case-insensitive) against both username and uniqueStudentId.
        const duplicateUsername = await isUsernameTaken(usernameCheck.username, deps.userModel, session);
        if (duplicateUsername) {
          throw new FirstAdminBootstrapError(
            'USERNAME_TAKEN',
            'Username already exists. Please choose a different username.',
          );
        }

        // Ensure no pre-existing session record references the freshly generated user ID.
        if (deps.authSessionModel) {
          const conflictingSession = await deps.authSessionModel
            .findOne({ userId: String(userId) })
            .session(session)
            .select('_id')
            .lean()
            .exec();
          if (conflictingSession) {
            throw new FirstAdminBootstrapError(
              'BOOTSTRAP_UNAVAILABLE',
              'Unable to allocate an isolated account identifier.',
            );
          }
        }

        const claim = await deps.setupStateModel.updateOne(
          buildClaimFilter(state),
          { $set: { status: 'completed', completedAt: new Date(), initialAdminId: userId } },
          { session },
        ).exec();
        if (claim.modifiedCount !== 1) {
          throw createTransientConflictError('Initial setup state changed concurrently.');
        }

        let user: any;
        try {
          [user] = await deps.userModel.create([{
            _id: userId,
            username: usernameCheck.username,
            role: 'super_admin',
            passwordHash: input.passwordHash,
            mustChangePassword: input.mustChangePassword ?? false,
            tokenVersion: 0,
          }], { session });
        } catch (createError: any) {
          if (createError?.code === 11000) {
            throw new FirstAdminBootstrapError(
              'USERNAME_TAKEN',
              'Username already exists. Please choose a different username.',
            );
          }
          throw createError;
        }

        for (let commitAttempt = 1; ; commitAttempt += 1) {
          try {
            await session.commitTransaction();
            committed = true;
            return { status: 'created', user };
          } catch (error: any) {
            if (hasErrorLabel(error, 'UnknownTransactionCommitResult') && commitAttempt < MAX_COMMIT_ATTEMPTS) {
              continue;
            }
            if (hasErrorLabel(error, 'UnknownTransactionCommitResult')) {
              const stateAfterAmbiguousCommit = await readSetupState(deps.setupStateModel);
              if (stateAfterAmbiguousCommit?.status === 'completed' &&
                  String(stateAfterAmbiguousCommit.initialAdminId) === String(userId)) {
                committed = true;
                return { status: 'created', user };
              }
              const confirmedSuperAdmin = await deps.userModel
                .findOne({ role: 'super_admin' })
                .readConcern('majority')
                .select('_id')
                .lean()
                .exec();
              if (confirmedSuperAdmin) {
                return { status: 'already-exists' };
              }
              throw new FirstAdminBootstrapError(
                'BOOTSTRAP_UNAVAILABLE',
                'Unable to confirm initial Super Admin creation.',
              );
            }
            throw error;
          }
        }
      } catch (error: any) {
        if (session.inTransaction()) await session.abortTransaction().catch(() => undefined);
        if (error instanceof FirstAdminBootstrapError) throw error;
        if (isUnsupportedTransactionError(error)) {
          throw new FirstAdminBootstrapError(
            'BOOTSTRAP_UNAVAILABLE',
            'Initial setup requires database transaction support.',
          );
        }
        if (hasErrorLabel(error, 'TransientTransactionError') && attempt < MAX_TRANSACTION_ATTEMPTS) {
          shouldRetry = true;
        } else if (hasErrorLabel(error, 'TransientTransactionError')) {
          throw new FirstAdminBootstrapError(
            'BOOTSTRAP_UNAVAILABLE',
            'Concurrent initialization conflict could not be resolved. Please try again.',
          );
        } else {
          throw error;
        }
      }
      if (!shouldRetry) break;
    }

    throw new FirstAdminBootstrapError(
      'BOOTSTRAP_UNAVAILABLE',
      'Initial setup is temporarily unavailable. Please try again.',
    );
  } finally {
    if (!committed && session.inTransaction()) await session.abortTransaction().catch(() => undefined);
    await session.endSession();
  }
}
