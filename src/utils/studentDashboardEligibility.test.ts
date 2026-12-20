import assert from 'node:assert/strict';
import test from 'node:test';
import type { StudentAssignmentView } from '../types.ts';
import { nextEligibilityRefreshDelay, scheduleEligibilityRefresh } from './studentDashboardEligibility.ts';

const card = (serverNow: string, startDate: string, startTime: string, endTime = '11:00 AM') => ({
  status: 'NOT_STARTED', serverNow, startDate, startTime, endDate: startDate, endTime,
}) as StudentAssignmentView;

test('upcoming assessment wakes at its IST start and later uses the new server result', () => {
  const upcoming = card('2026-12-15T04:29:30.000Z', '2026-12-15', '10:00 AM');
  assert.equal(nextEligibilityRefreshDelay([upcoming]), 30_000);
  const available = { ...upcoming, serverNow: '2026-12-15T04:30:00.000Z', canStart: true, isUpcoming: false };
  assert.equal(nextEligibilityRefreshDelay([available]), 3_660_000);
});

test('end display and action grace each get one refresh, then stop', () => {
  const available = card('2026-12-15T05:29:30.000Z', '2026-12-15', '10:00 AM', '11:00 AM');
  assert.equal(nextEligibilityRefreshDelay([available]), 90_000);
  const displayExpired = { ...available, serverNow: '2026-12-15T05:31:00.000Z', isExpired: true, canStart: true };
  assert.equal(nextEligibilityRefreshDelay([displayExpired]), 60_000);
  const closed = { ...displayExpired, serverNow: '2026-12-15T05:32:00.000Z', canStart: false };
  assert.equal(nextEligibilityRefreshDelay([closed]), null);
});

test('multiple assessments schedule only the nearest boundary and ignore invalid or terminal rows', () => {
  const now = '2026-12-15T04:29:00.000Z';
  const later = card(now, '2026-12-15', '10:20 AM');
  const sooner = card(now, '2026-12-15', '10:05 AM');
  const completed: StudentAssignmentView = { ...card(now, '2026-12-15', '10:01 AM'), status: 'COMPLETED' };
  const invalid = card(now, 'invalid', '10:00 AM');
  assert.equal(nextEligibilityRefreshDelay([later, completed, invalid, sooner]), 360_000);
});

test('timer fires once and cleanup cancels it; missing server time does not use device time', () => {
  let callback: (() => void) | undefined;
  let delay = 0;
  let cancelled = false;
  let refreshes = 0;
  const timers = {
    schedule(fn: () => void, ms: number) { callback = fn; delay = ms; return 1 as unknown as ReturnType<typeof setTimeout>; },
    cancel() { cancelled = true; callback = undefined; },
  };
  const stop = scheduleEligibilityRefresh([card('2026-12-15T04:29:30.000Z', '2026-12-15', '10:00 AM')], () => refreshes++, timers);
  assert.equal(delay, 30_000);
  callback?.();
  assert.equal(refreshes, 1);
  stop();
  assert.equal(cancelled, true);
  const missingTime = card('', '2026-12-15', '10:00 AM');
  assert.equal(nextEligibilityRefreshDelay([missingTime]), null);
});

test('default browser timers receive the global object when scheduled and cleared', () => {
  const originalSchedule = globalThis.setTimeout;
  const originalCancel = globalThis.clearTimeout;
  let scheduled = false;
  let cancelled = false;
  try {
    globalThis.setTimeout = function (this: typeof globalThis) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      scheduled = true;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    } as unknown as typeof setTimeout;
    globalThis.clearTimeout = function (this: typeof globalThis) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      cancelled = true;
    } as typeof clearTimeout;
    const stop = scheduleEligibilityRefresh(
      [card('2026-12-15T04:29:30.000Z', '2026-12-15', '10:00 AM')], () => {},
    );
    assert.equal(scheduled, true);
    stop();
    assert.equal(cancelled, true);
  } finally {
    globalThis.setTimeout = originalSchedule;
    globalThis.clearTimeout = originalCancel;
  }
});
