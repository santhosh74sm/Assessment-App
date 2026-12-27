import express from 'express';
import type { Request, Response } from 'express';
import type { AuthUserPayload } from '../middleware/auth.ts';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { sharedStore } from '../services/sharedStore.ts';
import type { LoginReservation } from '../services/sharedStore.ts';
import { AuthSessionModel, UserModel } from '../../database/models.ts';
import { canonicalStudentProfile } from './studentProfile.ts';
import { internalHttpError } from '../errors/httpError.ts';
import {
  exceedsPasswordByteLimit,
  PASSWORD_MAX_BYTES_ERROR,
  validatePassword,
} from '../../shared/passwordPolicy.ts';
import { hashPassword } from '../services/passwordService.ts';
import {
  generateAccessToken,
  generateRefreshToken,
  generateCsrfToken,
  setAuthCookies,
  clearAuthCookies,
  parseCookies,
  authenticate,
  AUTH_COOKIE_NAMES,
  getJwtSecret,
} from '../middleware/auth.ts';
import {
  AuthSessionStoreUnavailableError,
  createAuthSession,
  generateAuthSessionId,
  revokeAuthSession,
  rotateAuthSession,
} from '../services/authSessions.ts';

interface AuthenticationRouteDependencies {
  parseJson1MiB: express.RequestHandler;
  loginRateLimiter: express.RequestHandler;
  refreshRateLimiter: express.RequestHandler;
  forgotPasswordRateLimiter: express.RequestHandler;
  escapeRegExp: (value: string) => string;
}

const DUMMY_PASSWORD_HASH = '$2b$10$zj/x5FigGqyYVH5xBHEsMO/BpaeIXdnb5mXeSWCL4NihB.m5bA99q';

class PasswordChangeRejected extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createAuthenticationRouter({
  parseJson1MiB,
  loginRateLimiter,
  refreshRateLimiter,
  forgotPasswordRateLimiter,
  escapeRegExp,
}: AuthenticationRouteDependencies) {
  const router = express.Router();
  const privacyKey = (value: string) => crypto.createHmac('sha256', getJwtSecret()).update(`login-rate-v1:${value}`).digest('hex');
  const limitResponse = (res: Response, seconds: number) => {
    const retryAfterSeconds = Math.max(1, seconds);
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({ error: `Too many login attempts. Please retry in ${retryAfterSeconds} seconds.`, retryAfterSeconds });
  };
// ==========================================
// 1. AUTHENTICATION & PASSWORD MANAGEMENT
// ==========================================

function shouldEnforceSecureCookie(req: Request): boolean {
  if (process.env.NODE_ENV !== 'production') return false;
  const host = req.headers.host || '';
  const isLocal = host.includes('localhost') || host.includes('127.0.0.1');
  if (isLocal && !req.secure && req.headers['x-forwarded-proto'] !== 'https') {
    return false;
  }
  return true;
}

// Login (Super Admin and Student)
// SEC-HIGH-04: Rate limiting on login attempts
// SEC-HIGH-02: Safe regex escaping to prevent ReDoS
// SEC-INFO-01: Removed /tmp/auth.log credential logging
router.post('/auth/login', loginRateLimiter, parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      error: 'Authentication service is temporarily unavailable. Database connection is not ready. Please try again shortly.',
      isConnected: false,
    });
  }

  let reservation: LoginReservation | null = null;
  let pendingOutcome: 'failure' | 'release' = 'release';
  try {
    const { username, password } = req.body;

    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    const trimmedUsername = username.trim();
    if (!trimmedUsername) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    // Reject inputs exceeding bcrypt's 72-byte limit explicitly instead of truncating.
    // Minimum-length creation rules are intentionally not applied to login verification.
    if (exceedsPasswordByteLimit(password)) {
      return res.status(400).json({ error: PASSWORD_MAX_BYTES_ERROR });
    }

    // SEC-HIGH-02: Safely escape user-controlled regex pattern
    const escapedUsername = escapeRegExp(trimmedUsername);

    // Case-insensitive lookup for username or uniqueStudentId
    const user = await UserModel.findOne({
      $or: [
        { username: { $regex: new RegExp(`^${escapedUsername}$`, 'i') } },
        { uniqueStudentId: { $regex: new RegExp(`^${escapedUsername}$`, 'i') } },
      ],
    });

    // Resolve both username and Student ID to the same account bucket. Unknown names
    // use a keyed digest so Redis keys never expose submitted identifiers.
    const accountKey = privacyKey(user?._id ? `account:${user._id}` : `unknown:${trimmedUsername.toLowerCase()}`);
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const pairKey = `login_failed_pair:${accountKey}:${privacyKey(`ip:${clientIp}`)}`;
    const globalKey = `login_failed_account:${accountKey}`;
    const admission = await sharedStore.reserveLoginAttempt(globalKey, pairKey, crypto.randomUUID());
    if (!admission.allowed) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return limitResponse(res, admission.retryAfterSeconds);
    }
    reservation = admission.reservation;
    const invalidCredentials = async () => {
      pendingOutcome = 'failure';
      const result = await sharedStore.finalizeLoginAttempt(reservation!, 'failure');
      reservation = null;
      if (!result.finalized) throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE');
      if (result.pairCount >= 6) return limitResponse(res, result.retryAfterSeconds);
      return res.status(401).json({ error: 'Username or password is incorrect.' });
    };

    if (!user || !user.passwordHash || typeof user.passwordHash !== 'string') {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return invalidCredentials();
    }
    if (user.role !== 'super_admin' && user.role !== 'student') {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return invalidCredentials();
    }

    // SEC-04: Asynchronous non-blocking password comparison.
    // Verify the exact password value without trimming or applying creation-time minimum length.
    let isMatch = false;
    try {
      isMatch = await bcrypt.compare(password, user.passwordHash);
    } catch (bcryptErr: any) {
      return next(internalHttpError('Authentication could not be completed.', 'PASSWORD_VERIFY_FAILED', bcryptErr));
    }

    if (!isMatch) {
      return invalidCredentials();
    }

    // Reconcile before issuing any session or cookie. An uncertain or expired
    // reservation fails closed, even if the password comparison succeeded.
    const released = await sharedStore.finalizeLoginAttempt(reservation, 'release');
    reservation = null;
    if (!released.finalized) throw new Error('LOGIN_SECURITY_STORE_UNAVAILABLE');

    const userPayload = {
      userId: user._id.toString(),
      sid: generateAuthSessionId(),
      username: user.username,
      role: user.role,
      schoolId: user.schoolId,
      schoolName: user.schoolName,
      studentId: user.uniqueStudentId,
      tokenVersion: user.tokenVersion ?? 0,
    };

    const { token: accessToken } = generateAccessToken(userPayload);
    const refresh = generateRefreshToken(userPayload);
    await createAuthSession({
      sid: userPayload.sid,
      userId: userPayload.userId,
      currentRefreshJti: refresh.jti,
      tokenVersion: userPayload.tokenVersion ?? 0,
      expiresAt: refresh.expiresAt,
    });
    const { token: refreshToken } = refresh;
    const csrfToken = generateCsrfToken();

    setAuthCookies(res, accessToken, refreshToken, csrfToken, shouldEnforceSecureCookie(req));

    res.setHeader('Cache-Control', 'private, no-store');

    return res.json({
      token: accessToken,
      csrfToken,
      user: {
        id: user._id.toString(),
        username: user.username,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
        schoolId: user.schoolId,
        schoolName: user.schoolName,
        studentName: user.studentName,
        className: user.className,
        section: user.section,
        schoolAdmissionNumber: user.schoolAdmissionNumber,
        uniqueStudentId: user.uniqueStudentId,
        ...(user.role === 'student' ? { studentProfile: canonicalStudentProfile(user.studentProfile) } : {}),
      },
    });
  } catch (err: any) {
    let cleanupFailed = false;
    if (reservation) {
      try { await sharedStore.finalizeLoginAttempt(reservation, pendingOutcome); } catch (_) { cleanupFailed = true; /* Reservation expires after two minutes. */ }
      reservation = null;
    }
    if (cleanupFailed || err?.message === 'LOGIN_SECURITY_STORE_UNAVAILABLE') {
      return res.status(503).json({ error: 'Authentication service is temporarily unavailable. Please try again shortly.' });
    }
    if (err instanceof AuthSessionStoreUnavailableError) {
      return res.status(503).json({
        error: 'Authentication session service is temporarily unavailable. Please try again shortly.',
        isConnected: false,
      });
    }
    if (
      err?.name === 'MongooseError' ||
      err?.name === 'MongoNetworkError' ||
      err?.name === 'MongoServerSelectionError' ||
      (typeof err?.message === 'string' &&
        (err.message.includes('bufferCommands = false') ||
         err.message.includes('buffering timed out') ||
         err.message.includes('not connected') ||
         err.message.includes('ECONNREFUSED') ||
         err.message.includes('ETIMEDOUT')))
    ) {
      return res.status(503).json({
        error: 'Authentication service is temporarily unavailable. Database connection is not ready. Please try again shortly.',
        isConnected: false,
      });
    }

    return next(internalHttpError('Username or password is incorrect.', 'AUTH_LOGIN_FAILED', err));
  }
});

// SEC-05: Refresh Access Token & Rotate Refresh Token with Replay Protection
router.post('/auth/refresh', refreshRateLimiter, parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    if (!req.cookies) {
      req.cookies = parseCookies(req.headers.cookie);
    }

    const refreshToken = req.cookies?.[AUTH_COOKIE_NAMES.REFRESH_TOKEN] || req.body?.refreshToken;
    if (!refreshToken || typeof refreshToken !== 'string') {
      return res.status(401).json({ error: 'Refresh token missing. Please sign in again.' });
    }

    // Verify token signature & expiry
    let decoded: (jwt.JwtPayload & AuthUserPayload) | null = null;
    try {
      const verified = jwt.verify(refreshToken, getJwtSecret());
      if (verified && typeof verified === 'object') {
        decoded = verified as jwt.JwtPayload & AuthUserPayload;
      }
    } catch (err: unknown) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Refresh token expired or invalid. Please sign in again.' });
    }

    if (!decoded || decoded.type !== 'refresh' || !decoded.jti || !decoded.sid || !decoded.userId) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Invalid refresh token format.' });
    }

    // Find user to verify account is still active and valid
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        error: 'Database service is temporarily unavailable. Please try again shortly.',
        isConnected: false,
      });
    }
    const user = await UserModel.findById(decoded.userId);
    if (!user) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'User account not found.' });
    }
    if (user.role !== 'super_admin' && user.role !== 'student') {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Session is no longer supported. Please sign in again.' });
    }

    // AUD-HIGH-02: Invalidate refresh if user's tokenVersion changed (password change/reset)
    const tokenVersion = decoded.tokenVersion ?? 0;
    const currentVersion = user.tokenVersion ?? 0;
    if (tokenVersion !== currentVersion) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Session invalidated due to password change or reset. Please sign in again.' });
    }

    // Atomically advance the active session from the presented refresh JTI.
    const userPayload = {
      userId: user._id.toString(),
      sid: decoded.sid,
      username: user.username,
      role: user.role,
      schoolId: user.schoolId,
      schoolName: user.schoolName,
      studentId: user.uniqueStudentId,
      tokenVersion: currentVersion,
    };

    const { token: newAccessToken } = generateAccessToken(userPayload);
    const nextRefresh = generateRefreshToken(userPayload);
    const rotationSucceeded = await rotateAuthSession({
      sid: decoded.sid,
      userId: user._id.toString(),
      tokenVersion: currentVersion,
      currentRefreshJti: decoded.jti,
      nextRefreshJti: nextRefresh.jti,
      expiresAt: nextRefresh.expiresAt,
    });
    if (!rotationSucceeded) {
      console.warn(JSON.stringify({ timestamp: new Date().toISOString(), event: 'refresh_token_replay_detected', requestId: (req as Request & { requestId?: string }).requestId }));
      return res.status(401).json({ error: 'Refresh token has already been used or revoked. Please sign in again.' });
    }

    const { token: newRefreshToken } = nextRefresh;
    const newCsrfToken = generateCsrfToken();

    setAuthCookies(res, newAccessToken, newRefreshToken, newCsrfToken, shouldEnforceSecureCookie(req));

    res.setHeader('Cache-Control', 'private, no-store');

    return res.json({
      success: true,
      token: newAccessToken,
      csrfToken: newCsrfToken,
      user: {
        id: user._id.toString(),
        username: user.username,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
        schoolId: user.schoolId,
        schoolName: user.schoolName,
        studentName: user.studentName,
        className: user.className,
        section: user.section,
        schoolAdmissionNumber: user.schoolAdmissionNumber,
        uniqueStudentId: user.uniqueStudentId,
        ...(user.role === 'student' ? { studentProfile: canonicalStudentProfile(user.studentProfile) } : {}),
      },
    });
  } catch (err: any) {
    if (err instanceof AuthSessionStoreUnavailableError) {
      return res.status(503).json({
        error: 'Authentication session service is temporarily unavailable. Please try again shortly.',
        code: 'AUTH_SESSION_UNAVAILABLE',
      });
    }
    clearAuthCookies(res);
    return next(internalHttpError('Failed to refresh authentication session.', 'AUTH_REFRESH_FAILED', err));
  }
});

// SEC-MED-04 & SEC-05: User Logout & Token Revocation
router.post('/auth/logout', async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    if (!req.cookies) req.cookies = parseCookies(req.headers.cookie);
    const accessCookie = req.cookies[AUTH_COOKIE_NAMES.ACCESS_TOKEN];
    const refreshCookie = req.cookies[AUTH_COOKIE_NAMES.REFRESH_TOKEN];
    if (accessCookie || refreshCookie) {
      const csrfCookie = req.cookies[AUTH_COOKIE_NAMES.CSRF_TOKEN];
      const csrfHeader = req.headers['x-csrf-token'] || req.headers['x-xsrf-token'];
      if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
        return res.status(403).json({ error: 'CSRF token missing or invalid' });
      }
    }
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
    const verifySession = (token: string | undefined, type: 'access' | 'refresh') => {
      if (!token) return null;
      try {
        const payload = jwt.verify(token, getJwtSecret(), { ignoreExpiration: true }) as AuthUserPayload;
        return payload.type === type && typeof payload.sid === 'string' && typeof payload.userId === 'string'
          ? { sid: payload.sid, userId: payload.userId } : null;
      } catch { return null; }
    };
    const cookieAccess = verifySession(accessCookie, 'access');
    const bearerAccess = verifySession(bearer, 'access');
    const access = cookieAccess || bearerAccess;
    const refresh = verifySession(refreshCookie, 'refresh');
    const sessions = [cookieAccess, bearerAccess, refresh].filter((value): value is { sid: string; userId: string } => value !== null);
    if (sessions.some((value) => value.sid !== sessions[0].sid || value.userId !== sessions[0].userId)) {
      return res.status(409).json({ error: 'Authentication cookies belong to different sessions. Please sign in again.' });
    }
    const session = refresh || access;
    if (session) await revokeAuthSession(session.sid, session.userId);
    clearAuthCookies(res, shouldEnforceSecureCookie(req));
    return res.json({ success: true, message: 'Logged out successfully' });
  } catch (err: any) {
    if (err instanceof AuthSessionStoreUnavailableError) {
      return res.status(503).json({ error: 'Unable to confirm logout. Please try again shortly.', code: 'AUTH_SESSION_UNAVAILABLE' });
    }
    return next(internalHttpError('Failed to process logout', 'AUTH_LOGOUT_FAILED', err));
  }
});

// Password Reset Request (Students and Admins)
// SEC-HIGH-04: Rate limiting on forgot-password
// SEC-HIGH-02: Safe regex escaping to prevent ReDoS
router.post('/auth/forgot-password', forgotPasswordRateLimiter, parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      error: 'Password reset service is temporarily unavailable. Database connection is not ready.',
      isConnected: false,
    });
  }

  try {
    const { username } = req.body;
    if (!username || typeof username !== 'string') {
      return res.status(400).json({ error: 'Username or Student ID is required' });
    }

    const trimmed = username.trim();
    if (!trimmed) {
      return res.status(400).json({ error: 'Username or Student ID is required' });
    }

    // SEC-HIGH-02: Safely escape user-controlled regex pattern
    const escapedUsername = escapeRegExp(trimmed);

    // Lookup user by username or uniqueStudentId
    const user = await UserModel.findOne({
      $or: [
        { username: { $regex: new RegExp(`^${escapedUsername}$`, 'i') } },
        { uniqueStudentId: { $regex: new RegExp(`^${escapedUsername}$`, 'i') } },
      ],
    });

    if (user) {
      user.passwordResetRequested = true;
      user.passwordResetRequestedAt = new Date();
      await user.save();
    }

    // Return the required clear message without revealing sensitive account info
    return res.json({
      success: true,
      message:
        'Please contact your Super Admin. The Super Admin will provide you with a temporary password. Use the temporary password to log in and create a new password.',
    });
  } catch (err: any) {
    return next(internalHttpError('Unable to process reset request. Please try again.', 'PASSWORD_RESET_FAILED', err));
  }
});

// Force Password Change (Mandatory on first login or after password reset)
router.post('/auth/change-password', authenticate, parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      error: 'Password change service is temporarily unavailable. Database connection is not ready.',
      isConnected: false,
    });
  }

  try {
    const { newPassword } = req.body;
    const passwordValidation = validatePassword(newPassword);
    if (!passwordValidation.valid) {
      return res.status(400).json({ error: passwordValidation.error });
    }

    const session = await mongoose.startSession();
    let committed;
    try {
      committed = await session.withTransaction(async () => {
        const user = await UserModel.findById(req.user!.userId).session(session);
        if (!user) throw new PasswordChangeRejected(404, 'User not found');
        if ((user.tokenVersion ?? 0) !== (req.user!.tokenVersion ?? 0)) {
          throw new PasswordChangeRejected(409, 'Session changed. Please sign in again.', 'PASSWORD_CHANGE_CONFLICT');
        }
        if (newPassword.toLowerCase() === user.username.toLowerCase()) {
          throw new PasswordChangeRejected(400, 'Please choose a password different from your username or ID');
        }
        if (await bcrypt.compare(newPassword, user.passwordHash)) {
          throw new PasswordChangeRejected(400, 'New password must be different from your current password.', 'PASSWORD_REUSE_FORBIDDEN');
        }

        user.passwordHash = await hashPassword(newPassword);
        user.mustChangePassword = false;
        user.passwordResetRequested = false;
        user.passwordResetRequestedAt = undefined;
        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
        await user.save({ session });

        const userPayload = {
          userId: user._id.toString(), sid: generateAuthSessionId(), username: user.username,
          role: user.role, schoolId: user.schoolId, schoolName: user.schoolName,
          studentId: user.uniqueStudentId, tokenVersion: user.tokenVersion,
        };
        const { token: accessToken } = generateAccessToken(userPayload);
        const refreshToken = generateRefreshToken(userPayload);
        await AuthSessionModel.deleteMany({ userId: userPayload.userId }, { session });
        await createAuthSession({
          sid: userPayload.sid, userId: userPayload.userId,
          currentRefreshJti: refreshToken.jti, tokenVersion: userPayload.tokenVersion,
          expiresAt: refreshToken.expiresAt,
        }, session);
        return { accessToken, refreshToken };
      }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    } finally {
      await session.endSession().catch(() => undefined);
    }
    if (!committed) throw new Error('Password change transaction did not confirm a commit.');
    const newAccessToken = committed.accessToken;
    const refresh = committed.refreshToken;
    const { token: newRefreshToken } = refresh;
    const csrfToken = generateCsrfToken();

    setAuthCookies(res, newAccessToken, newRefreshToken, csrfToken, shouldEnforceSecureCookie(req));

    return res.json({
      success: true,
      message: 'Password updated successfully',
      token: newAccessToken,
      csrfToken,
    });
  } catch (err: any) {
    if (err instanceof PasswordChangeRejected) {
      return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
    if (err?.hasErrorLabel?.('UnknownTransactionCommitResult')) {
      return res.status(503).json({ error: 'Password change outcome could not be confirmed. Please sign in again.', code: 'PASSWORD_CHANGE_OUTCOME_UNCERTAIN' });
    }
    if (err?.hasErrorLabel?.('TransientTransactionError') || err?.code === 112) {
      return res.status(409).json({ error: 'Password change conflicted with another request. Please try again.', code: 'PASSWORD_CHANGE_CONFLICT' });
    }
    if ([20, 303].includes(Number(err?.code)) || /transactions are not supported|transaction numbers are only allowed/i.test(String(err?.message || ''))) {
      return res.status(503).json({ error: 'Password change requires database transaction support.', code: 'PASSWORD_CHANGE_TRANSACTION_UNAVAILABLE' });
    }
    if (err instanceof AuthSessionStoreUnavailableError) {
      return res.status(503).json({ error: 'Authentication session service is temporarily unavailable. Please sign in again shortly.' });
    }
    return next(internalHttpError('Unable to update password. Please try again.', 'PASSWORD_CHANGE_FAILED', err));
  }
});

// Get Current User Profile
router.get('/auth/me', authenticate, async (req: Request, res: Response, next: express.NextFunction) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      error: 'Database service is temporarily unavailable. Please try again shortly.',
      isConnected: false,
    });
  }

  try {
    const user = await UserModel.findById(req.user!.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Ensure CSRF token is present or refresh cookie if needed
    let csrfToken = req.cookies?.[AUTH_COOKIE_NAMES.CSRF_TOKEN];
    if (!csrfToken) {
      csrfToken = generateCsrfToken();
      res.cookie(AUTH_COOKIE_NAMES.CSRF_TOKEN, csrfToken, {
        httpOnly: false,
        secure: shouldEnforceSecureCookie(req),
        sameSite: 'lax',
        path: '/',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
    }

    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({
      id: user._id.toString(),
      username: user.username,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      schoolId: user.schoolId,
      schoolName: user.schoolName,
      studentName: user.studentName,
      className: user.className,
      section: user.section,
      schoolAdmissionNumber: user.schoolAdmissionNumber,
      uniqueStudentId: user.uniqueStudentId,
      ...(user.role === 'student' ? { studentProfile: canonicalStudentProfile(user.studentProfile) } : {}),
      csrfToken,
      token: req.token,
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to get user profile', 'AUTH_PROFILE_FAILED', err));
  }
});
  return router;
}
