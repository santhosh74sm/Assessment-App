import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDashboardScroll, clampDashboardScroll, clearDashboardScroll, saveDashboardScroll, takeDashboardScroll } from './studentDashboardScroll.ts';

test('dashboard position is available only for a reload of the same student', () => {
  const state = saveDashboardScroll({ unrelated: 'kept' }, 'student-a', 840, 100);
  assert.equal(takeDashboardScroll(state, 'student-a', 200, true), 840);
  assert.equal(takeDashboardScroll(state, 'student-b', 200, true), null);
  assert.equal(takeDashboardScroll(state, 'student-a', 100, true), null);
  assert.equal(takeDashboardScroll(state, 'student-a', 200, false), null);
  assert.deepEqual(clearDashboardScroll(state), { unrelated: 'kept' });
});

test('top and changed content restore to a valid position', () => {
  const top = saveDashboardScroll(null, 'student-a', 0, 100);
  assert.equal(takeDashboardScroll(top, 'student-a', 200, true), 0);
  assert.equal(clampDashboardScroll(840, 1100, 768), 332);
  assert.equal(clampDashboardScroll(840, 500, 768), 0);
  assert.equal(clampDashboardScroll(0, 1100, 768), 0);
  assert.equal(takeDashboardScroll(saveDashboardScroll(null, 'student-a', Number.NaN, 100), 'student-a', 200, true), null);
});

test('scrolling saves a position before reload and a later document can read it', () => {
  let now = 0;
  let writeCount = 0;
  let pending: (() => void) | null = null;
  const target = Object.assign(new EventTarget(), {
    scrollY: 0,
    history: { state: null as unknown, replaceState(state: unknown) { this.state = state; writeCount++; } },
    performance: { timeOrigin: 100, now: () => now },
    setTimeout(callback: () => void) { pending = callback; return 1; },
    clearTimeout() { pending = null; },
  });
  const stop = captureDashboardScroll(target as unknown as Window, 'student-a', () => true);
  target.scrollY = 388;
  target.dispatchEvent(new Event('scroll'));
  assert.equal(writeCount, 1);
  assert.equal(takeDashboardScroll(target.history.state, 'student-a', 200, true), 388);
  now = 100;
  target.scrollY = 420;
  target.dispatchEvent(new Event('scroll'));
  assert.equal(writeCount, 1);
  (pending as (() => void) | null)?.();
  assert.equal(takeDashboardScroll(target.history.state, 'student-a', 200, true), 420);
  stop();
  now = 1000;
  target.scrollY = 500;
  target.dispatchEvent(new Event('scroll'));
  assert.equal(writeCount, 2);
});
