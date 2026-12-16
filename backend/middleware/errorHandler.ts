import type { Request, Response, NextFunction } from 'express';
import { asHttpError } from '../errors/httpError.ts';

function safeErrorType(error: unknown): string {
  const name = error instanceof Error ? error.constructor?.name : '';
  const allowed = new Set([
    'HttpError', 'Error', 'ValidationError', 'CastError', 'MulterError',
    'MongoError', 'MongoServerError', 'MongoNetworkError', 'MongoServerSelectionError', 'MongooseError',
    'AuthSessionStoreUnavailableError', 'AssessmentStatusConflictError', 'FirstAdminBootstrapError',
    'PublishHistoryStudentStatusError',
  ]);
  return allowed.has(name) ? name : 'Error';
}

function safeRequestPath(req: Request): string {
  const routePath = (req as Request & { route?: { path?: string } }).route?.path;
  if (typeof routePath === 'string') return `${req.baseUrl || ''}${routePath}`;
  return req.path === '/health' || req.path === '/api/health' || req.path === '/api/database/status'
    ? req.path
    : req.path.startsWith('/api') ? '/api/:unmatched' : '/:unmatched';
}

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  const classified = asHttpError(error);
  const requestId = (req as Request & { requestId?: string }).requestId;
  (req as Request & { errorLogHandled?: boolean }).errorLogHandled = true;
  const path = safeRequestPath(req);
  const status = classified.status;
  const code = classified.code;

  // Do not serialize error messages, request bodies, headers, IDs, or stack traces.
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    method: req.method,
    path,
    status,
    code,
    requestId,
    errorType: safeErrorType(error),
    causeType: classified.cause ? safeErrorType(classified.cause) : undefined,
  }));

  if (res.headersSent) return;
  const message = classified.safeToExpose ? classified.message : 'An unexpected error occurred.';
  res.status(status).json({ ...(classified.responseFields || {}), error: message, message, code, ...(requestId ? { requestId } : {}) });
}
