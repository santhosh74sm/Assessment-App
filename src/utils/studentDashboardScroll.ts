const scrollStateKey = '__puzzlesStudentDashboardScroll';

type DashboardScrollSnapshot = { studentId: string; y: number; documentTimeOrigin: number };

function stateObject(state: unknown): Record<string, unknown> {
  return state !== null && typeof state === 'object' && !Array.isArray(state)
    ? state as Record<string, unknown>
    : {};
}

export function saveDashboardScroll(state: unknown, studentId: string, y: number, documentTimeOrigin: number): Record<string, unknown> {
  return { ...stateObject(state), [scrollStateKey]: { studentId, y: Math.max(0, y), documentTimeOrigin } };
}

export function takeDashboardScroll(state: unknown, studentId: string, documentTimeOrigin: number, isReload: boolean): number | null {
  const snapshot = stateObject(state)[scrollStateKey] as Partial<DashboardScrollSnapshot> | undefined;
  if (!isReload || !snapshot || snapshot.studentId !== studentId || snapshot.documentTimeOrigin === documentTimeOrigin ||
      typeof snapshot.y !== 'number' || !Number.isFinite(snapshot.y) || snapshot.y < 0) return null;
  return snapshot.y;
}

export function clearDashboardScroll(state: unknown): unknown {
  if (!Object.prototype.hasOwnProperty.call(stateObject(state), scrollStateKey)) return state;
  const next = { ...stateObject(state) };
  delete next[scrollStateKey];
  return next;
}

export function discardDashboardScrollSnapshot(): void {
  const current = window.history.state;
  const cleared = clearDashboardScroll(current);
  if (cleared !== current) window.history.replaceState(cleared, '');
}

export function clampDashboardScroll(y: number, scrollHeight: number, viewportHeight: number): number {
  return Math.min(y, Math.max(0, scrollHeight - viewportHeight));
}

// Keep a snapshot in the current history entry before navigation begins. The
// pagehide write remains a final flush, but is no longer the only capture path.
export function captureDashboardScroll(target: Window, studentId: string, canCapture: () => boolean): () => void {
  let lastWrite = -Infinity;
  let timer: number | null = null;
  const save = () => {
    if (!canCapture()) return;
    target.history.replaceState(saveDashboardScroll(target.history.state, studentId, target.scrollY, target.performance.timeOrigin), '');
    lastWrite = target.performance.now();
  };
  const onScroll = () => {
    if (!canCapture()) return;
    const remaining = 500 - (target.performance.now() - lastWrite);
    if (remaining <= 0) {
      if (timer !== null) target.clearTimeout(timer);
      timer = null;
      save();
    } else if (timer === null) {
      timer = target.setTimeout(() => { timer = null; save(); }, remaining);
    }
  };
  target.addEventListener('scroll', onScroll, { passive: true });
  return () => {
    target.removeEventListener('scroll', onScroll);
    if (timer !== null) target.clearTimeout(timer);
  };
}
