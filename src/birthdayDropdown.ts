import { validDateOfBirth } from './studentProfile.ts';

export type BirthdayParts = { day: string; month: string; year: string };
export const emptyBirthdayParts = (): BirthdayParts => ({ day: '', month: '', year: '' });

export function birthdayPartsFromDate(value: string, today: string): BirthdayParts {
  if (!validDateOfBirth(value, today)) return emptyBirthdayParts();
  const [year, month, day] = value.split('-');
  return { day, month, year };
}

export function birthdayYears(min: string, max: string): string[] {
  return Array.from({ length: Number(max.slice(0, 4)) - Number(min.slice(0, 4)) + 1 },
    (_, index) => String(Number(max.slice(0, 4)) - index).padStart(4, '0'));
}

export function birthdayMonths(year: string, min: string, max: string): string[] {
  return Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0'))
    .filter((month) => !year || (`${year}-${month}` >= min.slice(0, 7) && `${year}-${month}` <= max.slice(0, 7)));
}

export function birthdayDays(year: string, month: string, min: string, max: string): string[] {
  if (!year || !month) return Array.from({ length: 31 }, (_, index) => String(index + 1).padStart(2, '0'));
  if (!birthdayMonths(year, min, max).includes(month)) return [];
  const y = Number(year);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(month) - 1];
  if (!daysInMonth) return [];
  return Array.from({ length: daysInMonth }, (_, index) => String(index + 1).padStart(2, '0'))
    .filter((day) => `${year}-${month}-${day}` >= min && `${year}-${month}-${day}` <= max);
}

export function changeBirthdayPart(parts: BirthdayParts, part: keyof BirthdayParts, value: string, min: string, max: string): BirthdayParts {
  const next = { ...parts, [part]: value };
  if (next.month && !birthdayMonths(next.year, min, max).includes(next.month)) {
    next.month = '';
    next.day = '';
  }
  if (next.day && !birthdayDays(next.year, next.month, min, max).includes(next.day)) next.day = '';
  return next;
}

export function birthdayFromParts(parts: BirthdayParts, min: string, max: string): string {
  if (!parts.year || !parts.month || !parts.day || !birthdayDays(parts.year, parts.month, min, max).includes(parts.day)) return '';
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return validDateOfBirth(date, max) ? date : '';
}
