/** Compare the current server instant with the configured start instant. */
export function isScheduledForFuture(current?: Date | string | null, start?: Date | string | null): boolean {
  const currentMs = toEpochMs(current);
  const startMs = toEpochMs(start);
  if (currentMs === null || startMs === null) return false;
  return currentMs < startMs;
}

/**
 * The configured end instant is exclusive for student actions.
 */
export function isAssessmentExpired(current?: Date | string | null, end?: Date | string | null): boolean {
  const currentMs = toEpochMs(current);
  const endMs = toEpochMs(end);
  if (currentMs === null || endMs === null) return false;
  return currentMs >= endMs;
}

function toEpochMs(value?: Date | string | null): number | null {
  if (value === undefined || value === null || value === '') return null;
  const normalized = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)
    ? `${value}Z`
    : value;
  const parsed = normalized instanceof Date ? normalized.getTime() : new Date(normalized).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}
