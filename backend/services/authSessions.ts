import crypto from 'crypto';
import mongoose from 'mongoose';
import type { ClientSession } from 'mongoose';
import { AuthSessionModel } from '../../database/models.ts';

export class AuthSessionStoreUnavailableError extends Error {
  constructor() {
    super('Authentication session state is temporarily unavailable. Please try again shortly.');
    this.name = 'AuthSessionStoreUnavailableError';
  }
}

export function generateAuthSessionId(): string {
  return crypto.randomUUID();
}

function requireMongoConnection(): void {
  if (mongoose.connection.readyState !== 1) {
    throw new AuthSessionStoreUnavailableError();
  }
}

export async function createAuthSession(input: {
  sid: string;
  userId: string;
  currentRefreshJti: string;
  tokenVersion: number;
  expiresAt: Date;
}, session?: ClientSession): Promise<void> {
  requireMongoConnection();
  try {
    if (session) await AuthSessionModel.create([input], { session });
    else await AuthSessionModel.create(input);
  } catch (error) {
    if (session) throw error;
    throw new AuthSessionStoreUnavailableError();
  }
}

export async function isAuthSessionActive(
  sid: string,
  userId: string,
  tokenVersion: number
): Promise<boolean> {
  requireMongoConnection();
  try {
    const session = await AuthSessionModel.findOne({
      sid,
      userId,
      tokenVersion,
      expiresAt: { $gt: new Date() },
    }).select('_id').lean();
    return Boolean(session);
  } catch {
    throw new AuthSessionStoreUnavailableError();
  }
}

export async function rotateAuthSession(input: {
  sid: string;
  userId: string;
  tokenVersion: number;
  currentRefreshJti: string;
  nextRefreshJti: string;
  expiresAt: Date;
}): Promise<boolean> {
  requireMongoConnection();
  try {
    const updated = await AuthSessionModel.findOneAndUpdate(
      {
        sid: input.sid,
        userId: input.userId,
        tokenVersion: input.tokenVersion,
        currentRefreshJti: input.currentRefreshJti,
        expiresAt: { $gt: new Date() },
      },
      {
        $set: {
          currentRefreshJti: input.nextRefreshJti,
          expiresAt: input.expiresAt,
        },
      },
      { new: false }
    );
    return Boolean(updated);
  } catch {
    throw new AuthSessionStoreUnavailableError();
  }
}

export async function revokeAuthSession(sid: string, userId: string): Promise<void> {
  requireMongoConnection();
  try {
    // An already-absent session is safely revoked; a successful database response
    // is sufficient to confirm that no active session document remains.
    await AuthSessionModel.deleteOne({ sid, userId });
  } catch {
    throw new AuthSessionStoreUnavailableError();
  }
}
