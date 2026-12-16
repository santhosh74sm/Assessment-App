import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const supplied = req.header('x-request-id');
  const requestId = supplied && REQUEST_ID_PATTERN.test(supplied) ? supplied : randomUUID();
  (req as Request & { requestId?: string }).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (body && typeof body === 'object' && 'error' in body) {
      const context = req as Request & { requestId?: string; errorLogHandled?: boolean };
      if (!context.errorLogHandled) {
        console.error(JSON.stringify({
          timestamp: new Date().toISOString(),
          method: req.method,
          path: req.route?.path ? `${req.baseUrl || ''}${req.route.path}` : req.path.startsWith('/api') ? '/api/:unmatched' : '/:unmatched',
          status: res.statusCode,
          code: 'code' in body && typeof body.code === 'string' && ERROR_CODE_PATTERN.test(body.code) ? body.code : `HTTP_${res.statusCode}`,
          requestId,
          errorType: 'HandledResponse',
        }));
      }
      return originalJson({ ...body, requestId });
    }
    return originalJson(body);
  }) as Response['json'];
  next();
}
