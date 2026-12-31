import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDashboardScroll, captureStudentScroll, clampDashboardScroll, clearDashboardScroll, clearStudentScroll, readStudentRouteScroll, saveDashboardScroll, saveStudentScroll, takeDashboardScroll, takeStudentScroll } from './studentDashboardScroll.ts';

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

test('profile and dashboard positions are independent and account-bound', () => {
  const dashboard = saveStudentScroll({ fromStudentDashboard: true }, 'dashboard', 'student-a', 840, 100);
  const both = saveStudentScroll(dashboard, 'profile', 'student-a', 388, 100);
  assert.equal(takeStudentScroll(both, 'dashboard', 'student-a', 200, true), 840);
  assert.equal(takeStudentScroll(both, 'profile', 'student-a', 200, true), 388);
  assert.equal(takeStudentScroll(both, 'profile', 'student-b', 200, true), null);
  assert.equal(takeStudentScroll(both, 'profile', 'student-a', 100, true), null);
  assert.equal(takeStudentScroll(both, 'profile', 'student-a', 200, false), null);
  assert.equal(readStudentRouteScroll(both, 'profile', 'student-a'), 388);
  assert.equal(readStudentRouteScroll(both, 'profile', 'student-b'), null);
  assert.equal(takeStudentScroll(saveStudentScroll(null, 'profile', 'student-a', 0, 100), 'profile', 'student-a', 200, true), 0);
  assert.equal(clampDashboardScroll(388, 500, 768), 0);
  assert.equal(clampDashboardScroll(388, 900, 768), 132);
  assert.equal(takeStudentScroll(saveStudentScroll(null, 'profile', 'student-a', Number.NaN, 100), 'profile', 'student-a', 200, true), null);
  assert.deepEqual(clearStudentScroll(both, 'profile'), dashboard);
  assert.equal(takeStudentScroll(clearStudentScroll(both, 'dashboard'), 'profile', 'student-a', 200, true), 388);
});

test('profile scroll capture reports the latest position and cleans up its listener', () => {
  let now = 0;
  let pending: (() => void) | null = null;
  const positions: number[] = [];
  const target = Object.assign(new EventTarget(), {
    scrollY: 0,
    history: { state: null as unknown, replaceState(state: unknown) { this.state = state; } },
    performance: { timeOrigin: 100, now: () => now },
    setTimeout(callback: () => void) { pending = callback; return 1; },
    clearTimeout() { pending = null; },
  });
  let allowed = true;
  const stop = captureStudentScroll(target as unknown as Window, 'profile', 'student-a', () => allowed, (y) => positions.push(y));
  target.scrollY = 280;
  target.dispatchEvent(new Event('scroll'));
  assert.equal(takeStudentScroll(target.history.state, 'profile', 'student-a', 200, true), 280);
  now = 100;
  target.scrollY = 388;
  target.dispatchEvent(new Event('scroll'));
  assert.deepEqual(positions, [280, 388]);
  (pending as (() => void) | null)?.();
  assert.equal(takeStudentScroll(target.history.state, 'profile', 'student-a', 200, true), 388);
  allowed = false;
  target.scrollY = 420;
  target.dispatchEvent(new Event('scroll'));
  assert.deepEqual(positions, [280, 388]);
  stop();
  target.scrollY = 500;
  target.dispatchEvent(new Event('scroll'));
  assert.deepEqual(positions, [280, 388]);
});
