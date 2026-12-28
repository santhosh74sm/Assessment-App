import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CalendarDays, Check, Monitor, Moon, Pencil, SkipForward, Sparkles, Sun } from 'lucide-react';
import { authenticatedFetch } from '../auth/authClient.ts';
import { getAuthHeaders } from '../utils/csrf.ts';
import { useTheme } from '../context/ThemeContext.tsx';
import { customTalentError, normalizeCustomTalent, saveStudentOnboarding, TALENTS, validDateOfBirth } from '../studentProfile.ts';
import type { StudentProfile } from '../types.ts';
import welcomeMascot from '../assets/images/onboarding/welcome-mascot.webp';
import maleArt from '../assets/images/onboarding/avatar-male.webp';
import femaleArt from '../assets/images/onboarding/avatar-female.webp';
import defaultArt from '../assets/images/onboarding/avatar-default.webp';
import birthdayArt from '../assets/images/onboarding/birthday-cake.webp';
import talentArt from '../assets/images/onboarding/talent-mascot.webp';
import readyArt from '../assets/images/student-onboarding/student-onboarding/journey-ready.webp';
import './StudentOnboarding.css';

const steps = ['Welcome', 'Avatar', 'Birthday', 'Talent', 'Review'];
const talentIcons: Record<(typeof TALENTS)[number], string> = {
  drawing: '🎨', music: '🎵', singing: '🎤', dancing: '💃', sports: '⚽', acting: '🎭',
  coding: '💻', mathematics: '🔢', science: '🔬', problem_solving: '🧩',
  logical_thinking: '🧠', creativity: '✨', reading: '📚', writing: '✏️',
  storytelling: '📖', public_speaking: '🎙️', leadership: '🌟', teamwork: '🤝',
  photography: '📷', crafts: '🧵', chess: '♟️', gardening: '🌱', cooking: '🍳', designing: '🖌️',
};
const button = 'min-h-11 rounded-xl px-5 py-2.5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50';
const secondary = `${button} border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700`;
const primary = `${button} bg-indigo-600 text-white hover:bg-indigo-700`;

function PuzzleMark() {
  return <svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" fill="currentColor"/><circle cx="24" cy="24" r="5" fill="#F8D56B"/></svg>;
}

type Props = { name: string; token: string; profile: StudentProfile; onSaved: (profile: StudentProfile) => void;
  assessmentCheckFailed: boolean; assessmentReady: boolean; onRetryAssessments: () => void };

export function StudentOnboarding({ name, token, profile, onSaved, assessmentCheckFailed, assessmentReady, onRetryAssessments }: Props) {
  const { theme, effectiveTheme, setTheme } = useTheme();
  const [step, setStep] = useState(0);
  const [gender, setGender] = useState<'male' | 'female' | undefined>(profile.gender);
  const [dateOfBirth, setDateOfBirth] = useState(profile.dateOfBirth ?? '');
  const [selectedTalents, setSelectedTalents] = useState<string[]>(() => [...profile.selectedTalents]);
  const [customTalents, setCustomTalents] = useState<string[]>(() => [...profile.customTalents]);
  const [customInput, setCustomInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [revision, setRevision] = useState(profile.revision);
  const [completedElsewhere, setCompletedElsewhere] = useState<StudentProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const today = new Date().toISOString().slice(0, 10);
  const go = (next: number) => { setError(null); setCustomError(null); setStep(next); };

  const addCustom = () => {
    if (customTalents.length >= 10 || selectedTalents.length + customTalents.length >= 34) {
      setCustomError('You can add up to 10 custom talents.'); return;
    }
    const issue = customTalentError(customInput, customTalents);
    if (issue) { setCustomError(issue); return; }
    setCustomTalents((items) => [...items, normalizeCustomTalent(customInput)]);
    setCustomInput(''); setCustomError(null);
  };

  const finish = async () => {
    if (busyRef.current) return;
    if (dateOfBirth && !validDateOfBirth(dateOfBirth, today)) {
      setError('Enter a valid birthday that is not in the future.'); setStep(2); return;
    }
    busyRef.current = true; setBusy(true); setError(null);
    try {
      const result = await saveStudentOnboarding({ gender, dateOfBirth: dateOfBirth || undefined, selectedTalents, customTalents },
        revision, authenticatedFetch, getAuthHeaders(token));
      if (result.kind === 'saved') onSaved(result.profile);
      else if (result.kind === 'validation') setError('Please check your birthday and talents, then try again.');
      else if (result.kind === 'auth') setError('Your session or password change needs attention. Please sign in again if this continues.');
      else if (result.kind === 'unconfirmed') setError('We could not confirm the save or check your profile. Your choices are here. Please try again.');
      else {
        setRevision(result.profile.revision);
        if (result.kind === 'completed_elsewhere') setCompletedElsewhere(result.profile);
        setError(result.kind === 'completed_elsewhere'
          ? 'This profile was completed with different choices in another session. Your choices are still here. Continue with the saved profile when ready.'
          : result.kind === 'conflict'
          ? 'Your profile changed in another session. Review your choices and select Finish again to save them with the latest revision.'
          : 'We could not confirm the save. Your choices are here. Review them, then select Finish to retry.');
      }
    } finally { busyRef.current = false; setBusy(false); }
  };

  return <section className="student-onboarding" aria-label="Student onboarding" data-theme={effectiveTheme}>
    <div className="student-onboarding-shell">
      <header className="student-onboarding-topbar">
        <div className="student-onboarding-brand"><span className="student-onboarding-logo"><PuzzleMark /></span><span>Puzzles<small>Assessment App</small></span></div>
        <div className="student-onboarding-themes" role="group" aria-label="Appearance">
          {([['light', Sun], ['dark', Moon], ['system', Monitor]] as const).map(([mode, Icon]) =>
            <button key={mode} type="button" onClick={() => setTheme(mode)} className={theme === mode ? 'selected' : ''}
              aria-label={`${mode} theme`} aria-pressed={theme === mode} title={`${mode} theme`}><Icon size={18} aria-hidden="true" /></button>)}
        </div>
      </header>
      {assessmentCheckFailed && <div role="alert" className="student-onboarding-assessment-alert">We could not check your assessments. Retry the check before finishing onboarding.<button type="button" className={secondary} onClick={onRetryAssessments}>Retry assessment check</button></div>}
      <nav className="student-onboarding-progress" aria-label="Onboarding progress">
        <ol>{steps.map((label, index) =>
          <li key={label} className={index === step ? 'current' : index < step ? 'complete' : ''} aria-current={step === index ? 'step' : undefined}>
            <span className="student-onboarding-progress-number">{index + 1}</span><span className="student-onboarding-progress-label">{label}</span>
          </li>)}</ol>
        <p className="student-onboarding-step-count">Step {step + 1} of 5</p>
      </nav>
      <svg className="student-onboarding-puzzle student-onboarding-puzzle-left" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
      <svg className="student-onboarding-puzzle student-onboarding-puzzle-right" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
      <div className={`student-onboarding-stage ${step === 0 ? 'student-onboarding-welcome' : step === 1 ? 'student-onboarding-avatar' : step === 2 ? 'student-onboarding-birthday' : step === 3 ? 'student-onboarding-talent' : 'student-onboarding-legacy'}`}>
        <div className="student-onboarding-art"><img src={step < 2 ? welcomeMascot : [birthdayArt, talentArt, readyArt][step - 2]} alt="" decoding="async" /></div>
        <div className="student-onboarding-copy" key={step}>
        {step === 0 && <><h1>Welcome!</h1><h2>Let’s get to know you!</h2><p className="student-onboarding-greeting">Welcome, {name}.</p><p>Complete a few simple steps to set up your profile and start your assessment journey.</p><p className="student-onboarding-optional">These details are optional and used for your student profile. You can skip any of them.</p></>}
        {step === 1 && <><h1>Choose your avatar!</h1><p>Pick an avatar or skip it. Your profile will use the default avatar when no option is selected.</p><div className="student-onboarding-avatar-options">{([['male', maleArt, 'Male'], ['female', femaleArt, 'Female'], ['skip', defaultArt, 'Skip']] as const).map(([value, image, label]) => { const selected = value === 'skip' ? !gender : gender === value; return <button key={value} type="button" aria-pressed={selected} onClick={() => setGender(value === 'skip' ? undefined : value)} className={`student-onboarding-avatar-option ${selected ? 'selected' : ''}`}><span className="student-onboarding-avatar-image"><img src={image} alt="" /></span><span className="student-onboarding-avatar-label">{label}</span>{selected && <Check className="student-onboarding-avatar-check" size={17} aria-hidden="true" />}</button>; })}</div></>}
        {step === 2 && <>
          <span className="student-onboarding-birthday-badge" aria-hidden="true"><CalendarDays /></span>
          <h1>When is your <span>birthday?</span></h1>
          <p>This is optional. You can leave it blank or skip this step.</p>
          <label htmlFor="student-birthday" className="student-onboarding-birthday-label">Date of birth</label>
          <div className="student-onboarding-birthday-input">
            <input id="student-birthday" type="date" value={dateOfBirth} max={today} onChange={(event) => setDateOfBirth(event.target.value)} />
            <CalendarDays aria-hidden="true" />
          </div>
          {dateOfBirth && !validDateOfBirth(dateOfBirth, today) && <p role="alert" className="student-onboarding-birthday-error">Enter a valid date that is not in the future.</p>}
        </>}
        {step === 3 && <>
          <h1 className="student-onboarding-talent-title">Discover your <span>talents!</span></h1>
          <p className="student-onboarding-talent-intro">Pick any talents you like, add your own, or leave this blank.</p>
          <div className="student-onboarding-talent-options" role="group" aria-label="Talents">
            {TALENTS.map((id) => {
              const selected = selectedTalents.includes(id);
              return <button type="button" key={id} aria-pressed={selected}
                onClick={() => setSelectedTalents((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id])}
                className={`student-onboarding-talent-chip ${selected ? 'selected' : ''}`}>
                <span className="student-onboarding-talent-icon" aria-hidden="true">{talentIcons[id]}</span>
                <span>{id.replaceAll('_', ' ')}</span>
                {selected && <Check size={16} aria-hidden="true" />}
              </button>;
            })}
          </div>
          <div className="student-onboarding-talent-custom">
            <label htmlFor="custom-talent">Add a talent</label>
            <div className="student-onboarding-talent-input-row">
              <Pencil size={18} aria-hidden="true" />
              <input id="custom-talent" value={customInput} placeholder="Type a talent"
                onChange={(event) => { setCustomInput(event.target.value); setCustomError(null); }}
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (customInput.trim()) addCustom(); } }} />
              <button type="button" onClick={addCustom} disabled={!customInput.trim()} className="student-onboarding-talent-add">+ Add</button>
            </div>
            {customError && <p role="alert" className="student-onboarding-talent-error">{customError}</p>}
          </div>
          {customTalents.length > 0 && <div className="student-onboarding-talent-added">
            <p className="student-onboarding-talent-added-label">Added talents</p>
            <ul className="student-onboarding-talent-custom-list">{customTalents.map((talent) =>
              <li key={talent}><Sparkles size={15} aria-hidden="true" /><span>{talent}</span>
                <button type="button" aria-label={`Remove ${talent}`}
                  onClick={() => setCustomTalents((items) => items.filter((item) => item !== talent))}>×</button></li>)}</ul>
          </div>}
        </>}
        {step === 4 && <><h1 className="text-2xl font-bold">Ready for your journey?</h1><p className="text-slate-600 dark:text-slate-300">Your Puzzles space is waiting. Review your choices or finish to save your profile.</p><dl className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-800"><div><dt className="font-semibold">Avatar</dt><dd>{gender ?? 'Default'}</dd></div><div><dt className="font-semibold">Birthday</dt><dd>{dateOfBirth || 'Not added'}</dd></div><div><dt className="font-semibold">Talents</dt><dd>{[...selectedTalents.map((id) => id.replaceAll('_', ' ')), ...customTalents].join(', ') || 'Not added'}</dd></div></dl></>}
        {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
        <div className={step < 4 ? 'student-onboarding-navigation' : 'flex flex-wrap gap-2 pt-2'}>
          {step > 0 && <button type="button" disabled={busy} onClick={() => go(step - 1)} className={step < 4 ? 'student-onboarding-back' : secondary}>{step < 4 && <ArrowLeft size={19} aria-hidden="true" />}Back</button>}
          {step === 2 && <button type="button" disabled={busy} onClick={() => { setDateOfBirth(''); go(3); }} className="student-onboarding-back">Skip<SkipForward size={19} aria-hidden="true" /></button>}
          <button type="button" disabled={busy || (!assessmentReady && step === 4) || (!!completedElsewhere && step === 4) || (step === 2 && !validDateOfBirth(dateOfBirth, today))} onClick={() => step === 4 ? void finish() : go(step + 1)} className={step < 4 ? 'student-onboarding-next' : primary}>{busy ? 'Saving…' : step === 0 ? 'Let’s Begin' : step === 4 ? 'Finish' : 'Continue'}{step < 4 && <ArrowRight size={20} aria-hidden="true" />}</button>
          {completedElsewhere && <button type="button" onClick={() => onSaved(completedElsewhere)} className={secondary}>Continue with saved profile</button>}
        </div>
      </div>
    </div>
    </div>
    <svg className="student-onboarding-waves" viewBox="0 0 1440 150" preserveAspectRatio="none" aria-hidden="true"><path className="student-onboarding-wave-back" d="M0 45C170-15 244 150 451 83S716 20 907 89s280-90 533-43v104H0Z"/><path className="student-onboarding-wave-front" d="M0 93c172-55 211 90 431 25s264-64 466 5 329-88 543-12v39H0Z"/></svg>
  </section>;
}
