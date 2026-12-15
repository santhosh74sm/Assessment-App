import '../../backend/testRuntime.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { isAssessmentExpired, isScheduledForFuture } from './availability.ts';
import { evaluateAssessmentSchedule, getAssessmentScheduleBounds, getIstDateTimeParts, istScheduleToUtc } from './schedule.ts';

const startAt = istScheduleToUtc('2026-12-15', '10:00 AM')!;
const endAt = istScheduleToUtc('2026-12-15', '11:00 PM')!;
const schedule = {
  startDate: '2026-12-15', startTime: '10:00 AM', startAtUtc: startAt,
  endDate: '2026-12-15', endTime: '11:00 PM', endAtUtc: endAt,
};

function previousMinuteComparison(now: Date, boundary: Date, relation: 'before' | 'after', graceMinutes: number): boolean {
  const minuteNow = Math.floor(now.getTime() / 60_000) * 60_000;
  const threshold = boundary.getTime() + (relation === 'before' ? -1 : 1) * graceMinutes * 60_000;
  return relation === 'before' ? minuteNow < threshold : minuteNow > threshold;
}

test('minute-floor comparisons match the previous server minute-string behavior', () => {
  for (const delta of [-180_001, -120_001, -60_001, -1, 0, 1, 59_999, 60_001, 119_999, 120_001]) {
    const now = new Date(startAt.getTime() + delta);
    assert.equal(isScheduledForFuture(now, startAt), previousMinuteComparison(now, startAt, 'before', 0));
  }
  for (const delta of [-60_001, -1, 0, 1, 59_999, 60_001, 119_999, 120_001]) {
    const now = new Date(endAt.getTime() + delta);
    assert.equal(isAssessmentExpired(now, endAt, 1), previousMinuteComparison(now, endAt, 'after', 1));
  }
});

test('assessment start is blocked before the exact scheduled minute and allowed at it', () => {
  for (const beforeBy of [120_000, 60_000, 1_000]) {
    const beforeStart = evaluateAssessmentSchedule(schedule, new Date(startAt.getTime() - beforeBy));
    assert.equal(beforeStart.isUpcoming, true);
    assert.equal(beforeStart.canStart, false);
  }

  const exactlyAtStart = evaluateAssessmentSchedule(schedule, startAt);
  assert.equal(exactlyAtStart.isUpcoming, false);
  assert.equal(exactlyAtStart.canStart, true);

  const afterStart = evaluateAssessmentSchedule(schedule, new Date(startAt.getTime() + 1_000));
  assert.equal(afterStart.canStart, true);
});

test('end grace preserves the previous one-minute threshold and minute rounding', () => {
  assert.equal(isAssessmentExpired(new Date(endAt.getTime() + 60_000), endAt, 1), false);
  assert.equal(isAssessmentExpired(new Date(endAt.getTime() + 119_999), endAt, 1), false);
  assert.equal(isAssessmentExpired(new Date(endAt.getTime() + 120_000), endAt, 1), true);
});

test('student-list upcoming/expired status uses zero grace', () => {
  const beforeStart = evaluateAssessmentSchedule(schedule, new Date(startAt.getTime() - 1));
  const atStart = evaluateAssessmentSchedule(schedule, startAt);
  const justAfterEnd = evaluateAssessmentSchedule(schedule, new Date(endAt.getTime() + 1_000));
  const nextMinute = evaluateAssessmentSchedule(schedule, new Date(endAt.getTime() + 60_000));
  assert.equal(beforeStart.isUpcoming, true);
  assert.equal(atStart.isUpcoming, false);
  assert.equal(justAfterEnd.isExpired, false);
  assert.equal(nextMinute.isExpired, true); // Zero-grace display uses the old minute-rounded comparison.
});

test('student-list canStart policy matches backend exact-start policy', () => {
  const beforeStart = evaluateAssessmentSchedule(schedule, new Date(startAt.getTime() - 1_000));
  assert.equal(beforeStart.canStart, false);
  assert.equal(beforeStart.isUpcoming, true);

  const atStart = evaluateAssessmentSchedule(schedule, startAt);
  assert.equal(atStart.canStart, true);
  assert.equal(atStart.isUpcoming, false);

  const endGrace = evaluateAssessmentSchedule(schedule, new Date(endAt.getTime() + 60_000));
  assert.equal(endGrace.isExpired, true); // Display says expired while action grace remains active.
  assert.equal(endGrace.canStart, true);
});

test('student-list continuation and answer/submit expiry share the same end policy', () => {
  const withinGrace = evaluateAssessmentSchedule(schedule, new Date(endAt.getTime() + 60_000));
  const beyondGrace = evaluateAssessmentSchedule(schedule, new Date(endAt.getTime() + 120_000));
  assert.equal(withinGrace.canContinue, true);
  assert.equal(withinGrace.expiredForActions, false);
  assert.equal(beyondGrace.canContinue, false);
  assert.equal(beyondGrace.expiredForActions, true);
});

test('Today and Open remain valid unbounded schedule values', () => {
  const bounds = getAssessmentScheduleBounds({ startDate: 'Today', endDate: 'Open' });
  assert.equal(bounds.start.state, 'unbounded');
  assert.equal(bounds.end.state, 'unbounded');
  assert.equal(evaluateAssessmentSchedule({ startDate: 'Today', endDate: 'Open' }, new Date()).canStart, true);
});

test('missing start and end times use their documented defaults', () => {
  assert.equal(istScheduleToUtc('2026-12-15', undefined)?.toISOString(), '2026-12-14T18:30:00.000Z');
  assert.equal(istScheduleToUtc('2026-12-15', undefined, '23:59')?.toISOString(), '2026-12-15T18:29:00.000Z');
  assert.equal(getAssessmentScheduleBounds({ startDate: '2026-12-15', endDate: '2026-12-15' }).start.state, 'bounded');
});

test('malformed calendar dates and times are rejected', () => {
  assert.equal(istScheduleToUtc('2026-02-30', '10:00 AM'), null);
  assert.equal(istScheduleToUtc('2026-12-15', '25:00'), null);
  assert.equal(istScheduleToUtc('2026-12-15', '10:60 AM'), null);
});

test('malformed legacy start schedule fails closed', () => {
  const result = evaluateAssessmentSchedule({ startDate: 'not-a-date', startTime: '10:00 AM', endDate: 'Open' }, new Date());
  assert.equal(result.valid, false);
  assert.equal(result.canStart, false);
  assert.equal(getAssessmentScheduleBounds({ startDate: 'not-a-date', endDate: 'Open' }).start.state, 'invalid');
});

test('malformed legacy end schedule fails closed', () => {
  const result = evaluateAssessmentSchedule({ startDate: 'Today', endDate: '2026-12-15', endTime: 'bad-time' }, new Date());
  assert.equal(result.valid, false);
  assert.equal(result.canStart, false);
  assert.equal(result.canContinue, false);
  assert.equal(getAssessmentScheduleBounds({ startDate: 'Today', endDate: '2026-12-15', endTime: 'bad-time' }).end.state, 'invalid');
});

test('valid legacy IST schedule resolves consistently with its UTC instant', () => {
  const legacy = getAssessmentScheduleBounds({ startDate: '2026-12-15', startTime: '10:00 AM', endDate: '2026-12-15', endTime: '11:00 PM' });
  assert.equal(legacy.start.state, 'bounded');
  assert.equal(legacy.end.state, 'bounded');
  if (legacy.start.state === 'bounded') {
    assert.equal(legacy.start.instant.toISOString(), '2026-12-15T04:30:00.000Z');
    assert.deepEqual(getIstDateTimeParts(legacy.start.instant), { year: 2026, month: 12, day: 15, hour: 10, minute: 0 });
  }
  if (legacy.end.state === 'bounded') assert.equal(legacy.end.instant.toISOString(), '2026-12-15T17:30:00.000Z');
});
