import express from 'express';
import type { Request, Response } from 'express';
import type { AuthUserPayload } from '../middleware/auth.ts';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { UserModel } from '../../database/models.ts';
import { internalHttpError } from '../errors/httpError.ts';
import { bootstrapFirstSuperAdmin, FirstAdminBootstrapError } from '../services/firstAdminBootstrap.ts';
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
  firstAdminSetupRateLimiter: express.RequestHandler;
  loginRateLimiter: express.RequestHandler;
  refreshRateLimiter: express.RequestHandler;
  forgotPasswordRateLimiter: express.RequestHandler;
  escapeRegExp: (value: string) => string;
}

const DUMMY_PASSWORD_HASH = '$2b$10$zj/x5FigGqyYVH5xBHEsMO/BpaeIXdnb5mXeSWCL4NihB.m5bA99q';

export function createAuthenticationRouter({
  parseJson1MiB,
  firstAdminSetupRateLimiter,
  loginRateLimiter,
  refreshRateLimiter,
  forgotPasswordRateLimiter,
  escapeRegExp,
}: AuthenticationRouteDependencies) {
  const router = express.Router();
// ==========================================
// 1. AUTHENTICATION & PASSWORD MANAGEMENT
// ==========================================

// Check if system has any users
router.get('/auth/setup-status', async (_req: Request, res: Response, next: express.NextFunction) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return res.json({ hasUsers: true, isConnected: false, totalUsers: 0 });
    }
    const usersCount = await UserModel.countDocuments();
    return res.json({ hasUsers: usersCount > 0, totalUsers: usersCount, isConnected: true });
  } catch (err: any) {
    return next(internalHttpError('Failed to check setup status', 'SETUP_STATUS_FAILED', err));
  }
});

function shouldEnforceSecureCookie(req: Request): boolean {
  if (process.env.NODE_ENV !== 'production') return false;
  const host = req.headers.host || '';
  const isLocal = host.includes('localhost') || host.includes('127.0.0.1');
  if (isLocal && !req.secure && req.headers['x-forwarded-proto'] !== 'https') {
    return false;
  }
  return true;
}

// Setup First Super Admin (Only allowed when database has 0 users)
router.post('/auth/setup-first-admin', firstAdminSetupRateLimiter, parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      error: 'Database service is temporarily unavailable. Cannot initialize administrator account.',
      isConnected: false,
    });
  }

  try {
    const { username, password } = req.body;
    if (!username || !password || typeof username !== 'string' || typeof password !== 'string' || !username.trim()) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    // SEC-04: Asynchronous non-blocking password hashing
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);
    const bootstrapResult = await bootstrapFirstSuperAdmin({
      username: username.trim(),
      passwordHash,
      mustChangePassword: false,
    });
    if (bootstrapResult.status === 'already-completed') {
      return res.status(409).json({ error: 'Setup is already completed. Please sign in.' });
    }
    const firstSuperAdmin = bootstrapResult.user;

    const userPayload = {
      userId: firstSuperAdmin._id.toString(),
      sid: generateAuthSessionId(),
      username: firstSuperAdmin.username,
      role: firstSuperAdmin.role,
      tokenVersion: firstSuperAdmin.tokenVersion ?? 0,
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

    return res.status(201).json({
      message: 'First Super Admin initialized successfully for production.',
      token: accessToken,
      csrfToken,
      user: {
        id: firstSuperAdmin._id.toString(),
        username: firstSuperAdmin.username,
        role: firstSuperAdmin.role,
        mustChangePassword: false,
      },
    });
  } catch (err: any) {
    if (err instanceof FirstAdminBootstrapError) {
      if (err.code === 'SETUP_ALREADY_COMPLETED') {
        return res.status(409).json({ error: 'Setup is already completed. Please sign in.' });
      }
      if (err.code === 'SETUP_STATE_MISSING') {
        return res.status(503).json({ error: err.message, code: err.code });
      }
      return res.status(503).json({ error: err.message, code: err.code });
    }
    if (err instanceof AuthSessionStoreUnavailableError) {
      return res.status(503).json({ error: 'Authentication session service is temporarily unavailable. Please try again shortly.' });
    }
    return next(internalHttpError('Unable to create administrator account. Please try again.', 'ADMIN_SETUP_FAILED', err));
  }
});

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

  try {
    const { username, password } = req.body;

    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    const trimmedUsername = username.trim();
    if (!trimmedUsername) {
      return res.status(400).json({ error: 'Username and password are required' });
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

    if (!user || !user.passwordHash || typeof user.passwordHash !== 'string') {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return res.status(401).json({ error: 'Username or password is incorrect.' });
    }
    if (user.role !== 'super_admin' && user.role !== 'student') {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return res.status(401).json({ error: 'Username or password is incorrect.' });
    }

    // SEC-04: Asynchronous non-blocking password comparison.
    // Compares password against stored hash without blocking the Node.js event loop.
    // If the input contains whitespace, safely falls back to trimmed comparison
    // to preserve existing login compatibility without running redundant sync checks.
    let isMatch = false;
    try {
      isMatch = await bcrypt.compare(password, user.passwordHash);
      if (!isMatch && password.trim() !== password) {
        isMatch = await bcrypt.compare(password.trim(), user.passwordHash);
      }
    } catch (bcryptErr: any) {
      return next(internalHttpError('Authentication could not be completed.', 'PASSWORD_VERIFY_FAILED', bcryptErr));
    }

    if (!isMatch) {
      return res.status(401).json({ error: 'Username or password is incorrect.' });
    }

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
      },
    });
  } catch (err: any) {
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
    if (typeof newPassword !== 'string' || !newPassword || newPassword.trim().length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters long' });
    }

    const user = await UserModel.findById(req.user!.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Prevent setting password identical to username
    if (newPassword.toLowerCase() === user.username.toLowerCase()) {
      return res.status(400).json({ error: 'Please choose a password different from your username or ID' });
    }

    // SEC-04: Asynchronous non-blocking password hashing
    const salt = await bcrypt.genSalt(10);
    user.passwordHash = await bcrypt.hash(newPassword, salt);
    user.mustChangePassword = false;
    user.passwordResetRequested = false;
    user.passwordResetRequestedAt = undefined;
    // AUD-HIGH-02: Increment token version to invalidate existing sessions across all clients
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();

    const userPayload = {
      userId: user._id.toString(),
      sid: generateAuthSessionId(),
      username: user.username,
      role: user.role,
      schoolId: user.schoolId,
      schoolName: user.schoolName,
      studentId: user.uniqueStudentId,
      tokenVersion: user.tokenVersion,
    };

    const { token: newAccessToken } = generateAccessToken(userPayload);
    const refresh = generateRefreshToken(userPayload);
    await createAuthSession({
      sid: userPayload.sid,
      userId: userPayload.userId,
      currentRefreshJti: refresh.jti,
      tokenVersion: userPayload.tokenVersion ?? 0,
      expiresAt: refresh.expiresAt,
    });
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
      csrfToken,
      token: req.token,
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to get user profile', 'AUTH_PROFILE_FAILED', err));
  }
});
  return router;
}
