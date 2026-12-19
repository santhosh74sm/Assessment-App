import type { Request, Response, NextFunction } from 'express';
import { sharedStore } from '../services/sharedStore.ts';
import { HttpError } from '../errors/httpError.ts';

interface RateLimitOptions {
  windowMs: number;
  max: number;
  message?: string;
  prefix?: string;
  keyGenerator?: (req: Request) => string;
}

export function createRateLimiter(options: RateLimitOptions) {
  const {
    windowMs,
    max,
    message = 'Too many requests, please try again later.',
    prefix = 'general',
    keyGenerator = (req: Request) => {
      // SEC-03: Use Express's trusted req.ip (evaluated according to app 'trust proxy' setting)
      // rather than blindly trusting the raw X-Forwarded-For header which can be spoofed by clients.
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      return ip;
    },
  } = options;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawKey = keyGenerator(req);
    const storeKey = `${prefix}:${rawKey}`;

    try {
      const result = await sharedStore.checkRateLimit(storeKey, max, windowMs);

      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        res.status(429).json({ error: message, retryAfterSeconds: result.retryAfterSeconds });
        return;
      }

      next();
    } catch (err: any) {
      console.warn(JSON.stringify({ timestamp: new Date().toISOString(), event: 'rate_limit_check_failed_closed', errorType: err?.name || 'Error' }));
      next(new HttpError({
        status: 503,
        code: 'RATE_LIMIT_UNAVAILABLE',
        message: 'A required service is temporarily unavailable. Please try again shortly.',
        cause: err,
      }));
    }
  };
}

