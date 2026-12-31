const dashboardScrollStateKey = '__puzzlesStudentDashboardScroll';
const profileScrollStateKey = '__puzzlesStudentProfileScroll';
const editScrollStateKey = '__puzzlesStudentEditProfileScroll';
export type StudentScrollView = 'dashboard' | 'profile' | 'edit';
const keyFor = (view: StudentScrollView) => view === 'dashboard' ? dashboardScrollStateKey : view === 'profile' ? profileScrollStateKey : editScrollStateKey;

type StudentScrollSnapshot = { studentId: string; y: number; documentTimeOrigin: number };

function stateObject(state: unknown): Record<string, unknown> {
  return state !== null && typeof state === 'object' && !Array.isArray(state)
    ? state as Record<string, unknown>
    : {};
}

export function saveStudentScroll(state: unknown, view: StudentScrollView, studentId: string, y: number, documentTimeOrigin: number): Record<string, unknown> {
  return { ...stateObject(state), [keyFor(view)]: { studentId, y: Math.max(0, y), documentTimeOrigin } };
}

function validSnapshot(state: unknown, view: StudentScrollView, studentId: string): StudentScrollSnapshot | null {
  const snapshot = stateObject(state)[keyFor(view)] as Partial<StudentScrollSnapshot> | undefined;
  return snapshot && snapshot.studentId === studentId && typeof snapshot.y === 'number' && Number.isFinite(snapshot.y) && snapshot.y >= 0 &&
    typeof snapshot.documentTimeOrigin === 'number' && Number.isFinite(snapshot.documentTimeOrigin)
    ? snapshot as StudentScrollSnapshot : null;
}

export function readStudentRouteScroll(state: unknown, view: StudentScrollView, studentId: string): number | null {
  return validSnapshot(state, view, studentId)?.y ?? null;
}

export function takeStudentScroll(state: unknown, view: StudentScrollView, studentId: string, documentTimeOrigin: number, isReload: boolean): number | null {
  const snapshot = validSnapshot(state, view, studentId);
  return isReload && snapshot && snapshot.documentTimeOrigin !== documentTimeOrigin ? snapshot.y : null;
}

export function clearStudentScroll(state: unknown, view: StudentScrollView): unknown {
  const key = keyFor(view);
  if (!Object.prototype.hasOwnProperty.call(stateObject(state), key)) return state;
  const next = { ...stateObject(state) };
  delete next[key];
  return next;
}

export function discardStudentScrollSnapshot(view: StudentScrollView): void {
  const current = window.history.state;
  const cleared = clearStudentScroll(current, view);
  if (cleared !== current) window.history.replaceState(cleared, '');
}

export function discardAllStudentScrollSnapshots(): void {
  const current = window.history.state;
  const cleared = clearStudentScroll(clearStudentScroll(clearStudentScroll(current, 'dashboard'), 'profile'), 'edit');
  if (cleared !== current) window.history.replaceState(cleared, '');
}

export const saveDashboardScroll = (state: unknown, studentId: string, y: number, documentTimeOrigin: number) => saveStudentScroll(state, 'dashboard', studentId, y, documentTimeOrigin);
export const takeDashboardScroll = (state: unknown, studentId: string, documentTimeOrigin: number, isReload: boolean) => takeStudentScroll(state, 'dashboard', studentId, documentTimeOrigin, isReload);
export const clearDashboardScroll = (state: unknown) => clearStudentScroll(state, 'dashboard');
export const discardDashboardScrollSnapshot = () => discardStudentScrollSnapshot('dashboard');

export function clampStudentScroll(y: number, scrollHeight: number, viewportHeight: number): number {
  return Math.min(y, Math.max(0, scrollHeight - viewportHeight));
}

// Keep a snapshot in the current history entry before navigation begins. The
// pagehide write remains a final flush, but is no longer the only capture path.
export function captureStudentScroll(target: Window, view: StudentScrollView, studentId: string, canCapture: () => boolean, onPosition?: (y: number) => void): () => void {
  let lastWrite = -Infinity;
  let timer: number | null = null;
  const save = () => {
    if (!canCapture()) return;
    target.history.replaceState(saveStudentScroll(target.history.state, view, studentId, target.scrollY, target.performance.timeOrigin), '');
    lastWrite = target.performance.now();
  };
  const onScroll = () => {
    if (!canCapture()) return;
    onPosition?.(target.scrollY);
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

export const captureDashboardScroll = (target: Window, studentId: string, canCapture: () => boolean) => captureStudentScroll(target, 'dashboard', studentId, canCapture);
