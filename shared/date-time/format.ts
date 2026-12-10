/**
 * Converts any time string (24-hour "HH:mm" or existing 12-hour "hh:mm AM/PM")
 * into normalized 12-hour format "hh:mm AM/PM" with 2-digit padded hour.
 * Examples:
 * - "00:00" -> "12:00 AM"
 * - "00:01" -> "12:01 AM"
 * - "10:30" -> "10:30 AM"
 * - "11:59" -> "11:59 AM"
 * - "12:00" -> "12:00 PM"
 * - "12:01" -> "12:01 PM"
 * - "14:45" -> "02:45 PM"
 * - "23:59" -> "11:59 PM"
 * - "10:30 AM" -> "10:30 AM"
 * - "02:45 PM" -> "02:45 PM"
 */
export function to12Hour(timeStr?: string | null): string {
  if (!timeStr) return '12:00 AM';
  const trimmed = String(timeStr).trim();
  if (!trimmed) return '12:00 AM';

  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?:\s*([AP]M))?$/i);
  if (!match) return trimmed;

  let hours = parseInt(match[1], 10);
  const minutes = match[2];
  const existingAmpm = match[3]?.toUpperCase();

  if (existingAmpm === 'AM' || existingAmpm === 'PM') {
    let normHours = hours;
    if (normHours === 0) normHours = 12;
    if (normHours > 12) {
      normHours = normHours % 12;
      if (normHours === 0) normHours = 12;
    }
    return `${String(normHours).padStart(2, '0')}:${minutes} ${existingAmpm}`;
  }

  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
}

/**
 * Converts any time string (12-hour "hh:mm AM/PM" or 24-hour "HH:mm")
 * into normalized 24-hour format "HH:mm" for accurate ISO comparison.
 * Examples:
 * - "12:00 AM" -> "00:00"
 * - "12:01 AM" -> "00:01"
 * - "10:30 AM" -> "10:30"
 * - "11:59 AM" -> "11:59"
 * - "12:00 PM" -> "12:00"
 * - "12:01 PM" -> "12:01"
 * - "02:45 PM" -> "14:45"
 * - "11:59 PM" -> "23:59"
 * - "00:00"    -> "00:00"
 * - "23:59"    -> "23:59"
 */
export function to24Hour(timeStr?: string | null): string {
  if (!timeStr) return '00:00';
  const trimmed = String(timeStr).trim();
  if (!trimmed) return '00:00';

  const ampmMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?:\s*([AP]M))?$/i);
  if (!ampmMatch) return trimmed;

  let hours = parseInt(ampmMatch[1], 10);
  const minutes = ampmMatch[2];
  const ampm = ampmMatch[3]?.toUpperCase();

  if (ampm === 'PM') {
    if (hours < 12) hours += 12;
  } else if (ampm === 'AM') {
    if (hours === 12) hours = 0;
  }
  return `${String(hours).padStart(2, '0')}:${minutes}`;
}

/** Normalizes any date string (YYYY-MM-DD or DD-MM-YYYY) into ISO "YYYY-MM-DD". */
export function toISODate(dateStr?: string | null): string {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();
  const ymdMatch = trimmed.match(/^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})$/);
  if (ymdMatch) {
    const year = ymdMatch[1];
    const month = ymdMatch[2].padStart(2, '0');
    const day = ymdMatch[3].padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const month = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3];
    return `${year}-${month}-${day}`;
  }
  return trimmed;
}

/** Format date string into "DD-MM-YYYY"; handles "YYYY-MM-DD", "DD-MM-YYYY", etc. */
export function formatDateDDMMYYYY(dateStr?: string | null): string {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();
  const ymdMatch = trimmed.match(/^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})$/);
  if (ymdMatch) {
    const year = ymdMatch[1];
    const month = ymdMatch[2].padStart(2, '0');
    const day = ymdMatch[3].padStart(2, '0');
    return `${day}-${month}-${year}`;
  }
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const month = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3];
    return `${day}-${month}-${year}`;
  }
  return trimmed;
}

/** Format date and time into "DD-MM-YYYY hh:mm AM/PM". */
export function formatDateTime12H(dateStr?: string | null, timeStr?: string | null): string {
  const d = formatDateDDMMYYYY(dateStr);
  const t = to12Hour(timeStr);
  if (d && t) return `${d} ${t}`;
  if (d) return d;
  if (t) return t;
  return '';
}

/**
 * Format test availability window, e.g. "05-10-2026 10:00 AM → 12-10-2026 11:59 PM".
 */
export function formatAvailabilityWindow(
  startDate?: string | null,
  startTime?: string | null,
  endDate?: string | null,
  endTime?: string | null
): string {
  const sDate = formatDateDDMMYYYY(startDate);
  const sTime = to12Hour(startTime);
  const eDate = formatDateDDMMYYYY(endDate);
  const eTime = to12Hour(endTime);

  const startPart = [sDate, sTime].filter(Boolean).join(' ');
  const endPart = [eDate, eTime].filter(Boolean).join(' ');

  if (startPart && endPart) {
    return `${startPart} → ${endPart}`;
  }
  if (startPart) return startPart;
  if (endPart) return endPart;
  return 'Not configured';
}

/** Deconstructs a time string into 12-hour components. */
export function parse12HourComponents(timeStr?: string | null): {
  hour: string;
  minute: string;
  period: 'AM' | 'PM';
} {
  const normalized = to12Hour(timeStr);
  const match = normalized.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (match) {
    return {
      hour: match[1].padStart(2, '0'),
      minute: match[2],
      period: match[3].toUpperCase() as 'AM' | 'PM',
    };
  }
  return {
    hour: '12',
    minute: '00',
    period: 'AM',
  };
}
