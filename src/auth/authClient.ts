import type { AuthenticatedUser } from '../types.ts';

type Authenticated = { status: 'authenticated'; user: AuthenticatedUser; token?: string; csrfToken?: string };
export type AuthResult = Authenticated | { status: 'anonymous' | 'unavailable' | 'stale' };
type LockManagerLike = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };
const LOGOUT_PENDING_KEY = 'puzzles_logout_pending';
export type LogoutPendingStage = 'student' | 'auth';
export function getLogoutPendingStage(): LogoutPendingStage | null {
  try {
    const value = localStorage.getItem(LOGOUT_PENDING_KEY);
    return value === 'student' ? 'student' : value === 'auth' || value === '1' ? 'auth' : null;
  } catch { return null; }
}
export function setLogoutPendingStage(stage: LogoutPendingStage): void {
  try { localStorage.setItem(LOGOUT_PENDING_KEY, stage); } catch {}
}
export function clearLogoutPending(): void {
  try { localStorage.removeItem(LOGOUT_PENDING_KEY); } catch {}
}
export function isLogoutPending(): boolean {
  return getLogoutPendingStage() !== null;
}

function isUser(value: unknown): value is AuthenticatedUser {
  if (!value || typeof value !== 'object') return false;
  const user = value as Record<string, unknown>;
  return typeof user.id === 'string' && typeof user.username === 'string' &&
    (user.role === 'super_admin' || user.role === 'school_admin' || user.role === 'student') &&
    typeof user.mustChangePassword === 'boolean';
}

export function createAuthClient(options: {
  fetcher?: (url: string, init?: RequestInit) => Promise<Response>;
  locks?: LockManagerLike | null;
  pause?: (ms: number) => Promise<void>;
} = {}) {
  const fetcher = options.fetcher ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const locks = options.locks === undefined
    ? (typeof navigator !== 'undefined' ? navigator.locks : undefined)
    : options.locks;
  const pause = options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let generation = 0;
  let initialization: Promise<AuthResult> | null = null;
  let refreshing: Promise<AuthResult> | null = null;

  async function checkMe(): Promise<AuthResult> {
    if (isLogoutPending()) return { status: 'anonymous' };
    try {
      const response = await fetcher('/api/auth/me', { credentials: 'same-origin' });
      if (isLogoutPending()) return { status: 'anonymous' };
      if (response.status === 401) return { status: 'anonymous' };
      if (!response.ok) return { status: 'unavailable' };
      const user: unknown = await response.json();
      return isUser(user) ? {
        status: 'authenticated', user,
        token: typeof user.token === 'string' ? user.token : undefined,
        csrfToken: typeof user.csrfToken === 'string' ? user.csrfToken : undefined,
      } : { status: 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async function doRefresh(): Promise<AuthResult> {
    if (isLogoutPending()) return { status: 'anonymous' };
    try {
      const response = await fetcher('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
      if (isLogoutPending()) return { status: 'anonymous' };
      if (response.ok) {
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object') return { status: 'unavailable' };
        const data = body as Record<string, unknown>;
        if (!isUser(data.user)) return { status: 'unavailable' };
        return {
          status: 'authenticated', user: data.user,
          token: typeof data.token === 'string' ? data.token : undefined,
          csrfToken: typeof data.csrfToken === 'string' ? data.csrfToken : undefined,
        };
      }
      if (response.status !== 401) return { status: 'unavailable' };
      // A different tab may have rotated the cookie. Recheck after its response arrives.
      for (let attempt = 0; attempt < 2; attempt++) {
        const current = await checkMe();
        if (current.status !== 'anonymous') return current;
        if (attempt === 0) await pause(150);
      }
      return { status: 'anonymous' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  function refresh(): Promise<AuthResult> {
    if (refreshing) return refreshing;
    const started = generation;
    const work = (async (): Promise<AuthResult> => {
      const result = locks?.request
        ? await locks.request('puzzles-auth-refresh', async () => {
            const current = await checkMe();
            return current.status === 'anonymous' ? doRefresh() : current;
          })
        : await doRefresh();
      return started === generation ? result : { status: 'stale' };
    })().catch((): AuthResult => ({ status: 'unavailable' }));
    refreshing = work;
    void work.finally(() => { if (refreshing === work) refreshing = null; });
    return work;
  }

  function initialize(): Promise<AuthResult> {
    if (isLogoutPending()) return Promise.resolve({ status: 'anonymous' });
    if (initialization) return initialization;
    const started = generation;
    const work = (async (): Promise<AuthResult> => {
      const current = await checkMe();
      if (started !== generation) return { status: 'stale' };
      const result = current.status === 'anonymous' ? await refresh() : current;
      return started === generation ? result : { status: 'stale' };
    })();
    initialization = work;
    void work.finally(() => { if (initialization === work) initialization = null; });
    return work;
  }

  async function beginTransition(): Promise<void> {
    generation++;
    await Promise.allSettled([initialization, refreshing].filter((value): value is Promise<AuthResult> => value !== null));
  }

  return { initialize, refresh, beginTransition };
}

export const authClient = createAuthClient();
