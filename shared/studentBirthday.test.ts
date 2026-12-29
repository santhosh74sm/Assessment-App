import test from 'node:test';
import assert from 'node:assert/strict';
import { birthdayBounds, validStudentBirthday } from './studentBirthday.ts';

test('birthday bounds cover exactly 120 UTC calendar years', () => {
  const now = new Date('2025-05-04T23:59:59.000Z');
  assert.deepEqual(birthdayBounds(now), { min: '1905-05-04', max: '2025-05-04' });
  for (const date of ['0555-05-04', '1800-01-01', '1905-05-03', '2025-05-05', '2025-02-29', '2025-04-31', '2025-5-04', '0000-01-01']) {
    assert.equal(validStudentBirthday(date, now), false, date);
  }
  for (const date of ['1905-05-04', '2025-05-04', '2024-02-29']) {
    assert.equal(validStudentBirthday(date, now), true, date);
  }
  assert.equal(validStudentBirthday('', now), false);
  assert.equal(validStudentBirthday(null, now), false);
});

test('leap-day bounds and time zones use the same UTC calendar date', () => {
  const leapDay = new Date('2024-02-29T23:30:00.000Z');
  assert.deepEqual(birthdayBounds(leapDay), { min: '1904-02-29', max: '2024-02-29' });
  assert.equal(validStudentBirthday('1904-02-29', leapDay), true);
  assert.equal(validStudentBirthday('1904-02-28', leapDay), false);
  assert.equal(validStudentBirthday('1900-02-29', leapDay), false);
  assert.equal(birthdayBounds(new Date('2025-05-04T23:30:00-02:00')).max, '2025-05-05');
});
