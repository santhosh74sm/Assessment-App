import { getAssessmentScheduleBounds } from '../../shared/date-time/schedule.ts';
import type { StudentAssignmentView } from '../types.ts';

/** Server time anchors the wake-up; the next API response decides eligibility. */
export function nextEligibilityRefreshDelay(tests: StudentAssignmentView[]): number | null {
  const serverNow = tests[0]?.serverNow ? Date.parse(tests[0].serverNow) : NaN;
  if (!Number.isFinite(serverNow)) return null;
  let next = Infinity;
  for (const test of tests) {
    if (test.status !== 'NOT_STARTED' && test.status !== 'IN_PROGRESS') continue;
    const { start, end } = getAssessmentScheduleBounds(test);
    if (start.state === 'invalid' || end.state === 'invalid') continue;
    if (test.status === 'NOT_STARTED' && start.state === 'bounded') {
      const startMinute = Math.ceil(start.instant.getTime() / 60_000) * 60_000;
      if (startMinute > serverNow) next = Math.min(next, startMinute);
    }
    if (end.state === 'bounded') {
      const endMinute = Math.floor(end.instant.getTime() / 60_000) * 60_000;
      for (const boundary of [endMinute + 60_000, endMinute + 120_000]) {
        if (boundary > serverNow) next = Math.min(next, boundary);
      }
    }
  }
  return Number.isFinite(next) ? Math.min(2_147_483_647, Math.max(1, next - serverNow)) : null;
}

export function scheduleEligibilityRefresh(
  tests: StudentAssignmentView[],
  refresh: () => void,
  timers: {
    schedule: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
    cancel: (timer: ReturnType<typeof setTimeout>) => void;
  } = {
    schedule: (callback, delay) => globalThis.setTimeout(callback, delay),
    cancel: (timer) => globalThis.clearTimeout(timer),
  },
): () => void {
  const delay = nextEligibilityRefreshDelay(tests);
  if (delay === null) return () => {};
  const timer = timers.schedule(refresh, delay);
  return () => timers.cancel(timer);
}
