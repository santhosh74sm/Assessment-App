import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { PASSWORD_MAX_BYTES, PASSWORD_MIN_LENGTH, validatePassword } from '../../shared/passwordPolicy.ts';
import { parseCookies } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimiter.ts';
import multer from 'multer';

// Parsers are attached to individual route chains after their early limiter and
// authentication/authorization middleware. express.json() skips multipart bodies.
export const parseJson1MiB = express.json({ limit: '1mb' });
export const parseJson2MiB = express.json({ limit: '2mb' });
export const parseJson5MiB = express.json({ limit: '5mb' });

const MAX_STUDENT_LIST_OFFSET = 100_000;
export const parseStudentListPagination = (
  rawPage: unknown,
  rawPageSize: unknown,
  res: Response,
): { page: number; pageSize: number; offset: number } | null => {
  let page = 1;
  if (rawPage !== undefined) {
    if (typeof rawPage !== 'string' || !/^[1-9]\d*$/.test(rawPage)) {
      res.status(400).json({ error: 'page must be a positive integer.' });
      return null;
    }
    page = Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1) {
      res.status(400).json({ error: 'page must be a positive safe integer.' });
      return null;
    }
  }

  // Keep the existing pageSize parsing, default, and 1–100 bounds.
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(rawPageSize as string, 10) || 50));
  const maxPage = Math.floor(MAX_STUDENT_LIST_OFFSET / pageSize) + 1;
  if (page > maxPage) {
    res.status(400).json({ error: `page exceeds the maximum allowed page of ${maxPage}.` });
    return null;
  }

  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) {
    res.status(400).json({ error: 'Requested page offset is too large.' });
    return null;
  }
  return { page, pageSize, offset };
};

export const rejectStudentRole = (message: string): express.RequestHandler => (req, res, next) => {
  if (req.user?.role === 'student') return res.status(403).json({ error: message });
  next();
};

export const requireStudentRole = (message: string): express.RequestHandler => (req, res, next) => {
  if (req.user?.role !== 'student') return res.status(403).json({ error: message });
  next();
};

// Ensure cookies are parsed on incoming router requests
export const cookieParsingFallback = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.cookies) {
    req.cookies = parseCookies(req.headers.cookie);
  }
  next();
};

// File upload configuration for AWS S3 image storage (SEC-MED-05: strict MIME and size controls)
const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 10, fields: 5, parts: 15, fieldSize: 8 * 1024, fieldNameSize: 100 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowed.includes((file.mimetype || '').toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported image type '${file.mimetype}'. Only JPEG, PNG, WebP, and GIF are allowed.`));
    }
  },
});

// Middleware wrappers that capture Multer errors and return clean JSON
export const handleSingleImageUpload = (req: Request, res: Response, next: NextFunction) => {
  uploadImage.single('image')(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ error: 'File too large. Maximum file size is 5 MiB.' });
        }
        return res.status(err.code.startsWith('LIMIT_') ? 413 : 400).json({ error: 'Image upload exceeds the allowed request limits.' });
      }
      return res.status(400).json({ error: 'Unsupported image type. Only JPEG, PNG, WebP, and GIF are allowed.' });
    }
    next();
  });
};

export const handleMultipleImagesUpload = (req: Request, res: Response, next: NextFunction) => {
  uploadImage.array('images', 10)(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ error: 'File too large. Maximum file size is 5 MiB.' });
        }
        if (err.code === 'LIMIT_UNEXPECTED_FILE') {
          return res.status(413).json({ error: 'Too many files or unexpected field name. Maximum is 10 images.' });
        }
        return res.status(err.code.startsWith('LIMIT_') ? 413 : 400).json({ error: 'Image upload exceeds the allowed request limits.' });
      }
      return res.status(400).json({ error: 'Unsupported image type. Only JPEG, PNG, WebP, and GIF are allowed.' });
    }
    next();
  });
};

const uploadExcel = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 2, parts: 3, fieldSize: 8 * 1024, fieldNameSize: 100 },
});

export const handleExcelUpload = (req: Request, res: Response, next: NextFunction) => {
  uploadExcel.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const status = err.code.startsWith('LIMIT_') ? 413 : 400;
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'File too large. Maximum file size is 10 MiB.'
        : 'Excel upload exceeds the allowed file, field, or part limits.';
      return res.status(status).json({ error: message });
    }
    return res.status(400).json({ error: 'Excel upload failed.' });
  });
};

export function canonicalizeRequestValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeRequestValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalizeRequestValue(record[key])])
    );
  }
  return value;
}

// SEC-HIGH-04 & SCAL-LOW-01: Granular server-side rate limiters with distributed store support
export const apiIngressRateLimiter = createRateLimiter({
  prefix: 'api_ingress',
  windowMs: 60 * 1000,
  max: 3000,
  message: 'Too many API requests. Please try again shortly.',
});

const loginBurstRateLimiter = createRateLimiter({
  prefix: 'login_burst',
  windowMs: 60 * 1000,
  max: 1200,
  message: 'Too many login requests. Please retry shortly.',
});
const loginSustainedRateLimiter = createRateLimiter({
  prefix: 'login_sustained',
  windowMs: 15 * 60 * 1000,
  max: 3000,
  message: 'Too many login requests. Please retry later.',
});
export const loginRateLimiter: express.RequestHandler = (req, res, next) => {
  void loginBurstRateLimiter(req, res, (error) => {
    if (error) return next(error);
    void loginSustainedRateLimiter(req, res, next);
  });
};

export const refreshRateLimiter = createRateLimiter({
  prefix: 'refresh_token',
  windowMs: 60 * 1000,
  max: 300,
  message: 'Too many refresh requests. Please try again shortly.',
});

export const forgotPasswordRateLimiter = createRateLimiter({
  prefix: 'forgot_password',
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many password reset requests. Please try again later.',
});

export const answerRateLimiter = createRateLimiter({
  prefix: 'student_answer',
  windowMs: 60 * 1000,
  max: 60,
  message: 'Too many answer submissions. Please slow down.',
  keyGenerator: (req: Request) => {
    // Authenticated user identity is cryptographically validated by the authenticate middleware.
    // Keying by authenticated user ID ensures students sharing school Wi-Fi or public NAT IP
    // have independent rate-limit allowances and cannot block each other during assessments.
    const validUserId = req.user?.userId;
    if (typeof validUserId === 'string' && validUserId.trim()) {
      return `usr:${validUserId.trim()}`;
    }
    const validStudentId = req.user?.studentId;
    if (typeof validStudentId === 'string' && validStudentId.trim()) {
      return `stu:${validStudentId.trim()}`;
    }
    // SEC-03: Fallback to validated client IP (evaluated securely via app 'trust proxy' setting)
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    return `ip:${ip}`;
  },
});

export interface FormattableDoc {
  toObject?: (options?: unknown) => Record<string, unknown>;
  _id?: unknown;
  id?: string;
  __v?: unknown;
  passwordHash?: unknown;
  [key: string]: unknown;
}

// Helper to convert Mongoose documents to clean JSON with 'id'
export function formatDoc<T = any>(doc: FormattableDoc | null | undefined | unknown): T {
  if (!doc || typeof doc !== 'object') return null as unknown as T;
  const d = doc as FormattableDoc;
  const obj: Record<string, unknown> = typeof d.toObject === 'function' ? d.toObject({ transform: true }) : { ...(d as Record<string, unknown>) };
  if (obj._id && !obj.id) {
    obj.id = String(obj._id);
  }
  delete obj.__v;
  delete obj.passwordHash;
  return obj as unknown as T;
}

export function formatDocs<T = any>(docs: unknown): T[] {
  if (!Array.isArray(docs)) return [];
  return docs.map((d) => formatDoc<T>(d)).filter((item): item is T => Boolean(item));
}

// Helper to escape regex special characters (SEC-HIGH-02: Prevent ReDoS)
export const escapeRegExp = (string: string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// SEC-MED-03: Cryptographically secure temporary password generation obeying AUTH-03
export function generateSecureTemporaryPassword(length: number = PASSWORD_MIN_LENGTH): string {
  if (!Number.isInteger(length) || length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_BYTES) {
    throw new RangeError(
      `Temporary password length must be an integer between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_BYTES}.`,
    );
  }
  const chars = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  let pass = '';
  for (let i = 0; i < length - 1; i++) {
    pass += chars.charAt(crypto.randomInt(0, chars.length));
  }
  pass += '!';
  const validation = validatePassword(pass);
  if (!validation.valid) {
    throw new Error(validation.error || 'Generated temporary password does not satisfy password policy.');
  }
  return pass;
}

// The server clock is the sole source of current time; request headers never affect it.
export function getServerAuthoritativeNow(): Date {
  return new Date();
}
