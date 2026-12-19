/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Compass, Home, Layers, Sun, Moon, Monitor } from 'lucide-react';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { LoginPage } from './components/LoginPage';

// Lazy-loaded dashboards for code splitting & initial bundle optimization (PERF-LOW-01)
const SuperAdminDashboard = lazy(() =>
  import('./components/SuperAdminDashboard.tsx').then((m) => ({ default: m.SuperAdminDashboard }))
);
const SchoolAdminDashboard = lazy(() =>
  import('./components/SchoolAdminDashboard.tsx').then((m) => ({ default: m.SchoolAdminDashboard }))
);
const StudentPortal = lazy(() =>
  import('./components/StudentPortal.tsx').then((m) => ({ default: m.StudentPortal }))
);
const ForcePasswordModal = lazy(() =>
  import('./components/ForcePasswordModal.tsx').then((m) => ({ default: m.ForcePasswordModal }))
);

function DashboardLoadingFallback() {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-6 text-slate-900 dark:text-white">
      <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center text-white shadow-xs mb-3">
        <Layers className="w-5 h-5 animate-pulse text-white" />
      </div>
      <p className="text-xs font-medium text-slate-600 dark:text-slate-400 font-mono tracking-wider">
        Loading workspace...
      </p>
    </div>
  );
}

function isValidFrontendRoute(pathname: string): boolean {
  if (!pathname) return true;
  // Normalize consecutive slashes (e.g. "//..." or "///...")
  const normalized = pathname.replace(/\/+/g, '/').toLowerCase();
  return normalized === '/' || normalized === '/index.html';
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
import { authClient, isLogoutPending, getLogoutPendingStage, setLogoutPendingStage, clearLogoutPending, setAuthenticatedSession } from './auth/authClient.ts';
import type { AuthenticatedUser, ApiErrorResponse } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAuthenticatedUser(value: unknown): value is AuthenticatedUser {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.username === 'string' &&
    (value.role === 'super_admin' || value.role === 'school_admin' || value.role === 'student') &&
    typeof value.mustChangePassword === 'boolean';
}

function AppContent() {
  const { theme, setTheme } = useTheme();
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname);
  // SEC-05: In-memory token only (never persisted to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthenticatedUser | null>(null);
  const [isSessionChecking, setIsSessionChecking] = useState(true);
  const [logoutPending, setLogoutPending] = useState(() => isLogoutPending());
  const logoutBusyRef = useRef(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  // Track browser history changes to handle back/forward navigation accurately
  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(window.location.pathname);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleNavigateHome = () => {
    window.history.replaceState(null, '', '/');
    setCurrentPath('/');
  };

  // Login & Setup form state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loginFormKey, setLoginFormKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [setupMode, setSetupMode] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(true);

  // Forgot Password state
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [forgotUsername, setForgotUsername] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);
  const [forgotError, setForgotError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/auth/setup-status')
      .then((res) => res.json())
      .then((data) => {
        if (!data.hasUsers) {
          setSetupMode(true);
        }
      })
      .catch((err) => console.error('Setup check failed:', err))
      .finally(() => setCheckingSetup(false));
  }, []);

  // SEC-05: Restore session on initial load via HttpOnly cookie and handle refresh
  useEffect(() => {
    let active = true;
    // Purge any legacy localStorage token
    try {
      localStorage.removeItem('puzzles_token');
      localStorage.removeItem('puzzles_user');
    } catch (_) {}

    // Verify session via secure HttpOnly cookie
    void authClient.initialize().then((result) => {
      if (!active || isLogoutPending()) return;
      if (result.status === 'authenticated') {
        setAuthenticatedSession(result.user.id, result.token);
        setCurrentUser(result.user);
        if (result.csrfToken) setCsrfToken(result.csrfToken);
        if (result.token) setToken(result.token);
      } else if (result.status === 'anonymous') {
        setAuthenticatedSession(null);
        setCurrentUser(null);
        setToken(null);
      }
    }).finally(() => { if (active) setIsSessionChecking(false); });
    return () => { active = false; };
  }, []);

  const handleLoginOrSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      await authClient.beginTransition();
      const endpoint = setupMode ? '/api/auth/setup-first-admin' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      const responseBody: unknown = await res.json().catch(() => ({}));
      const data = isRecord(responseBody) ? responseBody : {};
      if (!res.ok) {
        throw new Error(
          (typeof data.error === 'string' ? data.error : undefined) ||
            (res.status === 503
              ? 'Database service is temporarily unavailable. Please try again shortly.'
              : 'Username or password is incorrect.')
        );
      }

      // SEC-05: In-memory session state only
      if (typeof data.csrfToken === 'string') setCsrfToken(data.csrfToken);
      if (!isAuthenticatedUser(data.user)) throw new Error('Authentication response did not include a valid user profile.');
      setToken(typeof data.token === 'string' ? data.token : null);
      setAuthenticatedSession(data.user.id, typeof data.token === 'string' ? data.token : null);
      setCurrentUser(data.user);
      try {
        localStorage.removeItem('puzzles_token');
        localStorage.removeItem('puzzles_user');
      } catch (_) {}

      // Reset login form fields completely
      setUsername('');
      setPassword('');
      setShowPassword(false);
      setError(null);
      setLoginFormKey((k) => k + 1);
    } catch (err: unknown) {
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
      setLoading(false);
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
      const postLogout = (path: string) => fetch(path, {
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
          const refreshResponse = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
          if (refreshResponse.ok) {
            const data = await refreshResponse.json();
            if (typeof data.token === 'string' && typeof data.csrfToken === 'string') {
              accessToken = data.token;
              csrfToken = data.csrfToken;
              response = await postLogout(path);
            }
          }
        }
        return response;
      };
      const completeLogout = () => {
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
        setLoginFormKey((k) => k + 1);
      };
      if (stage === 'student') {
        const studentResponse = await requestLogout('/api/student/logout');
        if (studentResponse.ok) {
          // Student logout also revokes the auth session and clears its cookies.
          completeLogout();
          return;
        }
        if (studentResponse.status !== 401) throw new Error('Student logout was not confirmed.');
        setLogoutPendingStage('auth');
      }
      const authResponse = await requestLogout('/api/auth/logout');
      if (!authResponse.ok || authResponse.status !== 200) throw new Error('Authentication logout was not confirmed.');
      completeLogout();
    } catch (e) {
      console.error('Logout error', e);
    } finally {
      logoutBusyRef.current = false;
      setLogoutBusy(false);
    }
  };

  const handlePasswordChangeComplete = (newToken?: string, newCsrfToken?: string) => {
    if (newToken) setToken(newToken);
    if (currentUser && newToken) setAuthenticatedSession(currentUser.id, newToken);
    if (newCsrfToken) setCsrfToken(newCsrfToken);
    if (currentUser) {
      setCurrentUser({ ...currentUser, mustChangePassword: false });
    }
  };

  if (logoutPending) {
    return (
      <main className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center shadow-xl">
          <h1 className="text-2xl font-bold">{logoutBusy ? 'Signing out…' : 'Sign-out incomplete'}</h1>
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
            {logoutBusy ? 'Please wait while we confirm your session has ended.' : "We couldn't confirm your session was signed out. Retry to finish signing out."}
          </p>
          <button type="button" disabled={logoutBusy} onClick={() => void handleLogout()}
            className="mt-6 w-full rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60">
            {logoutBusy ? 'Signing out…' : 'Retry Sign Out'}
          </button>
        </div>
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

  // If user is authenticated
  if (currentUser) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans">
        <Suspense fallback={<DashboardLoadingFallback />}>
          {/* Force Password Change Modal if first login */}
          {currentUser.mustChangePassword && (
            <ForcePasswordModal
              username={currentUser.username}
              token={token}
              onSuccess={handlePasswordChangeComplete}
            />
          )}

          {/* Role-based dashboard */}
          {currentUser.role === 'super_admin' && (
            <SuperAdminDashboard token={token || ''} currentUser={currentUser} onLogout={handleLogout} />
          )}

          {currentUser.role === 'school_admin' && (
            <SchoolAdminDashboard user={currentUser} onLogout={handleLogout} />
          )}

          {currentUser.role === 'student' && (
            <StudentPortal token={token || ''} user={currentUser} onLogout={handleLogout} />
          )}
        </Suspense>
      </div>
    );
  }

  return <LoginPage
    setupMode={setupMode} showForgotPassword={showForgotPassword} theme={theme} setTheme={setTheme}
    error={error} forgotError={forgotError} forgotMessage={forgotMessage} loading={loading}
    checkingSetup={checkingSetup} forgotLoading={forgotLoading} username={username} setUsername={setUsername}
    password={password} setPassword={setPassword} showPassword={showPassword} setShowPassword={setShowPassword}
    forgotUsername={forgotUsername} setForgotUsername={setForgotUsername} loginFormKey={loginFormKey}
    onLogin={handleLoginOrSetup} onForgot={handleForgotPasswordSubmit}
    onRecovery={() => { setShowForgotPassword(true); setForgotError(null); setForgotMessage(null); setForgotUsername(''); }}
    onBack={() => { setShowForgotPassword(false); setForgotError(null); setForgotMessage(null); }}
  />;
}
