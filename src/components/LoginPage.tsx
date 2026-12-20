import type { Dispatch, FormEvent, SetStateAction } from 'react';
import { AlertCircle, CheckCircle2, LockKeyhole, UserRound } from 'lucide-react';
import './LoginPage.css';

type Props = {
  showForgotPassword: boolean;
  error: string | null; forgotError: string | null; forgotMessage: string | null; loading: boolean;
  forgotLoading: boolean; username: string; setUsername: Dispatch<SetStateAction<string>>;
  password: string; setPassword: Dispatch<SetStateAction<string>>; showPassword: boolean;
  setShowPassword: Dispatch<SetStateAction<boolean>>; forgotUsername: string; setForgotUsername: Dispatch<SetStateAction<string>>;
  loginFormKey: number; onLogin: (e: FormEvent) => void; onForgot: (e: FormEvent) => void;
  onRecovery: () => void; onBack: () => void;
};

function PuzzleMark() {
  return <svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" fill="currentColor"/><circle cx="24" cy="24" r="5" fill="#F8D56B"/></svg>;
}

export function LoginPage(p: Props) {
  return <main className="login-page">
    <div className="login-shell">
      <div className="login-brand"><span className="login-mark-wrap"><PuzzleMark /></span><span>Puzzles</span></div>
      <div className="login-card">
        <header className="login-heading">
          <h1>{p.showForgotPassword ? 'Reset your password' : 'Sign in'}</h1>
          {p.showForgotPassword && <p>Enter your username or Student ID to request a reset.</p>}
        </header>
        {p.showForgotPassword ? <section aria-label="Password recovery">
          {p.forgotError && <div role="alert" id="recovery-error" className="login-alert"><AlertCircle aria-hidden="true" size={18}/><span>{p.forgotError}</span></div>}
          {p.forgotMessage ? <div className="login-flow">
            <div role="status" className="login-success"><CheckCircle2 aria-hidden="true" size={19}/><span>{p.forgotMessage}</span></div>
            <button type="button" onClick={p.onBack} className="login-primary">Back to sign in</button>
          </div> : <form onSubmit={p.onForgot} className="login-form">
            <div className="login-field"><label htmlFor="recovery-username">Username or Student ID</label><div className="login-input-wrap"><UserRound aria-hidden="true" size={18}/><input id="recovery-username" type="text" required autoFocus autoComplete="username" value={p.forgotUsername} onChange={e => p.setForgotUsername(e.target.value)} aria-invalid={!!p.forgotError} aria-describedby={p.forgotError ? 'recovery-error' : undefined} placeholder="Enter your username or ID"/></div></div>
            <button type="submit" disabled={p.forgotLoading} className="login-primary" aria-busy={p.forgotLoading}>{p.forgotLoading && <span className="login-spinner" aria-hidden="true"/>}<span role="status">{p.forgotLoading ? 'Submitting request…' : 'Request password reset'}</span></button>
            <button type="button" onClick={p.onBack} className="login-back">Back to sign in</button>
          </form>}
        </section> : <>
          {p.error && <div id="login-error" role="alert" className="login-alert"><AlertCircle aria-hidden="true" size={18}/><span>{p.error}</span></div>}
          <form key={p.loginFormKey} onSubmit={p.onLogin} className="login-form">
            <div className="login-field"><label htmlFor="login-username">Username or Student ID</label><div className="login-input-wrap"><UserRound aria-hidden="true" size={18}/><input id="login-username" type="text" required autoComplete="username" value={p.username} onChange={e => p.setUsername(e.target.value)} aria-invalid={!!p.error} aria-describedby={p.error ? 'login-error' : undefined} placeholder="Enter your username or ID"/></div></div>
            <div className="login-field"><label htmlFor="login-password">Password</label><div className="login-input-wrap"><LockKeyhole aria-hidden="true" size={18}/><input id="login-password" type={p.showPassword ? 'text' : 'password'} required autoComplete="current-password" value={p.password} onChange={e => p.setPassword(e.target.value)} aria-invalid={!!p.error} aria-describedby={p.error ? 'login-error' : undefined} placeholder="Enter your password"/><button type="button" onClick={() => p.setShowPassword(v => !v)} className="login-show" aria-label={p.showPassword ? 'Hide password' : 'Show password'} aria-pressed={p.showPassword}>{p.showPassword ? 'Hide' : 'Show'}</button></div></div>
            <button type="button" onClick={p.onRecovery} className="login-recovery">Forgot password?</button>
            <button type="submit" disabled={p.loading} className="login-primary" aria-busy={p.loading}>{p.loading && <span className="login-spinner" aria-hidden="true"/>}<span role="status">{p.loading ? 'Signing in…' : 'Sign in'}</span></button>
          </form>
        </>}
      </div>
    </div>
  </main>;
}
