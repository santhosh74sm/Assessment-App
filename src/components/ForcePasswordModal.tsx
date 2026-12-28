import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Eye, EyeOff, LockKeyhole, Monitor, Moon, Sun } from 'lucide-react';
import { getAuthHeaders } from '../utils/csrf.ts';
import { authClient } from '../auth/authClient.ts';
import { fetchJsonWithTimeout } from '../utils/studentAnswerSave.ts';
import { useTheme } from '../context/ThemeContext.tsx';
import { PASSWORD_MIN_LENGTH_ERROR, validatePassword } from '../../shared/passwordPolicy.ts';
import type { ValidatedAuthenticatedUser } from '../types.ts';
import securityImage from '../assets/images/password-security.webp';
import securityFallbackImage from '../assets/images/password-security.png';
import './LoginPage.css';
import './ForcePasswordModal.css';

interface ForcePasswordModalProps {
  userId: string;
  role: ValidatedAuthenticatedUser['role'];
  username: string;
  token?: string | null;
  onSuccess: (session: VerifiedPasswordSession) => boolean;
  onDifferentAccount: (session: VerifiedPasswordSession) => boolean;
  onReturnToSignIn: () => void | Promise<void>;
}

export type VerifiedPasswordSession = { user: ValidatedAuthenticatedUser; token: string; csrfToken: string };
type StatusResult = { kind: 'complete'; session: VerifiedPasswordSession } |
  { kind: 'different'; session: VerifiedPasswordSession } |
  { kind: 'required' | 'invalid' | 'unavailable' };
const UNCERTAIN_MESSAGE = "We couldn't confirm whether your password changed. Please check its status before trying again.";
const SIGN_IN_MESSAGE = 'Your password may have changed. Please sign in again using your new password.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function PuzzleMark() {
  return <svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" fill="currentColor"/><circle cx="24" cy="24" r="5" fill="#F8D56B"/></svg>;
}

export function ForcePasswordModal({ userId, role, username, token, onSuccess, onDifferentAccount, onReturnToSignIn }: ForcePasswordModalProps) {
  const { theme, setTheme } = useTheme();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [recovery, setRecovery] = useState<'none' | 'uncertain' | 'invalid' | 'different'>('none');
  const [statusError, setStatusError] = useState<string | null>(null);
  const submitting = useRef(false);
  const checkingRef = useRef(false);
  const mountedRef = useRef(true);
  const operationRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const siblings = Array.from(dialog.parentElement?.children ?? []).filter(
      (item): item is HTMLElement => item !== dialog && item instanceof HTMLElement,
    ).map((element) => ({ element, wasInert: element.inert }));
    siblings.forEach(({ element }) => { element.inert = true; });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    firstInputRef.current?.focus();
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); return; }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'));
      if (focusable.length === 0) { event.preventDefault(); dialog.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!dialog.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keepFocus, true);
    return () => {
      mountedRef.current = false;
      operationRef.current++;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      submitting.current = false;
      checkingRef.current = false;
      document.removeEventListener('keydown', keepFocus, true);
      siblings.forEach(({ element, wasInert }) => { element.inert = wasInert; });
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  const isCurrent = (generation: number) => mountedRef.current && operationRef.current === generation;
  const markUncertain = () => {
    setNewPassword('');
    setConfirmPassword('');
    setRecovery('uncertain');
    setError(UNCERTAIN_MESSAGE);
    setStatusError(null);
  };

  const reconcileSession = async (): Promise<StatusResult> => {
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    let refreshStarted = false;
    const readMe = () => fetchJsonWithTimeout(fetch, '/api/auth/me',
      { credentials: 'same-origin', cache: 'no-store' }, 10000, controller.signal);
    try {
      let response = await readMe();
      if (response.status === 401 && isRecord(response.body) && response.body.code === 'ACCESS_TOKEN_EXPIRED') {
        // The old refresh token is invalid after a committed password change.
        // Refresh is useful only for an access token that expired normally.
        refreshStarted = true;
        const refreshed = await new Promise<Awaited<ReturnType<typeof authClient.refresh>>>((resolve, reject) => {
          const onAbort = () => reject(new DOMException('Status check timed out', 'AbortError'));
          if (controller.signal.aborted) { onAbort(); return; }
          controller.signal.addEventListener('abort', onAbort, { once: true });
          void authClient.refresh().then(
            (value) => { controller.signal.removeEventListener('abort', onAbort); resolve(value); },
            (error) => { controller.signal.removeEventListener('abort', onAbort); reject(error); },
          );
        });
        if (refreshed.status === 'anonymous') return { kind: 'invalid' };
        if (refreshed.status !== 'authenticated') return { kind: 'unavailable' };
        response = await readMe();
      }
      if (response.status === 401 || response.status === 403) return { kind: 'invalid' };
      if (!response.ok || response.parseFailed || !isRecord(response.body)) return { kind: 'unavailable' };
      const data = response.body;
      if (typeof data.id !== 'string' || (data.role !== 'student' && data.role !== 'super_admin')) return { kind: 'unavailable' };
      if (typeof data.username !== 'string' || typeof data.mustChangePassword !== 'boolean' ||
          typeof data.token !== 'string' || !data.token || typeof data.csrfToken !== 'string' || !data.csrfToken) {
        return { kind: 'unavailable' };
      }
      const session = { user: data as unknown as ValidatedAuthenticatedUser,
        token: data.token, csrfToken: data.csrfToken };
      if (data.id !== userId || data.role !== role) return { kind: 'different', session };
      if (data.mustChangePassword) return { kind: 'required' };
      return { kind: 'complete', session };
    } catch {
      return { kind: 'unavailable' };
    } finally {
      clearTimeout(timeout);
      if (controller.signal.aborted && refreshStarted) authClient.invalidate();
      if (activeControllerRef.current === controller) activeControllerRef.current = null;
    }
  };

  const applyStatus = (result: StatusResult) => {
    if (result.kind === 'complete') {
      setNewPassword('');
      setConfirmPassword('');
      if (onSuccess(result.session)) return;
      setRecovery('different');
      setError('A different account is signed in. Return to sign in before continuing.');
      return;
    }
    if (result.kind === 'different') {
      setNewPassword('');
      setConfirmPassword('');
      if (onDifferentAccount(result.session)) return;
      setRecovery('different');
      setError('A different account is signed in. Return to sign in before continuing.');
      return;
    }
    setNewPassword('');
    setConfirmPassword('');
    if (result.kind === 'invalid') {
      setRecovery('invalid');
      setError(SIGN_IN_MESSAGE);
      setStatusError(null);
    } else {
      setRecovery('uncertain');
      setError(UNCERTAIN_MESSAGE);
      setStatusError(result.kind === 'required'
        ? 'Password change is still required. The earlier request may still finish. Check again or return to sign in.'
        : "We couldn't check your status. Check your connection and try again.");
    }
  };

  const handleCheckStatus = async () => {
    if (checkingRef.current || submitting.current) return;
    checkingRef.current = true;
    const generation = ++operationRef.current;
    setChecking(true);
    setStatusError(null);
    try {
      const result = await reconcileSession();
      if (isCurrent(generation)) applyStatus(result);
    } finally {
      if (isCurrent(generation)) {
        checkingRef.current = false;
        setChecking(false);
      }
    }
  };

  const handleReturnToSignIn = () => {
    ++operationRef.current;
    activeControllerRef.current?.abort();
    setNewPassword('');
    setConfirmPassword('');
    void onReturnToSignIn();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current || recovery !== 'none') return;
    setError(null);

    const passwordValidation = validatePassword(newPassword);
    if (!passwordValidation.valid) {
      setError(passwordValidation.error || PASSWORD_MIN_LENGTH_ERROR);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (newPassword.toLowerCase() === username.toLowerCase()) {
      setError('Please choose a password different from your username or ID.');
      return;
    }

    submitting.current = true;
    const generation = ++operationRef.current;
    const controller = new AbortController();
    activeControllerRef.current = controller;
    setLoading(true);
    try {
      const response = await fetchJsonWithTimeout(fetch, '/api/auth/change-password', {
        method: 'POST', credentials: 'same-origin', headers: getAuthHeaders(token),
        body: JSON.stringify({ newPassword }),
      }, 15000, controller.signal);
      if (!isCurrent(generation)) return;
      const body = isRecord(response.body) ? response.body : null;
      if (response.status === 400 && !response.parseFailed) {
        setError(typeof body?.error === 'string' ? body.error : 'Unable to update password. Please try again.');
      } else if (response.status === 401 || response.status === 403) {
        applyStatus({ kind: 'invalid' });
      } else if (response.status === 200 && !response.parseFailed && body?.success === true &&
          typeof body.token === 'string' && body.token && typeof body.csrfToken === 'string' && body.csrfToken) {
        const status = await reconcileSession();
        if (isCurrent(generation)) applyStatus(status);
      } else {
        markUncertain();
      }
    } catch {
      if (isCurrent(generation)) markUncertain();
    } finally {
      if (activeControllerRef.current === controller) activeControllerRef.current = null;
      if (isCurrent(generation)) {
        submitting.current = false;
        setLoading(false);
      }
    }
  };

  return <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="force-password-modal-title"
    className="login-page force-password-page" tabIndex={-1}>
    <div className="login-shell force-password-shell">
      <div className="login-topbar">
        <div className="login-brand"><span className="login-mark-wrap"><PuzzleMark /></span><span>Puzzles<small>Assessment App</small></span></div>
        <div className="login-themes" role="group" aria-label="Appearance">
          {([['light', Sun], ['dark', Moon], ['system', Monitor]] as const).map(([mode, Icon]) =>
            <button key={mode} type="button" onClick={() => setTheme(mode)} className={theme === mode ? 'selected' : ''}
              aria-label={`${mode} theme`} aria-pressed={theme === mode} title={`${mode} theme`}><Icon size={16} aria-hidden="true" /></button>)}
        </div>
      </div>
      <svg className="login-puzzle login-puzzle-left" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
      <svg className="login-puzzle login-puzzle-right" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
      <div className="login-content force-password-content">
        <section className="login-welcome force-password-welcome" aria-label="A safe start with Puzzles">
          <div className="force-password-art" aria-hidden="true"><picture><source srcSet={securityImage} type="image/webp" /><img src={securityFallbackImage} width="1536" height="1024" alt="" decoding="async" /></picture></div>
          <div className="login-welcome-copy force-password-welcome-copy">
            <span className="login-eyebrow">SECURE · LEARN · GROW</span>
            <h2>Set a New <span>Password</span></h2>
            <p>Keep your account safe and continue your learning journey.</p>
          </div>
        </section>
        <div className="login-card force-password-card">
          <header className="login-heading"><h1 id="force-password-modal-title">Please Set a New Password</h1>
            <p>To keep your account safe, please create a new password before you continue.</p></header>
          {error && <div id="force-password-error" role="alert" aria-live="assertive" className="login-alert">
            <AlertCircle aria-hidden="true" size={18} /><span>{error}</span></div>}
          <form onSubmit={handleSubmit} noValidate className="login-form">
            <div className="login-field"><label htmlFor="new-password">New Password</label>
              <div className="login-input-wrap force-password-input-wrap"><LockKeyhole aria-hidden="true" size={18} />
                <input ref={firstInputRef} id="new-password" type={showNewPassword ? 'text' : 'password'} required
                  disabled={recovery !== 'none' || loading}
                  autoComplete="new-password" aria-describedby={`new-password-help${error ? ' force-password-error' : ''}`}
                  aria-invalid={!!error} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Enter new password" />
                <button type="button" className="force-password-show" onClick={() => setShowNewPassword((prev) => !prev)}
                  aria-label={showNewPassword ? 'Hide new password' : 'Show new password'} aria-pressed={showNewPassword}
                  title={showNewPassword ? 'Hide new password' : 'Show new password'}>
                  {showNewPassword ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}</button>
              </div>
              <p id="new-password-help" className="force-password-help">Minimum 8 characters. Uppercase, lowercase, numbers, and symbols are optional.</p>
            </div>
            <div className="login-field"><label htmlFor="confirm-password">Confirm New Password</label>
              <div className="login-input-wrap force-password-input-wrap"><LockKeyhole aria-hidden="true" size={18} />
                <input id="confirm-password" type={showConfirmPassword ? 'text' : 'password'} required
                  disabled={recovery !== 'none' || loading}
                  autoComplete="new-password" aria-invalid={!!error} aria-describedby={error ? 'force-password-error' : undefined}
                  value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Type new password again" />
                <button type="button" className="force-password-show" onClick={() => setShowConfirmPassword((prev) => !prev)}
                  aria-label={showConfirmPassword ? 'Hide confirmation password' : 'Show confirmation password'} aria-pressed={showConfirmPassword}
                  title={showConfirmPassword ? 'Hide confirmation password' : 'Show confirmation password'}>
                  {showConfirmPassword ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}</button>
              </div>
            </div>
            <button type="submit" disabled={loading || recovery !== 'none'} aria-busy={loading} className="login-primary force-password-submit">
              <LockKeyhole size={18} aria-hidden="true" />{loading ? 'Creating new password...' : 'Create New Password'}</button>
          </form>
          {recovery !== 'none' && <div className="force-password-recovery" aria-live="polite">
            {statusError && <p role="status" className="force-password-recovery-note">{statusError}</p>}
            {recovery === 'uncertain' && <button type="button" className="login-primary" disabled={checking || loading}
              aria-busy={checking} onClick={() => void handleCheckStatus()}>{checking ? 'Checking status...' : 'Check Status'}</button>}
            <button type="button" className="login-back" disabled={checking || loading} onClick={handleReturnToSignIn}>Return to Sign In</button>
          </div>}
        </div>
      </div>
      <svg className="login-waves" viewBox="0 0 1440 150" preserveAspectRatio="none" aria-hidden="true"><path className="login-wave-back" d="M0 45C170-15 244 150 451 83S716 20 907 89s280-90 533-43v104H0Z"/><path className="login-wave-front" d="M0 93c172-55 211 90 431 25s264-64 466 5 329-88 543-12v39H0Z"/></svg>
    </div>
  </div>;
}
