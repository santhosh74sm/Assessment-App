/** A safe, transport-level error. Existing domain errors remain domain-owned. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly safeToExpose: boolean;
  readonly responseFields?: Record<string, unknown>;
  override readonly cause?: unknown;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    safeToExpose?: boolean;
    cause?: unknown;
    responseFields?: Record<string, unknown>;
  }) {
    super(options.message);
    this.name = 'HttpError';
    this.status = Number.isInteger(options.status) && options.status >= 400 && options.status <= 599 ? options.status : 500;
    this.code = /^[A-Z][A-Z0-9_]{1,63}$/.test(options.code) ? options.code : 'INTERNAL_ERROR';
    this.safeToExpose = options.safeToExpose ?? true;
    this.responseFields = options.responseFields;
    this.cause = options.cause;
  }
}

export function internalHttpError(message: string, code: string, cause: unknown, responseFields?: Record<string, unknown>): HttpError {
  const source = cause as any;
  if (source?.code === 11000) {
    return new HttpError({ status: 409, code: 'DUPLICATE_RESOURCE', message: 'A resource with these details already exists.', cause, responseFields });
  }
  if (source?.name === 'ValidationError' || source?.name === 'CastError') {
    return new HttpError({ status: 400, code: source.name === 'CastError' ? 'INVALID_RESOURCE_ID' : 'VALIDATION_ERROR', message: 'Request validation failed.', cause, responseFields });
  }
  if (
    ['MongoNetworkError', 'MongoServerSelectionError', 'MongooseError', 'MongoServerError'].includes(source?.name) ||
    (typeof source?.message === 'string' && /buffering timed out|not connected|connect ECONNREFUSED|ETIMEDOUT/i.test(source.message))
  ) {
    return new HttpError({ status: 503, code: 'DATABASE_UNAVAILABLE', message: 'A required service is temporarily unavailable.', cause, responseFields });
  }
  return new HttpError({ status: 500, code, message, safeToExpose: true, cause, responseFields });
}

export function asHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;

  const err = error as any;
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return new HttpError({ status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request payload is too large.' });
  }
  if (err?.type === 'entity.parse.failed') {
    return new HttpError({ status: 400, code: 'INVALID_JSON', message: 'Invalid JSON request body.' });
  }
  if (err?.name === 'MulterError') {
    const tooLarge = err.code === 'LIMIT_FILE_SIZE';
    return new HttpError({
      status: tooLarge ? 413 : 400,
      code: tooLarge ? 'UPLOAD_TOO_LARGE' : 'INVALID_UPLOAD',
      message: tooLarge ? 'Uploaded file is too large.' : 'Upload exceeds the allowed limits.',
    });
  }
  if (err?.code === 11000) {
    return new HttpError({ status: 409, code: 'DUPLICATE_RESOURCE', message: 'A resource with these details already exists.' });
  }
  if (err?.name === 'ValidationError') {
    return new HttpError({ status: 400, code: 'VALIDATION_ERROR', message: 'Request validation failed.' });
  }
  if (err?.name === 'CastError') {
    return new HttpError({ status: 400, code: 'INVALID_RESOURCE_ID', message: 'The supplied resource identifier is invalid.' });
  }
  if (err?.name === 'AuthSessionStoreUnavailableError') {
    return new HttpError({ status: 503, code: 'AUTH_SESSION_UNAVAILABLE', message: 'Authentication session service is temporarily unavailable.' });
  }
  if (err?.name === 'AssessmentStatusConflictError') {
    return new HttpError({ status: 409, code: 'ASSESSMENT_STATUS_CONFLICT', message: 'The assessment status has changed. Refresh and try again.' });
  }
  if (err?.name === 'FirstAdminBootstrapError') {
    const code = typeof err.code === 'string' ? err.code : 'FIRST_ADMIN_SETUP_ERROR';
    const status = code === 'SETUP_ALREADY_COMPLETED' ? 409 : code === 'SETUP_STATE_MISSING' ? 503 : 500;
    return new HttpError({ status, code, message: typeof err.message === 'string' ? err.message : 'Unable to complete administrator setup.', safeToExpose: status < 500, cause: error });
  }
  if (err?.name === 'PublishHistoryStudentStatusError') {
    const conflict = err.code === 'DUPLICATE_STATUS_RECORD';
    const missing = err.code === 'MISSING_STATUS_RECORD';
    return new HttpError({
      status: conflict ? 409 : missing ? 404 : 400,
      code: typeof err.code === 'string' ? err.code : 'PUBLISH_HISTORY_ERROR',
      message: typeof err.message === 'string' ? err.message : 'Unable to update assessment status.',
      safeToExpose: true,
      cause: error,
    });
  }
  if (err?.name === 'MongoNetworkError' || err?.name === 'MongoServerSelectionError' || err?.name === 'MongooseError' || err?.name === 'MongoServerError') {
    return new HttpError({ status: 503, code: 'DATABASE_UNAVAILABLE', message: 'A required service is temporarily unavailable.', safeToExpose: false, cause: error });
  }
  if (typeof err?.status === 'number' && [400, 401, 403, 404, 409, 413, 429, 503].includes(err.status)) {
    const code = typeof err.code === 'string' ? err.code : `HTTP_${err.status}`;
    const messages: Record<number, string> = {
      400: 'Invalid request.',
      401: 'Unauthorized.',
      403: 'Access forbidden.',
      404: 'Resource not found.',
      409: 'The request conflicts with the current resource state.',
      413: 'Request payload is too large.',
      429: 'Too many requests. Please try again later.',
      503: 'A required service is temporarily unavailable.',
    };
    return new HttpError({ status: err.status, code, message: messages[err.status], safeToExpose: true, cause: error });
  }
  return new HttpError({ status: 500, code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.', safeToExpose: false, cause: error });
}
