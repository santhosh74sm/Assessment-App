import { isAssessmentExpired, isScheduledForFuture } from './availability.ts';
import { toISODate } from './format.ts';

export const ASSESSMENT_SCHEDULE_TIME_ZONE = 'Asia/Kolkata';
const IST_OFFSET_MINUTES = 330;

export type ScheduleBound =
  | { state: 'bounded'; instant: Date }
  | { state: 'unbounded'; instant: null }
  | { state: 'invalid'; instant: null };

export interface AssessmentScheduleLike {
  startDate?: string | null;
  startTime?: string | null;
  endDate?: string | null;
  endTime?: string | null;
  startAtUtc?: Date | string | null;
  endAtUtc?: Date | string | null;
}

/** Convert a concrete IST calendar date/time to its absolute UTC instant. */
export function istScheduleToUtc(dateValue?: string | null, timeValue?: string | null, defaultTime = '00:00'): Date | null {
  if (!dateValue) return null;

  const date = toISODate(dateValue);
  const dateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const normalizedTime = normalizeTime(timeValue, defaultTime);
  if (!dateMatch || !normalizedTime) return null;

  const [, year, month, day] = dateMatch;
  const { hour, minute } = normalizedTime;
  const utcMs = Date.UTC(Number(year), Number(month) - 1, Number(day), hour, minute) - IST_OFFSET_MINUTES * 60_000;
  const result = new Date(utcMs);

  // Round-trip in the named timezone to reject invalid dates and out-of-range components.
  const istParts = getIstDateTimeParts(result);
  if (
    istParts.year !== Number(year) || istParts.month !== Number(month) || istParts.day !== Number(day) ||
    istParts.hour !== hour || istParts.minute !== minute
  ) return null;
  return result;
}

/** Resolve published and legacy schedule bounds without treating malformed data as unlimited. */
export function getAssessmentScheduleBounds(schedule: AssessmentScheduleLike): { start: ScheduleBound; end: ScheduleBound } {
  return {
    start: resolveBound(schedule.startDate, schedule.startTime, '00:00', 'Today', schedule.startAtUtc),
    end: resolveBound(schedule.endDate, schedule.endTime, '23:59', 'Open', schedule.endAtUtc),
  };
}

/** Shared schedule state for list display and server action eligibility. */
export function evaluateAssessmentSchedule(schedule: AssessmentScheduleLike, now: Date) {
  const bounds = getAssessmentScheduleBounds(schedule);
  const valid = bounds.start.state !== 'invalid' && bounds.end.state !== 'invalid';
  const startAt = bounds.start.state === 'bounded' ? bounds.start.instant : null;
  const endAt = bounds.end.state === 'bounded' ? bounds.end.instant : null;
  const isUpcoming = valid && startAt !== null && isScheduledForFuture(now, startAt);
  const isExpired = valid && endAt !== null && isAssessmentExpired(now, endAt, 0);
  const expiredForActions = valid && endAt !== null && isAssessmentExpired(now, endAt, 1);
  const canStart = valid && !isUpcoming && !expiredForActions;
  const canContinue = valid && !expiredForActions;
  return { valid, bounds, startAt, endAt, isUpcoming, isExpired, expiredForActions, canStart, canContinue };
}

export function getIstDateTimeParts(value: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: ASSESSMENT_SCHEDULE_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  return { year: part('year'), month: part('month'), day: part('day'), hour: part('hour'), minute: part('minute') };
}

function resolveBound(
  dateValue: string | null | undefined,
  timeValue: string | null | undefined,
  defaultTime: string,
  allowedUnboundedValue: 'Today' | 'Open',
  normalizedValue: Date | string | null | undefined,
): ScheduleBound {
  if (dateValue === allowedUnboundedValue) {
    return validDate(normalizedValue) ? { state: 'invalid', instant: null } : { state: 'unbounded', instant: null };
  }
  if (!dateValue || dateValue === 'Today' || dateValue === 'Open') return { state: 'invalid', instant: null };

  const legacyInstant = istScheduleToUtc(dateValue, timeValue, defaultTime);
  if (!legacyInstant) return { state: 'invalid', instant: null };

  const normalizedInstant = validDate(normalizedValue);
  if (normalizedInstant && normalizedInstant.getTime() !== legacyInstant.getTime()) {
    return { state: 'invalid', instant: null };
  }
  return { state: 'bounded', instant: normalizedInstant || legacyInstant };
}

function normalizeTime(value: string | null | undefined, defaultTime: string): { hour: number; minute: number } | null {
  const input = value === undefined || value === null || value.trim() === '' ? defaultTime : value.trim();
  const match = input.match(/^(\d{1,2}):(\d{2})(?:\s*([AP]M))?$/i);
  if (!match) return null;

  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const ampm = match[3]?.toUpperCase();
  if (minute > 59) return null;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    if (ampm === 'PM' && hour < 12) hour += 12;
    if (ampm === 'AM' && hour === 12) hour = 0;
  } else if (hour > 23) {
    return null;
  }
  return { hour, minute };
}

function validDate(value?: Date | string | null): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
