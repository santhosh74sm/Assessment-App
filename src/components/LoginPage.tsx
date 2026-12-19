import type { Dispatch, FormEvent, SetStateAction } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Lock, Monitor, Moon, Shield, Sun, User } from 'lucide-react';
import './LoginPage.css';

type Props = {
  setupMode: boolean; showForgotPassword: boolean; theme: string; setTheme: (theme: 'light' | 'dark' | 'system') => void;
  error: string | null; forgotError: string | null; forgotMessage: string | null; loading: boolean;
  checkingSetup: boolean; forgotLoading: boolean; username: string; setUsername: Dispatch<SetStateAction<string>>;
  password: string; setPassword: Dispatch<SetStateAction<string>>; showPassword: boolean;
  setShowPassword: Dispatch<SetStateAction<boolean>>; forgotUsername: string; setForgotUsername: Dispatch<SetStateAction<string>>;
  loginFormKey: number; onLogin: (e: FormEvent) => void; onForgot: (e: FormEvent) => void;
  onRecovery: () => void; onBack: () => void;
};

function PuzzleMark() {
  return <svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" fill="currentColor"/><circle cx="24" cy="24" r="5" fill="#F8D56B"/></svg>;
}

function PuzzleIllustration() {
  return <svg className="login-art" viewBox="0 0 520 330" fill="none" aria-hidden="true">
    <circle cx="454" cy="42" r="7" fill="#F8D56B"/><circle cx="68" cy="264" r="5" fill="#9BE4CC"/>
    <path d="M31 80h32M47 64v32M458 258h28M472 244v28" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity=".55"/>
    <rect x="88" y="24" width="344" height="282" rx="28" fill="#FFFDF8" stroke="#3E256D" strokeWidth="4"/>
    <rect x="108" y="44" width="304" height="242" rx="18" fill="#F5F0FF"/>
    <path d="M108 110h304M108 176h304M108 242h304M175 44v242M242 44v242M309 44v242M376 44v242" stroke="#D8C9F1" strokeWidth="2"/>
    <path d="M176 111h65v65h-65z" fill="#AEE9D3" stroke="#3E256D" strokeWidth="3"/>
    <path d="M243 111h65v65h-65z" fill="#F8D56B" stroke="#3E256D" strokeWidth="3"/>
    <path d="M310 111h65v65h-65z" fill="#D8C7FF" stroke="#3E256D" strokeWidth="3"/>
    <path d="M176 178h65v63h-65z" fill="#F8D56B" stroke="#3E256D" strokeWidth="3"/>
    <path d="M243 178h65v63h-65z" fill="#AA8DDF" stroke="#3E256D" strokeWidth="3"/>
    <path d="M310 178h65v63h-65z" fill="#AEE9D3" stroke="#3E256D" strokeWidth="3"/>
    <path d="M209 125v15m0 10v9m-12-17h25M276 126v35m-14-17h28M326 143l15 15 19-28M196 210h26m-13-13v26M262 199l29 25m0-25-29 25M325 209h35" stroke="#3E256D" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="m396 57 8 12 14 3-10 10 1 14-13-6-13 6 2-14-10-10 14-3 7-12Z" fill="#F8D56B" stroke="#3E256D" strokeWidth="3" strokeLinejoin="round"/>
    <path d="M70 173c-25-14-46 10-32 29 5 7 13 10 22 8-3 14 6 25 20 25 12 0 21-8 22-19 12 7 27 2 32-11 6-14-4-27-18-28" fill="#9BE4CC" stroke="#3E256D" strokeWidth="3"/>
    <path d="M435 198c13-8 29-2 31 12 2 10-4 18-13 21 12 7 14 23 4 32-10 10-24 7-31-3-7 10-22 12-31 2-10-10-6-25 5-31-10-5-14-17-8-27 7-11 22-13 31-4" fill="#F8D56B" stroke="#3E256D" strokeWidth="3"/>
  </svg>;
}

export function LoginPage(p: Props) {
  const { setupMode, showForgotPassword, theme } = p;
  return <div className="login-page">
    <aside className="login-story" aria-label="About Puzzles">
      <div className="login-brand"><span className="login-mark-wrap"><PuzzleMark/></span><span><strong>Puzzles</strong><small>Assessment App</small></span></div>
      <div className="login-story-body"><p className="login-story-kicker">A place to discover what you can do</p><h2>Think.<br/>Solve.<br/><span>Grow.</span></h2><p className="login-story-copy">Every question is a chance to try, learn, and get a little stronger.</p><PuzzleIllustration/></div>
      <p className="login-story-footer">Made for curious minds and the people who guide them.</p>
    </aside>
    <main className="login-main">
      <div className="login-theme" role="group" aria-label="Color theme">
        {([['light', Sun], ['dark', Moon], ['system', Monitor]] as const).map(([value, Icon]) => <button key={value} type="button" onClick={() => p.setTheme(value)} aria-label={`${value} theme`} aria-pressed={theme === value} className={theme === value ? 'is-selected' : ''}><Icon aria-hidden="true" size={16}/><span>{value[0].toUpperCase()+value.slice(1)}</span></button>)}
      </div>
      <div className="login-content">
        <header className="login-heading"><p className="login-mobile-tagline">Think. Solve. Grow.</p><h1>{setupMode ? 'Set up your school' : showForgotPassword ? 'Let’s get you back in' : 'Welcome back!'}</h1><p>{setupMode ? 'Create the primary administrator account to get started.' : showForgotPassword ? 'Enter your username or Student ID to request a password reset.' : 'Sign in to continue your learning journey.'}</p></header>
        {setupMode && <div role="status" aria-live="polite" className="login-notice"><Shield aria-hidden="true" size={18}/>First-time setup is active.</div>}
        {showForgotPassword ? <section className="login-flow" aria-label="Password recovery">{p.forgotError && <div role="alert" aria-live="assertive" id="recovery-error" className="login-alert"><AlertCircle aria-hidden="true" size={18}/>{p.forgotError}</div>}{p.forgotMessage ? <div className="login-flow"><div role="status" aria-live="polite" className="login-success"><p><CheckCircle2 aria-hidden="true" size={18}/>Request submitted</p><span>{p.forgotMessage}</span></div><button type="button" onClick={p.onBack} className="login-primary">Back to sign in</button></div> : <form onSubmit={p.onForgot} className="login-form"><div className="login-field"><label htmlFor="recovery-username">Username or Student ID</label><div className="login-input-wrap"><User aria-hidden="true" size={18}/><input id="recovery-username" type="text" required autoFocus autoComplete="username" value={p.forgotUsername} onChange={e=>p.setForgotUsername(e.target.value)} aria-invalid={!!p.forgotError} aria-describedby={p.forgotError ? 'recovery-error' : undefined} placeholder="Enter your username or ID"/></div></div><button type="submit" disabled={p.forgotLoading} aria-label={p.forgotLoading ? 'Submitting request' : 'Request password reset'} className="login-primary"><span role="status" aria-live="polite">{p.forgotLoading ? 'Submitting request…' : 'Request password reset'}</span>{!p.forgotLoading && <ArrowRight aria-hidden="true" size={18}/>}</button><button type="button" onClick={p.onBack} className="login-back">Back to sign in</button></form>}</section> : <>
          {p.error && <div id="login-error" role="alert" aria-live="assertive" className="login-alert"><AlertCircle aria-hidden="true" size={18}/>{p.error}</div>}
          <form key={p.loginFormKey} onSubmit={p.onLogin} className="login-form"><div className="login-field"><label htmlFor="login-username">{setupMode ? 'Admin username' : 'Username or Student ID'}</label><div className="login-input-wrap"><User aria-hidden="true" size={18}/><input id="login-username" type="text" required autoComplete="username" value={p.username} onChange={e=>p.setUsername(e.target.value)} aria-invalid={!!p.error} aria-describedby={p.error ? 'login-error' : undefined} placeholder={setupMode ? 'Choose an admin username' : 'Enter your username or ID'}/></div></div>
            <div className="login-field"><label htmlFor="login-password">Password</label><div className="login-input-wrap"><Lock aria-hidden="true" size={18}/><input id="login-password" type={p.showPassword ? 'text' : 'password'} required autoComplete={setupMode ? 'new-password' : 'current-password'} value={p.password} onChange={e=>p.setPassword(e.target.value)} aria-invalid={!!p.error} aria-describedby={p.error ? 'login-error' : undefined} placeholder={setupMode ? 'Choose a secure password' : 'Enter your password'}/><button type="button" onClick={()=>p.setShowPassword(v=>!v)} className="login-show" aria-label={p.showPassword ? 'Hide password' : 'Show password'} aria-pressed={p.showPassword}>{p.showPassword ? 'Hide' : 'Show'}</button></div></div>
            {!setupMode && <button type="button" onClick={p.onRecovery} className="login-recovery">Forgot password?</button>}
            <button type="submit" disabled={p.loading || p.checkingSetup} aria-label={p.loading ? 'Signing in' : setupMode ? 'Create administrator account' : 'Sign in'} className="login-primary"><span role="status" aria-live="polite">{p.loading ? 'Signing in…' : setupMode ? 'Create administrator account' : 'Sign in'}</span>{!p.loading && <ArrowRight aria-hidden="true" size={18}/>}</button>
          </form></>}
        <p className="login-help">Students and administrators use the sign-in details provided by their school.</p>
      </div>
      <footer className="login-footer">Puzzles Assessment App</footer>
    </main>
  </div>;
}
