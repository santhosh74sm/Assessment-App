import type { ClientSession } from 'mongoose';
import {
  FirstAdminSetupStateModel,
  UserModel,
} from '../../database/models.ts';

const MAX_TRANSACTION_ATTEMPTS = 3;
const MAX_COMMIT_ATTEMPTS = 3;

export type FirstAdminBootstrapResult =
  | { status: 'created'; user: any }
  | { status: 'already-completed' };

export class FirstAdminBootstrapError extends Error {
  constructor(
    public readonly code: 'SETUP_STATE_MISSING' | 'SETUP_ALREADY_COMPLETED' | 'BOOTSTRAP_UNAVAILABLE',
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

interface BootstrapDependencies {
  startSession: () => Promise<ClientSession>;
  setupStateModel: typeof FirstAdminSetupStateModel;
  userModel: typeof UserModel;
}

export async function initializeFirstAdminSetupState(
  model: typeof FirstAdminSetupStateModel = FirstAdminSetupStateModel,
): Promise<void> {
  try {
    await model.updateOne(
      { _id: 'first-admin' },
      { $setOnInsert: { status: 'uninitialized' } },
      { upsert: true },
    ).exec();
  } catch (error: any) {
    // Concurrent provisioners can race on the singleton's built-in unique _id index.
    if (error?.code !== 11000) throw error;
    const state = await model.findById('first-admin').lean().exec();
    if (!state) throw new Error('First-admin setup-state initialization failed.');
  }
}

const defaultDependencies: BootstrapDependencies = {
  startSession: () => FirstAdminSetupStateModel.db.startSession(),
  setupStateModel: FirstAdminSetupStateModel,
  userModel: UserModel,
};

function hasErrorLabel(error: any, label: string): boolean {
  return typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel(label);
}

function isUnsupportedTransactionError(error: any): boolean {
  return [20, 303].includes(Number(error?.code)) ||
    /transaction numbers are only allowed|transactions are not supported|replica set member or mongos/i
      .test(String(error?.message || ''));
}

async function readSetupState(model: typeof FirstAdminSetupStateModel): Promise<any> {
  return model.findById('first-admin').readConcern('majority').lean().exec();
}

function isValidCompletedSetupState(state: any): boolean {
  return state?._id === 'first-admin' &&
    state.status === 'completed' &&
    state.completedAt instanceof Date && Number.isFinite(state.completedAt.getTime()) &&
    /^[a-f\d]{24}$/i.test(String(state.initialAdminId ?? ''));
}

/** Explicit provisioning is idempotent only after majority-read confirmation of valid completion. */
export async function provisionFirstSuperAdmin(
  input: FirstAdminBootstrapInput,
  overrides: Partial<BootstrapDependencies> = {},
): Promise<FirstAdminBootstrapResult> {
  const setupStateModel = overrides.setupStateModel ?? FirstAdminSetupStateModel;
  await initializeFirstAdminSetupState(setupStateModel);

  try {
    return await bootstrapFirstSuperAdmin(input, overrides);
  } catch (error: any) {
    if (!(error instanceof FirstAdminBootstrapError) || error.code !== 'SETUP_ALREADY_COMPLETED') {
      throw error;
    }

    const completedState = await readSetupState(setupStateModel);
    if (isValidCompletedSetupState(completedState)) {
      return { status: 'already-completed' };
    }
    throw error;
  }
}

/** Claim and create the first administrator in one bounded, cross-process transaction. */
export async function bootstrapFirstSuperAdmin(
  input: FirstAdminBootstrapInput,
  overrides: Partial<BootstrapDependencies> = {},
): Promise<FirstAdminBootstrapResult> {
  const deps = { ...defaultDependencies, ...overrides };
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
        const state = await deps.setupStateModel.findById('first-admin').session(session).lean().exec();
        if (!state) {
          throw new FirstAdminBootstrapError(
            'SETUP_STATE_MISSING',
            'Initial setup is unavailable. Please contact an administrator.',
          );
        }
        if (state.status === 'completed') {
          throw new FirstAdminBootstrapError(
            'SETUP_ALREADY_COMPLETED',
            'Initial setup has already been completed.',
          );
        }
        if (state.status !== 'uninitialized') {
          throw new FirstAdminBootstrapError(
            'BOOTSTRAP_UNAVAILABLE',
            'Initial setup state is invalid. Please contact an administrator.',
          );
        }

        const existingUser = await deps.userModel.findOne().session(session).select('_id').lean().exec();
        if (existingUser) {
          await deps.setupStateModel.updateOne(
            { _id: 'first-admin', status: 'uninitialized' },
            { $set: { status: 'completed', completedAt: new Date(), initialAdminId: existingUser._id } },
            { session },
          ).exec();
          await session.commitTransaction();
          committed = true;
          return { status: 'already-completed' };
        }

        const claim = await deps.setupStateModel.updateOne(
          { _id: 'first-admin', status: 'uninitialized' },
          { $set: { status: 'completed', completedAt: new Date(), initialAdminId: userId } },
          { session },
        ).exec();
        if (claim.modifiedCount !== 1) {
          throw new FirstAdminBootstrapError(
            'SETUP_ALREADY_COMPLETED',
            'Initial setup has already been completed.',
          );
        }

        const [user] = await deps.userModel.create([{
          _id: userId,
          username: input.username,
          role: 'super_admin',
          passwordHash: input.passwordHash,
          mustChangePassword: input.mustChangePassword ?? false,
        }], { session });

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
              if (stateAfterAmbiguousCommit?.status === 'completed') {
                throw new FirstAdminBootstrapError(
                  'SETUP_ALREADY_COMPLETED',
                  'Initial setup has already been completed.',
                );
              }
              throw new FirstAdminBootstrapError(
                'BOOTSTRAP_UNAVAILABLE',
                'Unable to confirm initial setup. Please try again shortly.',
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
            'Initial setup is busy. Please try again shortly.',
          );
        } else {
          throw error;
        }
      }
      if (!shouldRetry) break;
    }

    throw new FirstAdminBootstrapError(
      'BOOTSTRAP_UNAVAILABLE',
      'Initial setup is temporarily unavailable. Please try again shortly.',
    );
  } finally {
    if (!committed && session.inTransaction()) await session.abortTransaction().catch(() => undefined);
    await session.endSession();
  }
}
