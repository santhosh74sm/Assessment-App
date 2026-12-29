/** Birthday dates are calendar dates; UTC provides one day boundary for client and server. */
export function birthdayBounds(now = new Date()): { min: string; max: string } {
  const max = now.toISOString().slice(0, 10);
  const year = Number(max.slice(0, 4)) - 120;
  const min = `${String(year).padStart(4, '0')}${max.slice(4)}`;
  return { min, max };
}

export function validStudentBirthday(value: unknown, now = new Date()): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > days[month - 1]) return false;
  const { min, max } = birthdayBounds(now);
  return value >= min && value <= max;
}
