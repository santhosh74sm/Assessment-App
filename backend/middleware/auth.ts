import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import mongoose from 'mongoose';
import type { UserRole } from '../types.ts';
import { UserModel } from '../../database/models.ts';
import { AuthSessionStoreUnavailableError, isAuthSessionActive } from '../services/authSessions.ts';

let devEphemeralSecret: string | null = null;

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  const isProduction = process.env.NODE_ENV === 'production';

  if (secret && secret.length >= 32) {
    return secret;
  }

  // SEC-05: In production, require JWT_SECRET to be configured and at least 32 characters long.
  // Ephemeral fallback is strictly forbidden in production to prevent session invalidation and token forgery across multi-instance deployments.
  if (isProduction) {
    throw new Error(
      '[Fatal Security Error] JWT_SECRET is not configured or is shorter than 32 characters in production. Configure a strong JWT_SECRET (>= 32 chars) in environment variables.'
    );
  }

  // Fallback: Ephemeral random secret for non-production development/test ONLY (never in production)
  if (!devEphemeralSecret) {
    devEphemeralSecret = crypto.randomBytes(32).toString('hex');
    console.warn(
      '[Security Notice] JWT_SECRET is not configured or shorter than 32 characters in development/test. An ephemeral random secret has been generated for this local session.'
    );
  }
  return devEphemeralSecret;
}

// Cookie name constants
export const AUTH_COOKIE_NAMES = {
  ACCESS_TOKEN: 'puzzles_access_token',
  REFRESH_TOKEN: 'puzzles_refresh_token',
  CSRF_TOKEN: 'puzzles_csrf_token',
} as const;

// Helper to parse standard cookie header into key-value map
export function parseCookies(header?: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const key = pair.substring(0, idx).trim();
    let val = pair.substring(idx + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
    }
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export interface AuthUserPayload {
  userId: string;
  sid: string;
  username: string;
  role: UserRole;
  schoolId?: string;
  schoolName?: string;
  studentId?: string;
  studentName?: string;
  tokenVersion?: number;
  jti?: string;
  type?: 'access' | 'refresh';
}

declare global {
  namespace Express {
    interface Request {
      cookies?: Record<string, string>;
      user?: AuthUserPayload;
      token?: string;
      authMode?: 'cookie' | 'bearer';
      csrfToken?: string;
    }
  }
}

// Generate Access Token (Short-lived, e.g. 15 minutes)
export function generateAccessToken(payload: AuthUserPayload): { token: string; jti: string } {
  const jti = crypto.randomUUID();
  const expiresIn = process.env.JWT_ACCESS_EXPIRES_IN || process.env.JWT_EXPIRES_IN || '15m';
  const token = jwt.sign(
    {
      ...payload,
      tokenVersion: payload.tokenVersion ?? 0,
      jti,
      type: 'access',
    },
    getJwtSecret(),
    { expiresIn: expiresIn as any }
  );
  return { token, jti };
}

// Generate Refresh Token (Long-lived, e.g. 7 days)
export function generateRefreshToken(payload: AuthUserPayload): { token: string; jti: string; expiresAt: Date } {
  const jti = crypto.randomUUID();
  const expiresIn = process.env.JWT_REFRESH_EXPIRES_IN || '7d';
  const token = jwt.sign(
    {
      userId: payload.userId,
      sid: payload.sid,
      username: payload.username,
      role: payload.role,
      schoolId: payload.schoolId,
      schoolName: payload.schoolName,
      studentId: payload.studentId,
      studentName: payload.studentName,
      tokenVersion: payload.tokenVersion ?? 0,
      jti,
      type: 'refresh',
    },
    getJwtSecret(),
    { expiresIn: expiresIn as any }
  );
  const decoded = jwt.decode(token) as jwt.JwtPayload | null;
  if (!decoded?.exp) throw new Error('Refresh token expiry could not be determined.');
  return { token, jti, expiresAt: new Date(decoded.exp * 1000) };
}

// Generate random CSRF Token
export function generateCsrfToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

// Preserved for backward compatibility
export function generateToken(payload: AuthUserPayload): string {
  return generateAccessToken(payload).token;
}

// Set secure auth cookies on Express response
export function setAuthCookies(
  res: Response,
  accessToken: string,
  refreshToken: string,
  csrfToken: string,
  isProduction = process.env.NODE_ENV === 'production'
): void {
  // 1. Access Token: HttpOnly, SameSite=Lax, 15 minutes
  res.cookie(AUTH_COOKIE_NAMES.ACCESS_TOKEN, accessToken, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: 15 * 60 * 1000,
  });

  // 2. Refresh Token: HttpOnly, SameSite=Lax, 7 days
  res.cookie(AUTH_COOKIE_NAMES.REFRESH_TOKEN, refreshToken, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  // 3. CSRF Token: Accessible to client-side JS to send in X-CSRF-Token header
  res.cookie(AUTH_COOKIE_NAMES.CSRF_TOKEN, csrfToken, {
    httpOnly: false,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

// Clear all auth cookies on logout or session invalidation
export function clearAuthCookies(
  res: Response,
  isProduction = process.env.NODE_ENV === 'production'
): void {
  res.clearCookie(AUTH_COOKIE_NAMES.ACCESS_TOKEN, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
  });
  res.clearCookie(AUTH_COOKIE_NAMES.REFRESH_TOKEN, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
  });
  res.clearCookie(AUTH_COOKIE_NAMES.CSRF_TOKEN, {
    httpOnly: false,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
  });
}

// Authentication middleware supporting both secure cookies and Authorization: Bearer
function isBootstrapPasswordChangeRoute(req: Request): boolean {
  const path = `${req.baseUrl || ''}${req.path || ''}`
    .toLowerCase()
    .replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  return (
    (method === 'GET' && path === '/api/auth/me') ||
    (method === 'POST' &&
      ['/api/auth/change-password', '/api/auth/logout', '/api/student/logout'].includes(path))
  );
}

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.cookies) {
    req.cookies = parseCookies(req.headers.cookie);
  }

  let token: string | undefined;
  let authMode: 'cookie' | 'bearer' = 'bearer';

  const cookieToken = req.cookies[AUTH_COOKIE_NAMES.ACCESS_TOKEN];
  const authHeader = req.headers.authorization;

  if (cookieToken) {
    token = cookieToken;
    authMode = 'cookie';
  } else if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
    authMode = 'bearer';
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication token missing or invalid' });
    return;
  }

  let decoded: AuthUserPayload & { type?: string };
  try {
    decoded = jwt.verify(token, getJwtSecret()) as AuthUserPayload & { type?: string };
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      res.status(401).json({ error: 'Access token expired', code: 'ACCESS_TOKEN_EXPIRED' });
      return;
    }
    res.status(401).json({ error: 'Token expired or invalid' });
    return;
  }

  if (!decoded.userId || !decoded.sid || decoded.type !== 'access') {
    clearAuthCookies(res);
    res.status(401).json({ error: 'Authentication token is missing a valid session. Please sign in again.' });
    return;
  }
  if (mongoose.connection.readyState !== 1) {
    res.status(503).json({
      error: 'Authentication state is temporarily unavailable. Please try again shortly.',
      code: 'AUTH_STATE_UNAVAILABLE',
    });
    return;
  }

  let currentUser: { tokenVersion?: number; mustChangePassword?: boolean; role?: UserRole } | null;
  let sessionActive: boolean;
  try {
    [currentUser, sessionActive] = await Promise.all([
      UserModel.findById(decoded.userId).select('tokenVersion mustChangePassword role').lean(),
      isAuthSessionActive(decoded.sid, decoded.userId, decoded.tokenVersion ?? 0),
    ]);
  } catch (dbErr: any) {
    const code = dbErr instanceof AuthSessionStoreUnavailableError ? 'AUTH_SESSION_UNAVAILABLE' : 'AUTH_STATE_UNAVAILABLE';
    res.status(503).json({
      error: 'Authentication state is temporarily unavailable. Please try again shortly.',
      code,
    });
    return;
  }

  if (!sessionActive) {
    clearAuthCookies(res);
    res.status(401).json({ error: 'Session has been revoked or expired. Please sign in again.' });
    return;
  }
  if (!currentUser) {
    clearAuthCookies(res);
    res.status(401).json({ error: 'User account not found or has been deactivated.' });
    return;
  }
  if (currentUser.role !== 'super_admin' && currentUser.role !== 'student') {
    clearAuthCookies(res);
    res.status(401).json({ error: 'Session is no longer supported. Please sign in again.' });
    return;
  }

  if (decoded.role !== currentUser.role) {
    clearAuthCookies(res);
    res.status(401).json({ error: 'Session role no longer matches the user account. Please sign in again.' });
    return;
  }

  // AUD-HIGH-02: Validate token version against the current database user.
  const currentVersion = currentUser.tokenVersion ?? 0;
  const tokenVersion = decoded.tokenVersion ?? 0;
  if (tokenVersion !== currentVersion) {
    clearAuthCookies(res);
    res.status(401).json({ error: 'Session has been invalidated due to a password change or reset. Please sign in again.' });
    return;
  }

  if (currentUser.mustChangePassword && !isBootstrapPasswordChangeRoute(req)) {
    res.status(403).json({
      error: 'You must change your password before accessing this resource.',
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    return;
  }

  req.user = decoded;
  req.token = token;
  req.authMode = authMode;

  // Enforce CSRF protection on state-changing requests when authenticated via cookie
  if (authMode === 'cookie') {
    const stateChangingMethods = ['POST', 'PUT', 'DELETE', 'PATCH'];
    if (stateChangingMethods.includes(req.method.toUpperCase())) {
      const csrfCookie = req.cookies?.[AUTH_COOKIE_NAMES.CSRF_TOKEN];
      const csrfHeader = (req.headers['x-csrf-token'] || req.headers['x-xsrf-token']) as string | undefined;

      if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
        res.status(403).json({ error: 'CSRF token missing or invalid' });
        return;
      }
    }
  }

  next();
}

// CSRF validation middleware for cookie-authenticated state-changing requests
export function verifyCsrfToken(req: Request, res: Response, next: NextFunction): void {
  // Only enforce for state-changing HTTP methods
  const stateChangingMethods = ['POST', 'PUT', 'DELETE', 'PATCH'];
  if (!stateChangingMethods.includes(req.method.toUpperCase())) {
    return next();
  }

  // Only enforce when authenticated via cookie (Bearer headers are immune to browser cross-origin CSRF)
  if (req.authMode !== 'cookie') {
    return next();
  }

  const csrfCookie = req.cookies?.[AUTH_COOKIE_NAMES.CSRF_TOKEN];
  const csrfHeader = (req.headers['x-csrf-token'] || req.headers['x-xsrf-token']) as string | undefined;

  if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
    res.status(403).json({ error: 'CSRF token missing or invalid' });
    return;
  }

  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: 'Access forbidden: Insufficient permissions' });
      return;
    }
    next();
  };
}

// SEC-INFO-02: Audited school isolation middleware helper
export function checkSchoolIsolation(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  // Super Admin can access all schools
  if (req.user.role === 'super_admin') {
    return next();
  }

  // Students can only access their assigned school
  const requestedSchoolId = req.params.schoolId || req.query.schoolId || req.body.schoolId;
  if (requestedSchoolId && req.user.schoolId && requestedSchoolId !== req.user.schoolId) {
    res.status(403).json({ error: 'Forbidden: Access restricted to your own school workspace' });
    return;
  }
  next();
}
