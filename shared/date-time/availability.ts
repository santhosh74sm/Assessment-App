/**
 * Compares at the same minute precision as the legacy server-time string.
 * Current time is floored to the minute before applying the requested grace.
 */
export function isScheduledForFuture(current?: Date | string | null, start?: Date | string | null): boolean {
  const currentMs = toEpochMs(current);
  const startMs = toEpochMs(start);
  if (currentMs === null || startMs === null) return false;
  return floorToMinute(currentMs) < startMs;
}

/**
 * Checks if currentISO time is strictly expired compared to endISO,
 * with optional grace window (default 1 minute).
 */
export function isAssessmentExpired(current?: Date | string | null, end?: Date | string | null, graceMinutes = 1): boolean {
  const currentMs = toEpochMs(current);
  const endMs = toEpochMs(end);
  if (currentMs === null || endMs === null) return false;
  return floorToMinute(currentMs) > endMs + graceMinutes * 60 * 1000;
}

function floorToMinute(value: number): number {
  return Math.floor(value / 60_000) * 60_000;
}

function toEpochMs(value?: Date | string | null): number | null {
  if (value === undefined || value === null || value === '') return null;
  const normalized = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)
    ? `${value}Z`
    : value;
  const parsed = normalized instanceof Date ? normalized.getTime() : new Date(normalized).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}
