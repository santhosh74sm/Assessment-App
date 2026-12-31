/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Compass, Home, Sun, Moon, Monitor, LogOut, RotateCcw, LoaderCircle } from 'lucide-react';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { LoginPage } from './components/LoginPage';
import puzzleSplash from './assets/images/puzzle-splash-no-dots.webp';

// Lazy-loaded dashboards for code splitting & initial bundle optimization (PERF-LOW-01)
const SuperAdminDashboard = lazy(() =>
  import('./components/SuperAdminDashboard.tsx').then((m) => ({ default: m.SuperAdminDashboard }))
);
const StudentPortal = lazy(() =>
  import('./components/StudentPortal.tsx').then((m) => ({ default: m.StudentPortal }))
);
const ForcePasswordModal = lazy(() =>
  import('./components/ForcePasswordModal.tsx').then((m) => ({ default: m.ForcePasswordModal }))
);

function DashboardLoadingFallback() {
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <div className="puzzle-splash" role="status" aria-label="Loading workspace">
      {imageFailed ? (
        <span className="puzzle-splash__fallback" aria-hidden="true">Loading workspace...</span>
      ) : (
        <div className="puzzle-splash__frame">
          <img
            className="puzzle-splash__art"
            src={puzzleSplash}
            alt=""
            width="1254"
            height="1254"
            decoding="async"
            fetchPriority="high"
            onError={() => setImageFailed(true)}
          />
          <span className="puzzle-splash__dots" aria-hidden="true">
            <span className="puzzle-splash__dot" />
            <span className="puzzle-splash__dot" />
            <span className="puzzle-splash__dot" />
          </span>
        </div>
      )}
    </div>
  );
}

function isValidFrontendRoute(pathname: string): boolean {
  if (!pathname) return true;
  // Normalize consecutive slashes (e.g. "//..." or "///...")
  const normalized = pathname.replace(/\/+/g, '/').toLowerCase();
  return normalized === '/' || normalized === '/index.html' || normalized === '/student/profile' || normalized === '/student/profile/edit';
}

function NotFoundView({ onNavigateHome }: { onNavigateHome: () => void }) {
  const { theme, setTheme } = useTheme();
  const [countdown, setCountdown] = useState(8);

  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          onNavigateHome();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [onNavigateHome]);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col justify-center items-center px-4 py-20 sm:p-6 relative antialiased">
      {/* Theme Switcher in Top Right */}
      <div className="absolute top-4 right-4 z-20 flex items-center p-1 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs">
        <button
          type="button"
          onClick={() => setTheme('light')}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            theme === 'light'
              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-2xs'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
          }`}
          title="Light"
          aria-label="Light theme"
        >
          <Sun className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Light</span>
        </button>
        <button
          type="button"
          onClick={() => setTheme('dark')}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            theme === 'dark'
              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-2xs'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
          }`}
          title="Dark"
          aria-label="Dark theme"
        >
          <Moon className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Dark</span>
        </button>
        <button
          type="button"
          onClick={() => setTheme('system')}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
            theme === 'system'
              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-2xs'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
          }`}
          title="System"
          aria-label="System theme"
        >
          <Monitor className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">System</span>
        </button>
      </div>

      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-8 shadow-xl text-center space-y-6">
        <div className="w-16 h-16 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/60 flex items-center justify-center mx-auto shadow-xs">
          <Compass className="w-8 h-8 animate-spin" style={{ animationDuration: '12s' }} />
        </div>

        <div className="space-y-2">
          <span className="inline-block px-3 py-1 rounded-full bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-400 font-mono text-xs font-bold tracking-wider uppercase">
            Error 404
          </span>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Page Not Found
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Sorry, the page youâ€™re looking for could not be found.
          </p>
        </div>

        <div className="space-y-3 pt-2">
          <button
            type="button"
            onClick={onNavigateHome}
            className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-semibold text-sm transition-all shadow-md hover:shadow-indigo-500/25 flex items-center justify-center gap-2 cursor-pointer"
          >
            <Home className="w-4 h-4" />
            <span>Return to Application Home</span>
          </button>
          <p className="text-xs text-slate-400 dark:text-slate-500">
            Automatically redirecting to home in <span className="font-mono font-medium text-slate-600 dark:text-slate-300">{countdown}s</span>...
          </p>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
}

import { getCsrfToken, setCsrfToken } from './utils/csrf.ts';
import { authClient, isLogoutPending, getLogoutPendingStage, setLogoutPendingStage, clearLogoutPending, setAuthenticatedSession, getAuthenticatedTokenVersion, getAuthenticatedSessionKey, publishConfirmedLogout, subscribeConfirmedLogout, subscribePossibleSessionInvalidation } from './auth/authClient.ts';
import { discardAllStudentScrollSnapshots } from './utils/studentScrollRestoration.ts';
import type { ValidatedAuthenticatedUser, ApiErrorResponse } from './types.ts';
import type { VerifiedPasswordSession } from './components/ForcePasswordModal.tsx';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAuthenticatedUser(value: unknown): value is ValidatedAuthenticatedUser {
  return isRecord(value) &&
    typeof value.id === 'string' && value.id.trim().length > 0 &&
    typeof value.username === 'string' &&
    (value.role === 'super_admin' || value.role === 'student') &&
    typeof value.mustChangePassword === 'boolean';
}

type LoginSession = { status: 'authenticated'; user: ValidatedAuthenticatedUser; token: string; csrfToken: string } |
  { status: 'anonymous' | 'unavailable' };

async function checkLoginSession(): Promise<LoginSession> {
  const controller = new AbortController();
  let rejectDeadline!: (error: Error) => void;
  const deadline = new Promise<never>((_, reject) => { rejectDeadline = reject; });
  const timeout = setTimeout(() => {
    controller.abort();
    rejectDeadline(new Error('Session check timed out'));
  }, 3000);
  try {
    const response = await Promise.race([deadline,
      fetch('/api/auth/me', { credentials: 'same-origin', signal: controller.signal })]);
    if (response.status === 401) return { status: 'anonymous' };
    if (!response.ok) return { status: 'unavailable' };
    const data: unknown = await Promise.race([deadline, response.json()]);
    if (!isAuthenticatedUser(data) || !isRecord(data) ||
        typeof data.token !== 'string' || typeof data.csrfToken !== 'string') return { status: 'unavailable' };
    return { status: 'authenticated', user: data, token: data.token, csrfToken: data.csrfToken };
  } catch {
    return { status: 'unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}

function AppContent() {
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname);
  const currentPathRef = useRef(currentPath);
  currentPathRef.current = currentPath;
  const editNavigationGuard = useRef<((proceed: () => void) => boolean) | null>(null);
  const historyIndex = useRef(typeof window.history.state?.studentNavigationIndex === 'number' ? window.history.state.studentNavigationIndex as number : 0);
  const ignoreReturnPop = useRef(false);
  const allowNextPop = useRef(false);
  // SEC-05: In-memory token only (never persisted to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<ValidatedAuthenticatedUser | null>(null);
  const [isSessionChecking, setIsSessionChecking] = useState(true);
  const [logoutPending, setLogoutPending] = useState(() => isLogoutPending());
  const logoutBusyRef = useRef(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  // Track browser history changes to handle back/forward navigation accurately
  useEffect(() => {
    window.history.replaceState({ ...(window.history.state ?? {}), studentNavigationIndex: historyIndex.current }, '');
    const handlePopState = () => {
      if (ignoreReturnPop.current) { ignoreReturnPop.current = false; return; }
      const nextIndex = typeof window.history.state?.studentNavigationIndex === 'number' ? window.history.state.studentNavigationIndex as number : historyIndex.current - 1;
      const delta = nextIndex - historyIndex.current || -1;
      if (!allowNextPop.current && currentPathRef.current.toLowerCase() === '/student/profile/edit' &&
          window.location.pathname.toLowerCase() !== '/student/profile/edit' &&
          editNavigationGuard.current?.(() => { allowNextPop.current = true; window.history.go(delta); })) {
        ignoreReturnPop.current = true;
        window.history.go(-delta);
        return;
      }
      allowNextPop.current = false;
      historyIndex.current = nextIndex;
      setCurrentPath(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleNavigateHome = () => {
    window.history.replaceState(null, '', '/');
    setCurrentPath('/');
  };
  const handleNavigateProfile = () => {
    historyIndex.current = typeof window.history.state?.studentNavigationIndex === 'number' ? window.history.state.studentNavigationIndex : 0;
    window.history.pushState({ fromStudentDashboard: true, studentNavigationIndex: ++historyIndex.current }, '', '/student/profile');
    setCurrentPath('/student/profile');
  };
  const handleNavigateEditProfile = () => {
    historyIndex.current = typeof window.history.state?.studentNavigationIndex === 'number' ? window.history.state.studentNavigationIndex : 0;
    window.history.pushState({ fromStudentProfile: true, studentNavigationIndex: ++historyIndex.current }, '', '/student/profile/edit');
    setCurrentPath('/student/profile/edit');
  };
  const handleBackFromEditProfile = () => {
    if (window.history.state?.fromStudentProfile) window.history.back();
    else { window.history.replaceState({ ...(window.history.state ?? {}), fromStudentProfile: false }, '', '/student/profile'); setCurrentPath('/student/profile'); }
  };
  const handleBackFromProfile = () => {
    if (window.history.state?.fromStudentDashboard) window.history.back();
    else handleNavigateHome();
  };

  // Login form state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginFormKey, setLoginFormKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loginAccountMismatch, setLoginAccountMismatch] = useState<string | null>(null);
  const loginPendingRef = useRef(false);
  const loginRequestId = useRef(0);
  const sessionIdentityRef = useRef(0);
  const verificationRef = useRef<Promise<void> | null>(null);
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const loginCancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    ++loginRequestId.current;
    loginCancelRef.current?.();
    loginCancelRef.current = null;
    loginPendingRef.current = false;
  }, []);

  // Forgot Password state
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [forgotUsername, setForgotUsername] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);
  const [forgotError, setForgotError] = useState<string | null>(null);

  // SEC-05: Restore session on initial load via HttpOnly cookie and handle refresh
  useEffect(() => {
    let active = true;
    const identity = sessionIdentityRef.current;
    // Purge any legacy localStorage token
    try {
      localStorage.removeItem('puzzles_token');
      localStorage.removeItem('puzzles_user');
    } catch (_) {}

    // Verify session via secure HttpOnly cookie
    void authClient.initialize().then((result) => {
      if (!active || identity !== sessionIdentityRef.current || isLogoutPending()) return;
      if (result.status === 'authenticated') {
        setAuthenticatedSession(result.user.id, result.token);
        setCurrentUser(result.user);
        if (result.csrfToken) setCsrfToken(result.csrfToken);
        if (result.token) setToken(result.token);
      } else if (result.status === 'anonymous') {
        discardAllStudentScrollSnapshots();
        setAuthenticatedSession(null);
        setCurrentUser(null);
        setToken(null);
      }
    }).finally(() => { if (active) setIsSessionChecking(false); });
    return () => { active = false; };
  }, []);

  // Cross-tab events and definitive API failures are hints; only the cookie-backed
  // session check may replace or clear the mounted account.
  useEffect(() => {
    let mounted = true;
    const verify = () => {
      if (!currentUserRef.current || isLogoutPending()) return;
      if (verificationRef.current) return verificationRef.current;
      const identity = sessionIdentityRef.current;
      const tokenVersion = getAuthenticatedTokenVersion();
      const work = (async () => {
        let session = await checkLoginSession();
        if (session.status === 'anonymous') {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          const refreshed = await Promise.race([
            authClient.refresh(),
            new Promise<{ status: 'unavailable' }>((resolve) => {
              timeout = setTimeout(() => resolve({ status: 'unavailable' }), 3000);
            }),
          ]).finally(() => { if (timeout) clearTimeout(timeout); });
          if (refreshed.status === 'authenticated') {
            const checked = await checkLoginSession();
            session = checked.status === 'anonymous' ? { status: 'unavailable' } : checked;
          } else {
            session = { status: refreshed.status === 'anonymous' ? 'anonymous' : 'unavailable' };
          }
        }
        if (!mounted || identity !== sessionIdentityRef.current ||
            tokenVersion !== getAuthenticatedTokenVersion() || isLogoutPending()) return;
        if (session.status === 'unavailable') return;
        if (session.status === 'authenticated') {
          if (session.user.role === 'student' && currentUserRef.current?.id !== session.user.id) {
            discardAllStudentScrollSnapshots();
            window.scrollTo(0, 0);
          }
          setAuthenticatedSession(session.user.id, session.token);
          setCsrfToken(session.csrfToken);
          setToken(session.token);
          setCurrentUser(session.user);
          return;
        }
        ++sessionIdentityRef.current;
        ++loginRequestId.current;
        loginCancelRef.current?.();
        authClient.invalidate();
        discardAllStudentScrollSnapshots();
        setAuthenticatedSession(null);
        setCsrfToken(null);
        setToken(null);
        setCurrentUser(null);
        setLoginAccountMismatch(null);
        setIsSessionChecking(false);
      })();
      verificationRef.current = work;
      void work.finally(() => { if (verificationRef.current === work) verificationRef.current = null; });
      return work;
    };
    const onReturn = () => { if (document.visibilityState === 'visible') verify(); };
    const unsubscribeLogout = subscribeConfirmedLogout(verify);
    const unsubscribeInvalidation = subscribePossibleSessionInvalidation(verify);
    window.addEventListener('focus', verify);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      mounted = false;
      unsubscribeLogout();
      unsubscribeInvalidation();
      window.removeEventListener('focus', verify);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginPendingRef.current) return;
    loginPendingRef.current = true;
    const requestId = ++loginRequestId.current;
    const identity = ++sessionIdentityRef.current;
    setError(null);
    setLoading(true);
    const controller = new AbortController();
    let rejectDeadline!: (error: Error) => void;
    const deadline = new Promise<never>((_, reject) => { rejectDeadline = reject; });
    const cancel = () => { controller.abort(); rejectDeadline(new Error('Sign-in cancelled')); };
    loginCancelRef.current = cancel;
    const timeout = setTimeout(() => { controller.abort(); rejectDeadline(new Error('Sign-in timed out')); }, 15000);
    let postSent = false;
    let definiteFailure = false;
    const intendedUsername = username;
    let verification: LoginSession | null = null;
    const acceptSession = (session: Extract<LoginSession, { status: 'authenticated' }>) => {
      ++sessionIdentityRef.current;
      discardAllStudentScrollSnapshots();
      if (session.user.role === 'student') {
        handleNavigateHome();
        window.scrollTo(0, 0);
      }
      const intended = intendedUsername.trim().toLowerCase();
      const matching = session.user.username.toLowerCase() === intended ||
        session.user.uniqueStudentId?.toLowerCase() === intended;
      setCsrfToken(session.csrfToken);
      setToken(session.token);
      setAuthenticatedSession(session.user.id, session.token);
      setCurrentUser(session.user);
      setLoginAccountMismatch(matching ? null : session.user.username);
      try {
        localStorage.removeItem('puzzles_token');
        localStorage.removeItem('puzzles_user');
      } catch (_) {}
      setUsername('');
      setPassword('');
      setShowPassword(false);
      setError(null);
      setLoginFormKey((k) => k + 1);
    };
    try {
      const res = await Promise.race([deadline, (async () => {
        await authClient.beginTransition();
        if (controller.signal.aborted || requestId !== loginRequestId.current || identity !== sessionIdentityRef.current) throw new Error('Sign-in cancelled');
        postSent = true;
        return fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        signal: controller.signal,
        });
      })()]);

      definiteFailure = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 429;
      const responseBody: unknown = await Promise.race([deadline, res.json().catch(() => ({}))]);
      const data = isRecord(responseBody) ? responseBody : {};
      if (!res.ok) {
        throw new Error(
          (typeof data.error === 'string' ? data.error : undefined) ||
            (res.status === 503
              ? 'Database service is temporarily unavailable. Please try again shortly.'
              : 'Username or password is incorrect.')
        );
      }

      if (!isAuthenticatedUser(data.user)) throw new Error('Authentication response did not include a valid user profile.');
      if (requestId !== loginRequestId.current || identity !== sessionIdentityRef.current) return;
      verification = await checkLoginSession();
      if (requestId !== loginRequestId.current || identity !== sessionIdentityRef.current) return;
      if (verification.status !== 'authenticated') throw new Error('Unable to verify the sign-in session. Please try again.');
      acceptSession(verification);
    } catch (err: unknown) {
      if (requestId !== loginRequestId.current || identity !== sessionIdentityRef.current) return;
      if (postSent && !definiteFailure) {
        const session = verification ?? await checkLoginSession();
        if (requestId !== loginRequestId.current || identity !== sessionIdentityRef.current) return;
        if (session.status === 'authenticated') {
          acceptSession(session);
        } else {
          setError('Unable to confirm sign-in. Check your connection and try again.');
        }
        return;
      }
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.toLowerCase().includes('failed to fetch') ||
        msg.toLowerCase().includes('networkerror')
      ) {
        setError('Unable to reach the server. Please check your network connection or try again later.');
      } else if (
        msg.toLowerCase().includes('authentication') ||
        msg.toLowerCase().includes('credential') ||
        msg.toLowerCase().includes('invalid username')
      ) {
        setError('Username or password is incorrect.');
      } else {
        setError(msg || 'Something went wrong. Please try again.');
      }
    } finally {
      clearTimeout(timeout);
      if (loginCancelRef.current === cancel) loginCancelRef.current = null;
      if (requestId === loginRequestId.current) {
        loginPendingRef.current = false;
        setLoading(false);
      }
    }
  };

  const handleForgotPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setForgotError(null);
    setForgotMessage(null);

    const trimmed = forgotUsername.trim();
    if (!trimmed) {
      setForgotError('Please enter your Username or Student ID');
      return;
    }

    setForgotLoading(true);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: trimmed }),
      });
      const data = await res.json().catch(() => ({})) as ApiErrorResponse;
      if (!res.ok) {
        throw new Error(
          data.error ||
            (res.status === 503
              ? 'Database service is temporarily unavailable. Please try again shortly.'
              : 'Failed to submit reset request.')
        );
      }
      setForgotMessage(
        data.message ||
          'Please contact your Super Admin. The Super Admin will provide you with a temporary password. Use the temporary password to log in and create a new password.'
      );
    } catch (err: unknown) {
      setForgotError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setForgotLoading(false);
    }
  };

  const handleLogout = async () => {
    if (logoutBusyRef.current) return;
    logoutBusyRef.current = true;
    discardAllStudentScrollSnapshots();
    if (currentUser?.role === 'student') window.scrollTo(0, 0);
    ++sessionIdentityRef.current;
    ++loginRequestId.current;
    loginCancelRef.current?.();
    setLogoutBusy(true);
    setLogoutPending(true);
    let stage = getLogoutPendingStage();
    if (!stage) {
      stage = currentUser?.role === 'student' ? 'student' : 'auth';
      setLogoutPendingStage(stage);
    }
    const initialToken = token;
    setAuthenticatedSession(null);
    setToken(null);
    setCurrentUser(null);
    try {
      await authClient.beginTransition();
      let accessToken = initialToken;
      let csrfToken = getCsrfToken();
      let refreshed = false;
      const fetchLogoutWithTimeout = async (path: string, init: RequestInit) => {
        const controller = new AbortController();
        let rejectDeadline!: (error: Error) => void;
        const deadline = new Promise<never>((_, reject) => { rejectDeadline = reject; });
        const timeout = setTimeout(() => {
          controller.abort();
          rejectDeadline(new Error('Logout request timed out.'));
        }, 15000);
        try {
          return await Promise.race([deadline, fetch(path, { ...init, signal: controller.signal })]);
        } finally {
          clearTimeout(timeout);
        }
      };
      const postLogout = (path: string) => fetchLogoutWithTimeout(path, {
        method: 'POST', credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        },
      });
      const requestLogout = async (path: string) => {
        let response = await postLogout(path);
        if ((response.status === 401 || response.status === 409) && !refreshed) {
          // Explicit sign-out recovery only. A valid refresh cookie may outlive the access token.
          refreshed = true;
          const refreshResponse = await fetchLogoutWithTimeout('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
          if (refreshResponse.ok) {
            const data = await refreshResponse.json().catch(() => null);
            if (isRecord(data) && typeof data.token === 'string' && typeof data.csrfToken === 'string') {
              accessToken = data.token;
              csrfToken = data.csrfToken;
              response = await postLogout(path);
            }
          }
        }
        return response;
      };
      const confirmLogoutResponse = async (response: Response) => {
        if (!response.ok || response.status !== 200) return false;
        const body = await response.json().catch(() => null);
        return isRecord(body) && body.success === true;
      };
      const completeLogout = () => {
        setCsrfToken(null);
        clearLogoutPending();
        setLogoutPending(false);
        try {
          localStorage.removeItem('puzzles_token');
          localStorage.removeItem('puzzles_user');
        } catch (_) {}
        setUsername('');
        setPassword('');
        setShowPassword(false);
        setError(null);
        setLoginAccountMismatch(null);
        setLoginFormKey((k) => k + 1);
        publishConfirmedLogout();
      };
      if (stage === 'student') {
        const studentResponse = await requestLogout('/api/student/logout');
        if (await confirmLogoutResponse(studentResponse)) {
          // Student logout also revokes the auth session and clears its cookies.
          completeLogout();
          return;
        }
        if (studentResponse.status !== 401) throw new Error('Student logout was not confirmed.');
        setLogoutPendingStage('auth');
      }
      const authResponse = await requestLogout('/api/auth/logout');
      if (!await confirmLogoutResponse(authResponse)) throw new Error('Authentication logout was not confirmed.');
      completeLogout();
    } catch (e) {
      console.error('Logout error', e);
    } finally {
      logoutBusyRef.current = false;
      setLogoutBusy(false);
    }
  };

  const handlePasswordChangeComplete = (session: VerifiedPasswordSession): boolean => {
    const active = currentUserRef.current;
    if (!active || active.id !== session.user.id || active.role !== session.user.role ||
        session.user.mustChangePassword || isLogoutPending()) return false;
    setToken(session.token);
    setAuthenticatedSession(active.id, session.token);
    setCsrfToken(session.csrfToken);
    setCurrentUser(session.user);
    return true;
  };

  const handlePasswordDifferentAccount = (expectedId: string, session: VerifiedPasswordSession): boolean => {
    if (currentUserRef.current?.id !== expectedId || session.user.id === expectedId || isLogoutPending()) return false;
    setToken(session.token);
    setAuthenticatedSession(session.user.id, session.token);
    setCsrfToken(session.csrfToken);
    setCurrentUser(session.user);
    setLoginAccountMismatch(session.user.username);
    return true;
  };

  if (logoutPending) {
    return (
      <main className="signout-recovery">
        <div className="signout-recovery-card">
          <span className="signout-recovery-icon" aria-hidden="true"><LogOut /></span>
          <h1>{logoutBusy ? 'Signing out…' : 'Sign-out incomplete'}</h1>
          <p role="status" aria-live="polite">
            {logoutBusy ? 'Please wait while we confirm your session has ended.' : "We couldn't confirm your session was signed out. Retry to finish signing out."}
          </p>
          <button type="button" disabled={logoutBusy} onClick={() => void handleLogout()}
            className="signout-recovery-retry">
            {logoutBusy ? <LoaderCircle className="signout-recovery-spinner" aria-hidden="true" /> : <RotateCcw aria-hidden="true" />}
            {logoutBusy ? 'Signing out…' : 'Retry Sign Out'}
          </button>
        </div>
        <svg className="signout-recovery-wave" viewBox="0 0 1440 150" preserveAspectRatio="none" aria-hidden="true"><path d="M0 45C170-15 244 150 451 83S716 20 907 89s280-90 533-43v104H0Z" /><path d="M0 93c172-55 211 90 431 25s264-64 466 5 329-88 543-12v39H0Z" /></svg>
      </main>
    );
  }

  // Unknown/invalid frontend URL guard:
  // Disallows rendering dashboards or the login form on arbitrary, unresolved URL paths.
  if (!isValidFrontendRoute(currentPath)) {
    return <NotFoundView onNavigateHome={handleNavigateHome} />;
  }

  // Initial session check loading state
  if (isSessionChecking && !currentUser) {
    return <DashboardLoadingFallback />;
  }

  if (currentUser && loginAccountMismatch) {
    return <main className="min-h-screen flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-3xl border p-8 text-center">
        <h1 className="text-2xl font-bold">Different account is signed in</h1>
        <p className="mt-3">This browser is signed in as {loginAccountMismatch}. Sign out before using another account.</p>
        <button type="button" onClick={() => void handleLogout()} className="mt-6 rounded-xl bg-indigo-600 px-4 py-3 text-white">Sign Out</button>
      </div>
    </main>;
  }

  if (currentUser && (currentPath.toLowerCase() === '/student/profile' || currentPath.toLowerCase() === '/student/profile/edit') && currentUser.role !== 'student' && !currentUser.mustChangePassword) {
    return <NotFoundView onNavigateHome={handleNavigateHome} />;
  }

  // If user is authenticated
  if (currentUser) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans">
        <Suspense fallback={<DashboardLoadingFallback />}>
          {/* Force Password Change Modal if first login */}
          {currentUser.mustChangePassword && (
            <ForcePasswordModal
              key={getAuthenticatedSessionKey(currentUser.id, token)}
              userId={currentUser.id}
              role={currentUser.role}
              username={currentUser.username}
              token={token}
              onSuccess={handlePasswordChangeComplete}
              onDifferentAccount={(session) => handlePasswordDifferentAccount(currentUser.id, session)}
              onReturnToSignIn={handleLogout}
            />
          )}

          {/* Role-based dashboard */}
          {currentUser.role === 'super_admin' && (
            <SuperAdminDashboard key={getAuthenticatedSessionKey(currentUser.id, token)} token={token || ''} currentUser={currentUser} onLogout={handleLogout} />
          )}


          {currentUser.role === 'student' && !currentUser.mustChangePassword && (
            <StudentPortal key={getAuthenticatedSessionKey(currentUser.id, token)} token={token || ''} user={currentUser} onLogout={handleLogout} profileRoute={currentPath.toLowerCase() === '/student/profile'} editRoute={currentPath.toLowerCase() === '/student/profile/edit'} onNavigateProfile={handleNavigateProfile} onBackFromProfile={handleBackFromProfile} onNavigateEditProfile={handleNavigateEditProfile} onBackFromEditProfile={handleBackFromEditProfile} onNavigateHome={handleNavigateHome} onRegisterEditGuard={(guard) => { editNavigationGuard.current = guard; }} onProfileSaved={(accountId, profile) => setCurrentUser((previous) => previous?.id === accountId && (previous.studentProfile?.revision ?? -1) <= profile.revision ? { ...previous, studentProfile: profile } : previous)} onStudentRefreshed={(accountId, fresh) => setCurrentUser((previous) => previous?.id === accountId && fresh.role === 'student' ? { ...previous, mustChangePassword: fresh.mustChangePassword ?? previous.mustChangePassword, studentProfile: (fresh.studentProfile?.revision ?? -1) >= (previous.studentProfile?.revision ?? -1) ? fresh.studentProfile : previous.studentProfile } : previous)} />
          )}
        </Suspense>
      </div>
    );
  }

  return <LoginPage
    showForgotPassword={showForgotPassword}
    error={error} forgotError={forgotError} forgotMessage={forgotMessage} loading={loading}
    forgotLoading={forgotLoading} username={username} setUsername={setUsername}
    password={password} setPassword={setPassword} showPassword={showPassword} setShowPassword={setShowPassword}
    forgotUsername={forgotUsername} setForgotUsername={setForgotUsername} loginFormKey={loginFormKey}
    onLogin={handleLogin} onForgot={handleForgotPasswordSubmit}
    onRecovery={() => { setShowForgotPassword(true); setForgotError(null); setForgotMessage(null); setForgotUsername(''); }}
    onBack={() => { setShowForgotPassword(false); setForgotError(null); setForgotMessage(null); }}
  />;
}
