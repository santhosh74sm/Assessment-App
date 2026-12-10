export {
  to12Hour,
  to24Hour,
  toISODate,
  formatDateDDMMYYYY,
  formatDateTime12H,
  formatAvailabilityWindow,
  parse12HourComponents,
  isScheduledForFuture,
  isAssessmentExpired,
} from '../../shared/date-time/index.ts';

/**
 * Returns current local date in "YYYY-MM-DD" format
 */
export function getLocalTodayDate(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns a future local date (default 7 days ahead) in "YYYY-MM-DD" format
 */
export function getLocalFutureDate(daysAhead: number = 7): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns current local time in 12-hour AM/PM format (e.g. "11:11 AM")
 */
export function getLocalCurrentTime12H(): string {
  const d = new Date();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
}
