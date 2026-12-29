import assert from 'node:assert/strict';
import { test } from 'node:test';
import { birthdayDays, birthdayFromParts, birthdayMonths, birthdayPartsFromDate, birthdayYears, changeBirthdayPart, emptyBirthdayParts } from './birthdayDropdown.ts';

const min = '1905-05-04';
const max = '2025-05-04';

test('dropdown years descend across the inclusive 120-year range', () => {
  const years = birthdayYears(min, max);
  assert.equal(years.length, 121);
  assert.equal(years[0], '2025');
  assert.equal(years.at(-1), '1905');
  assert.equal(years.includes('0555'), false);
});

test('month and day choices honor partial boundary years', () => {
  assert.deepEqual(birthdayMonths('1905', min, max), ['05', '06', '07', '08', '09', '10', '11', '12']);
  assert.deepEqual(birthdayMonths('2025', min, max), ['01', '02', '03', '04', '05']);
  assert.deepEqual(birthdayDays('1905', '05', min, max).slice(0, 2), ['04', '05']);
  assert.deepEqual(birthdayDays('2025', '05', min, max), ['01', '02', '03', '04']);
  for (const [year, month] of [['', ''], ['2025', ''], ['', '05']]) {
    const days = birthdayDays(year, month, min, max);
    assert.equal(days.length, 31);
    assert.equal(days[0], '01');
    assert.equal(days.at(-1), '31');
  }
  assert.equal(birthdayDays('2024', '01', min, max).includes('31'), true);
  assert.equal(birthdayDays('2024', '04', min, max).includes('31'), false);
});

test('leap years and invalidating a selected day require reselection', () => {
  assert.equal(birthdayDays('2024', '02', min, max).includes('29'), true);
  assert.equal(birthdayDays('2023', '02', min, max).includes('29'), false);
  const leapDay = { year: '2024', month: '02', day: '29' };
  assert.deepEqual(changeBirthdayPart(leapDay, 'year', '2023', min, max), { year: '2023', month: '02', day: '' });
  assert.deepEqual(changeBirthdayPart({ year: '2024', month: '01', day: '31' }, 'month', '02', min, max), { year: '2024', month: '02', day: '' });
  assert.deepEqual(changeBirthdayPart({ year: '2024', month: '01', day: '31' }, 'month', '07', min, max), { year: '2024', month: '07', day: '31' });
  assert.deepEqual(changeBirthdayPart({ year: '1906', month: '02', day: '15' }, 'year', '1905', min, max), { year: '1905', month: '', day: '' });
  assert.deepEqual(changeBirthdayPart({ year: '1906', month: '05', day: '03' }, 'year', '1905', min, max), { year: '1905', month: '05', day: '' });
});

test('partial selections and Skip have no birthday; valid selections retain YYYY-MM-DD', () => {
  assert.equal(birthdayFromParts(emptyBirthdayParts(), min, max), '');
  assert.equal(birthdayFromParts({ year: '2024', month: '02', day: '' }, min, max), '');
  assert.equal(birthdayFromParts({ year: '', month: '', day: '31' }, min, max), '');
  assert.equal(birthdayFromParts({ year: '1905', month: '05', day: '03' }, min, max), '');
  assert.equal(birthdayFromParts({ year: '1905', month: '05', day: '04' }, min, max), min);
  assert.equal(birthdayFromParts({ year: '2025', month: '05', day: '04' }, min, max), max);
  assert.equal(birthdayFromParts({ year: '2024', month: '02', day: '29' }, min, max), '2024-02-29');
});

test('saved birthday restores to all three selects; legacy invalid date shows placeholders', () => {
  assert.deepEqual(birthdayPartsFromDate('2012-06-15', max), { year: '2012', month: '06', day: '15' });
  assert.deepEqual(birthdayPartsFromDate('0555-05-04', max), emptyBirthdayParts());
});
