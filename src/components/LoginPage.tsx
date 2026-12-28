import { useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, LockKeyhole, UserRound, Sun, Moon, Monitor } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import discoveryImage from '../assets/images/login/puzzle-discovery.webp';
import discoveryOriginal from '../assets/images/login/puzzle-discovery.png';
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

function PuzzleLoader() {
  return <span className="login-puzzle-loader" aria-hidden="true"><span/><span/></span>;
}

export function LoginPage(p: Props) {
  const { theme, setTheme } = useTheme();
  const [focused, setFocused] = useState<'user' | null>(null);
  const mood = p.loading || p.forgotLoading ? 'waiting' : p.error || p.forgotError ? 'error' : focused ?? 'idle';
  return <main className="login-page">
    <div className="login-shell">
      <div className="login-topbar"><div className="login-brand"><span className="login-mark-wrap"><PuzzleMark /></span><span>Puzzles<small>Assessment App</small></span></div><div className="login-themes" role="group" aria-label="Appearance">{([['light', Sun], ['dark', Moon], ['system', Monitor]] as const).map(([mode, Icon]) => <button key={mode} type="button" onClick={() => setTheme(mode)} className={theme === mode ? 'selected' : ''} aria-label={`${mode} theme`} aria-pressed={theme === mode} title={`${mode} theme`}><Icon size={16} aria-hidden="true"/></button>)}</div></div>
      <div className="login-content"><section className="login-welcome" aria-label="Welcome to Puzzles" data-mood={mood}>
        <div className="login-art" aria-hidden="true"><picture><source srcSet={discoveryImage} type="image/webp"/><img src={discoveryOriginal} width="1672" height="941" alt="" decoding="async"/></picture><span className="login-focus-halo"/><span className="login-spark login-spark-a">✦</span><span className="login-spark login-spark-b">✦</span><span className="login-piece login-piece-a">✣</span><span className="login-piece login-piece-b">✣</span></div>
        <div className="login-welcome-copy"><span className="login-eyebrow">DISCOVER · LEARN · GROW</span><h2>Great things begin with <span>curiosity.</span></h2><p>Believe in yourself. Every little step is a chance to discover something amazing.</p></div>
      </section>
      <div className="login-card">
        <header className="login-heading">
          <span className="login-card-eyebrow">YOUR SPACE TO GROW</span><h1>{p.showForgotPassword ? 'Reset your password' : 'Good to see you!'}</h1>
          <p>{p.showForgotPassword ? 'Enter your username or Student ID to request a reset.' : 'Your next discovery starts here.'}</p>
        </header>
        {p.showForgotPassword ? <section aria-label="Password recovery">
          {p.forgotError && <div role="alert" id="recovery-error" className="login-alert"><AlertCircle aria-hidden="true" size={18}/><span>{p.forgotError}</span></div>}
          {p.forgotMessage ? <div className="login-flow">
            <div role="status" className="login-success"><CheckCircle2 aria-hidden="true" size={19}/><span>{p.forgotMessage}</span></div>
            <button type="button" onClick={p.onBack} className="login-primary">Back to sign in</button>
          </div> : <form onSubmit={p.onForgot} className="login-form">
            <div className="login-field"><label htmlFor="recovery-username">Username or Student ID</label><div className="login-input-wrap"><UserRound aria-hidden="true" size={18}/><input id="recovery-username" type="text" required autoComplete="username" value={p.forgotUsername} onChange={e => p.setForgotUsername(e.target.value)} onFocus={() => setFocused('user')} onBlur={() => setFocused(null)} aria-invalid={!!p.forgotError} aria-describedby={p.forgotError ? 'recovery-error' : undefined} placeholder="Enter your username or ID"/></div></div>
            <button type="submit" disabled={p.forgotLoading} className="login-primary" aria-busy={p.forgotLoading}>{p.forgotLoading && <PuzzleLoader/>}<span role="status">{p.forgotLoading ? 'Submitting request…' : 'Request password reset'}</span></button>
            <button type="button" onClick={p.onBack} className="login-back">Back to sign in</button>
          </form>}
        </section> : <>
          {p.error && <div id="login-error" role="alert" className="login-alert"><AlertCircle aria-hidden="true" size={18}/><span>{p.error}</span></div>}
          <form key={p.loginFormKey} onSubmit={p.onLogin} className="login-form">
            <div className="login-field"><label htmlFor="login-username">Username or Student ID</label><div className="login-input-wrap"><UserRound aria-hidden="true" size={18}/><input id="login-username" type="text" required autoComplete="username" value={p.username} onChange={e => p.setUsername(e.target.value)} onFocus={() => setFocused('user')} onBlur={() => setFocused(null)} aria-invalid={!!p.error} aria-describedby={p.error ? 'login-error' : undefined} placeholder="Enter your username or ID"/></div></div>
            <div className="login-field"><label htmlFor="login-password">Password</label><div className="login-input-wrap"><LockKeyhole aria-hidden="true" size={18}/><input id="login-password" type={p.showPassword ? 'text' : 'password'} required autoComplete="current-password" value={p.password} onChange={e => p.setPassword(e.target.value)} aria-invalid={!!p.error} aria-describedby={p.error ? 'login-error' : undefined} placeholder="Enter your password"/><button type="button" onClick={() => p.setShowPassword(v => !v)} className="login-show" aria-label={p.showPassword ? 'Hide password' : 'Show password'} aria-pressed={p.showPassword}>{p.showPassword ? <EyeOff size={19} aria-hidden="true"/> : <Eye size={19} aria-hidden="true"/>}</button></div></div>
            <button type="button" onClick={p.onRecovery} className="login-recovery">Forgot password?</button>
            <button type="submit" disabled={p.loading} className="login-primary" aria-busy={p.loading}>{p.loading && <PuzzleLoader/>}<span role="status">{p.loading ? 'Signing in…' : "Let's Get Started →"}</span></button>
          </form>
        </>}
        <p className="login-card-foot">A little progress every day adds up.</p>
      </div></div><p className="login-page-foot">Stay curious. Keep growing.</p>
    </div>
    <svg className="login-waves" viewBox="0 0 1440 150" preserveAspectRatio="none" aria-hidden="true"><path className="login-wave-back" d="M0 45C170-15 244 150 451 83S716 20 907 89s280-90 533-43v104H0Z"/><path className="login-wave-front" d="M0 93c172-55 211 90 431 25s264-64 466 5 329-88 543-12v39H0Z"/></svg>
    <svg className="login-puzzle login-puzzle-left" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
    <svg className="login-puzzle login-puzzle-right" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
  </main>;
}
