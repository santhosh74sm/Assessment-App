import type { ValidatedAuthenticatedUser } from '../types.ts';
import { getCsrfToken, setCsrfToken } from '../utils/csrf.ts';

type Authenticated = { status: 'authenticated'; user: ValidatedAuthenticatedUser; token?: string; csrfToken?: string };
export type AuthResult = Authenticated | { status: 'anonymous' | 'unavailable' | 'stale' };
type LockManagerLike = { request<T>(name: string, callback: () => Promise<T>): Promise<T> };
const LOGOUT_PENDING_KEY = 'puzzles_logout_pending';
const CONFIRMED_LOGOUT_KEY = 'puzzles_confirmed_logout';
const CONFIRMED_LOGOUT_CHANNEL = 'puzzles-auth-lifecycle';
type LogoutEvent = { type: 'confirmed-logout'; id: string };

function isLogoutEvent(value: unknown): value is LogoutEvent {
  return Boolean(value && typeof value === 'object' &&
    (value as LogoutEvent).type === 'confirmed-logout' &&
    typeof (value as LogoutEvent).id === 'string' &&
    /^[0-9a-f-]{36}$/i.test((value as LogoutEvent).id));
}

export function publishConfirmedLogout(): void {
  let id: string;
  try {
    id = crypto.randomUUID();
  } catch {
    try {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    } catch { return; }
  }
  const event: LogoutEvent = { type: 'confirmed-logout', id };
  try {
    const channel = new BroadcastChannel(CONFIRMED_LOGOUT_CHANNEL);
    channel.postMessage(event);
    channel.close();
  } catch { /* Storage fallback below. */ }
  try { localStorage.setItem(CONFIRMED_LOGOUT_KEY, JSON.stringify(event)); } catch {}
}

export function subscribeConfirmedLogout(listener: () => void): () => void {
  const seenLogoutEvents = new Set<string>();
  const receive = (value: unknown) => {
    if (!isLogoutEvent(value) || seenLogoutEvents.has(value.id)) return;
    seenLogoutEvents.add(value.id);
    if (seenLogoutEvents.size > 64) seenLogoutEvents.delete(seenLogoutEvents.values().next().value!);
    listener();
  };
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CONFIRMED_LOGOUT_CHANNEL);
    channel.onmessage = (event) => receive(event.data);
  } catch { /* Storage listener remains available. */ }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CONFIRMED_LOGOUT_KEY || !event.newValue) return;
    try { receive(JSON.parse(event.newValue)); } catch {}
  };
  window.addEventListener('storage', onStorage);
  return () => {
    channel?.close();
    window.removeEventListener('storage', onStorage);
  };
}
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

function isUser(value: unknown): value is ValidatedAuthenticatedUser {
  if (!value || typeof value !== 'object') return false;
  const user = value as Record<string, unknown>;
  return typeof user.id === 'string' && user.id.trim().length > 0 && typeof user.username === 'string' &&
    (user.role === 'super_admin' || user.role === 'student') &&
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
  const pendingControllers = new Set<AbortController>();

  function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(new DOMException('Authentication transition cancelled', 'AbortError'));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new DOMException('Authentication transition cancelled', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
      void work.then(
        (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
        (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
      );
    });
  }

  async function checkMe(signal: AbortSignal): Promise<AuthResult> {
    if (isLogoutPending()) return { status: 'anonymous' };
    if (signal.aborted) return { status: 'unavailable' };
    try {
      const response = await abortable(fetcher('/api/auth/me', { credentials: 'same-origin', signal }), signal);
      if (isLogoutPending()) return { status: 'anonymous' };
      if (response.status === 401) return { status: 'anonymous' };
      if (!response.ok) return { status: 'unavailable' };
      const user: unknown = await abortable(response.json(), signal);
      return isUser(user) ? {
        status: 'authenticated', user,
        token: typeof user.token === 'string' ? user.token : undefined,
        csrfToken: typeof user.csrfToken === 'string' ? user.csrfToken : undefined,
      } : { status: 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async function doRefresh(signal: AbortSignal): Promise<AuthResult> {
    if (isLogoutPending()) return { status: 'anonymous' };
    if (signal.aborted) return { status: 'unavailable' };
    try {
      const response = await abortable(fetcher('/api/auth/refresh', { method: 'POST', credentials: 'same-origin', signal }), signal);
      if (isLogoutPending()) return { status: 'anonymous' };
      if (response.ok) {
        const body: unknown = await abortable(response.json(), signal);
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
      const failure: unknown = await abortable(response.json().catch(() => null), signal);
      const rotationUncertain = Boolean(failure && typeof failure === 'object' &&
        (failure as Record<string, unknown>).error === 'Refresh token has already been used or revoked. Please sign in again.');
      // A different tab may have rotated the cookie. Recheck after its response arrives.
      for (let attempt = 0; attempt < 2; attempt++) {
        const current = await checkMe(signal);
        if (current.status !== 'anonymous') return current;
        if (attempt === 0) await pause(150);
      }
      if (isLogoutPending()) return { status: 'anonymous' };
      // A rotation conflict also covers a winning response whose cookie has not arrived yet.
      return { status: rotationUncertain ? 'unavailable' : 'anonymous' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  function refresh(): Promise<AuthResult> {
    if (refreshing) return refreshing;
    const started = generation;
    const controller = new AbortController();
    pendingControllers.add(controller);
    const work = (async (): Promise<AuthResult> => {
      const result = locks?.request
        ? await abortable(locks.request('puzzles-auth-refresh', async () => {
            const current = await checkMe(controller.signal);
            return current.status === 'anonymous' ? doRefresh(controller.signal) : current;
          }), controller.signal)
        : await doRefresh(controller.signal);
      return started === generation ? result : { status: 'stale' };
    })().catch((): AuthResult => ({ status: 'unavailable' }));
    refreshing = work;
    void work.finally(() => { pendingControllers.delete(controller); if (refreshing === work) refreshing = null; });
    return work;
  }

  function initialize(): Promise<AuthResult> {
    if (isLogoutPending()) return Promise.resolve({ status: 'anonymous' });
    if (initialization) return initialization;
    const started = generation;
    const controller = new AbortController();
    pendingControllers.add(controller);
    const work = (async (): Promise<AuthResult> => {
      const current = await checkMe(controller.signal);
      if (started !== generation) return { status: 'stale' };
      const result = current.status === 'anonymous' ? await refresh() : current;
      return started === generation ? result : { status: 'stale' };
    })();
    initialization = work;
    void work.finally(() => { pendingControllers.delete(controller); if (initialization === work) initialization = null; });
    return work;
  }

  function invalidate(): void {
    generation++;
    for (const controller of pendingControllers) controller.abort();
  }

  async function beginTransition(): Promise<void> {
    invalidate();
    await Promise.allSettled([initialization, refreshing].filter((value): value is Promise<AuthResult> => value !== null));
  }

  return { initialize, refresh, beginTransition, invalidate };
}

export const authClient = createAuthClient();

let activeUserId: string | null = null;
let activeAccessToken: string | null = null;
let sessionEpoch = 0;
let tokenVersion = 0;
export function getAuthenticatedTokenVersion(): number { return tokenVersion; }
const invalidationListeners = new Set<() => void | Promise<void>>();
export function hasAuthenticatedSession(): boolean { return activeUserId !== null; }
export function subscribePossibleSessionInvalidation(listener: () => void | Promise<void>): () => void {
  invalidationListeners.add(listener);
  return () => { invalidationListeners.delete(listener); };
}
async function notifyPossibleSessionInvalidation(epoch: number): Promise<void> {
  if (epoch !== sessionEpoch || isLogoutPending()) return;
  await Promise.allSettled(Array.from(invalidationListeners, (listener) => Promise.resolve().then(listener)));
}
export function setAuthenticatedSession(userId: string | null, token?: string | null): void {
  const previous = tokenSession(activeAccessToken);
  const next = tokenSession(token || null);
  if (userId !== activeUserId || previous?.sid !== next?.sid) sessionEpoch++;
  if (activeAccessToken !== (userId ? token || null : null)) tokenVersion++;
  activeUserId = userId;
  activeAccessToken = userId ? token || null : null;
}

function tokenSession(token: string | null): { userId: string; sid: string } | null {
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.userId === 'string' && typeof payload.sid === 'string'
      ? { userId: payload.userId, sid: payload.sid } : null;
  } catch { return null; }
}
export function getAuthenticatedSessionKey(userId: string, token: string | null): string {
  return `${userId}:${tokenSession(token)?.sid || ''}`;
}

/** Retry only an access token expiry rejected by authentication middleware before route execution. */
export async function authenticatedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const path = String(input);
  const excluded = /^\/api\/(?:auth\/(?:login|logout|refresh|forgot-password|change-password)|student\/logout)(?:[/?]|$)/.test(path);
  if (excluded) return fetch(input, init);
  if (isLogoutPending()) throw new Error('Sign-out in progress.');
  const method = (init.method || 'GET').toUpperCase();
  const body = init.body;
  const replayable = method === 'GET' || method === 'HEAD' || body == null ||
    typeof body === 'string' || body instanceof URLSearchParams ||
    (typeof FormData !== 'undefined' && body instanceof FormData) ||
    (typeof Blob !== 'undefined' && body instanceof Blob) || body instanceof ArrayBuffer;
  const initialUserId = activeUserId;
  const initialEpoch = sessionEpoch;
  const headers = new Headers(init.headers);
  const originalSession = tokenSession(headers.get('Authorization')?.replace(/^Bearer\s+/i, '') || activeAccessToken);
  const activeSession = tokenSession(activeAccessToken);
  if (originalSession && activeSession &&
      (originalSession.userId !== activeSession.userId || originalSession.sid !== activeSession.sid)) {
    throw new Error('Authentication session changed.');
  }
  if (activeAccessToken && originalSession?.userId === initialUserId) headers.set('Authorization', `Bearer ${activeAccessToken}`);
  const sentToken = headers.get('Authorization')?.replace(/^Bearer\s+/i, '') || null;
  const response = await fetch(input, { ...init, headers });
  if (response.status !== 401 || !initialUserId || isLogoutPending() || init.signal?.aborted || initialEpoch !== sessionEpoch) return response;
  const errorBody = await response.clone().json().catch(() => null);
  if (errorBody?.code !== 'ACCESS_TOKEN_EXPIRED') {
    await notifyPossibleSessionInvalidation(initialEpoch);
    return response;
  }
  if (!replayable) return response;
  const currentSession = tokenSession(activeAccessToken);
  if (activeAccessToken && activeAccessToken !== sentToken && originalSession && currentSession &&
      originalSession.userId === currentSession.userId && originalSession.sid === currentSession.sid &&
      activeUserId === initialUserId && !isLogoutPending()) {
    headers.set('Authorization', `Bearer ${activeAccessToken}`);
    const latestCsrfToken = getCsrfToken();
    if (latestCsrfToken) headers.set('X-CSRF-Token', latestCsrfToken);
    const retried = await fetch(input, { ...init, headers });
    if (retried.status === 401 && !init.signal?.aborted) await notifyPossibleSessionInvalidation(initialEpoch);
    return retried;
  }
  const refreshed = await authClient.refresh();
  if (refreshed.status === 'anonymous') await notifyPossibleSessionInvalidation(initialEpoch);
  if (refreshed.status === 'authenticated' && refreshed.user.id !== initialUserId) await notifyPossibleSessionInvalidation(initialEpoch);
  if (refreshed.status !== 'authenticated' || refreshed.user.id !== initialUserId || initialEpoch !== sessionEpoch ||
      activeUserId !== initialUserId || isLogoutPending() || init.signal?.aborted) return response;
  const newSession = tokenSession(refreshed.token || null);
  if (!originalSession || !newSession || originalSession.userId !== newSession.userId || originalSession.sid !== newSession.sid) {
    await notifyPossibleSessionInvalidation(initialEpoch);
    return response;
  }
  if (refreshed.token) {
    if (activeAccessToken !== refreshed.token) tokenVersion++;
    activeAccessToken = refreshed.token;
    headers.set('Authorization', `Bearer ${refreshed.token}`);
  } else {
    headers.delete('Authorization');
  }
  if (refreshed.csrfToken) {
    setCsrfToken(refreshed.csrfToken);
    headers.set('X-CSRF-Token', refreshed.csrfToken);
  }
  const retried = await fetch(input, { ...init, headers });
  if (retried.status === 401 && !init.signal?.aborted) await notifyPossibleSessionInvalidation(initialEpoch);
  return retried;
}
