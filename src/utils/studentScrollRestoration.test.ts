import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDashboardScroll, captureStudentScroll, clampStudentScroll, clearDashboardScroll, clearStudentScroll, discardAllStudentScrollSnapshots, readStudentRouteScroll, saveDashboardScroll, saveStudentScroll, takeDashboardScroll, takeStudentScroll } from './studentScrollRestoration.ts';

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
  assert.equal(clampStudentScroll(840, 1100, 768), 332);
  assert.equal(clampStudentScroll(840, 500, 768), 0);
  assert.equal(clampStudentScroll(0, 1100, 768), 0);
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
  assert.equal(clampStudentScroll(388, 500, 768), 0);
  assert.equal(clampStudentScroll(388, 900, 768), 132);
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

test('edit scroll restores only for its student and route, including a confirmed reload', () => {
  const dashboard = saveStudentScroll(null, 'dashboard', 'student-a', 720, 100);
  const profile = saveStudentScroll(dashboard, 'profile', 'student-a', 380, 100);
  const all = saveStudentScroll(profile, 'edit', 'student-a', 510, 100);
  assert.equal(takeStudentScroll(all, 'edit', 'student-a', 200, true), 510);
  assert.equal(takeStudentScroll(all, 'edit', 'student-b', 200, true), null);
  assert.equal(takeStudentScroll(all, 'edit', 'student-a', 100, true), null);
  assert.equal(takeStudentScroll(all, 'edit', 'student-a', 200, false), null);
  assert.equal(readStudentRouteScroll(all, 'edit', 'student-a'), 510);
  assert.equal(readStudentRouteScroll(all, 'profile', 'student-a'), 380);
  assert.equal(readStudentRouteScroll(all, 'dashboard', 'student-a'), 720);
  assert.equal(clampStudentScroll(510, 900, 600), 300);
  assert.deepEqual(clearStudentScroll(all, 'edit'), profile);
  assert.equal(takeStudentScroll(saveStudentScroll(null, 'edit', 'student-a', 0, 100), 'edit', 'student-a', 200, true), 0);
});

test('edit scroll capture persists position before reload and does not write for another route', () => {
  let now = 0;
  const target = Object.assign(new EventTarget(), {
    scrollY: 0,
    history: { state: null as unknown, replaceState(state: unknown) { this.state = state; } },
    performance: { timeOrigin: 100, now: () => now },
    setTimeout(callback: () => void) { return setTimeout(callback, 500) as unknown as number; },
    clearTimeout(timer: number) { clearTimeout(timer); },
  });
  let editVisible = true;
  const stop = captureStudentScroll(target as unknown as Window, 'edit', 'student-a', () => editVisible);
  target.scrollY = 388;
  target.dispatchEvent(new Event('scroll'));
  assert.equal(takeStudentScroll(target.history.state, 'edit', 'student-a', 200, true), 388);
  editVisible = false;
  now = 600;
  target.scrollY = 550;
  target.dispatchEvent(new Event('scroll'));
  assert.equal(readStudentRouteScroll(target.history.state, 'edit', 'student-a'), 388);
  stop();
});

test('logout cleanup clears all three route snapshots but retains other history state', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const history = {
    state: saveStudentScroll(saveStudentScroll(saveStudentScroll({ studentNavigationIndex: 3 }, 'dashboard', 'student-a', 720, 100), 'profile', 'student-a', 380, 100), 'edit', 'student-a', 510, 100),
    replaceState(state: unknown) { this.state = state as typeof this.state; },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { history } });
  try {
    discardAllStudentScrollSnapshots();
    assert.deepEqual(history.state, { studentNavigationIndex: 3 });
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
