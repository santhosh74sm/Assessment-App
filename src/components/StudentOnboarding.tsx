import { useRef, useState } from 'react';
import { authenticatedFetch } from '../auth/authClient.ts';
import { getAuthHeaders } from '../utils/csrf.ts';
import { useTheme } from '../context/ThemeContext.tsx';
import { customTalentError, normalizeCustomTalent, saveStudentOnboarding, TALENTS, validDateOfBirth } from '../studentProfile.ts';
import type { StudentProfile } from '../types.ts';
import welcomeArt from '../assets/images/student-onboarding/student-onboarding/student-welcome.webp';
import maleArt from '../assets/images/student-onboarding/student-onboarding/avatar-male.webp';
import femaleArt from '../assets/images/student-onboarding/student-onboarding/avatar-female.webp';
import defaultArt from '../assets/images/student-onboarding/student-onboarding/avatar-default.webp';
import birthdayArt from '../assets/images/student-onboarding/student-onboarding/student-birthday.webp';
import talentArt from '../assets/images/student-onboarding/student-onboarding/talent-discovery.webp';
import readyArt from '../assets/images/student-onboarding/student-onboarding/journey-ready.webp';

const steps = ['Welcome', 'Your avatar', 'Birthday', 'Talents', 'Ready'];
const button = 'min-h-11 rounded-xl px-5 py-2.5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:opacity-50';
const secondary = `${button} border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700`;
const primary = `${button} bg-indigo-600 text-white hover:bg-indigo-700`;

type Props = { name: string; token: string; profile: StudentProfile; onSaved: (profile: StudentProfile) => void;
  assessmentCheckFailed: boolean; assessmentReady: boolean; onRetryAssessments: () => void };

export function StudentOnboarding({ name, token, profile, onSaved, assessmentCheckFailed, assessmentReady, onRetryAssessments }: Props) {
  const { effectiveTheme } = useTheme();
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
  const avatar = gender === 'male' ? maleArt : gender === 'female' ? femaleArt : defaultArt;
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

  return <section className="mx-auto max-w-4xl overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900" aria-label="Student onboarding" data-theme={effectiveTheme}>
    {assessmentCheckFailed && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 bg-amber-50 px-5 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">We could not check your assessments. Retry the check before finishing onboarding.<button type="button" className={secondary} onClick={onRetryAssessments}>Retry assessment check</button></div>}
    <div className="border-b border-slate-200 px-5 py-5 dark:border-slate-700 sm:px-8">
      <p className="text-xs font-bold uppercase tracking-widest text-indigo-700 dark:text-indigo-300">Your Puzzles journey</p>
      <ol className="mt-3 flex gap-2" aria-label="Onboarding progress">{steps.map((label, index) =>
        <li key={label} className="min-w-0 flex-1" aria-current={step === index ? 'step' : undefined}>
          <div className={`h-2 rounded-full ${index <= step ? 'bg-indigo-600' : 'bg-slate-200 dark:bg-slate-700'}`} />
          <span className="mt-1 block truncate text-[11px] text-slate-600 dark:text-slate-300">{index + 1}. {label}</span>
        </li>)}</ol>
    </div>
    <div className="grid gap-6 p-5 sm:p-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:items-center">
      <div className="flex min-h-44 items-center justify-center rounded-2xl bg-indigo-50 p-4 dark:bg-slate-800">
        <img className="max-h-72 w-full object-contain" src={[welcomeArt, avatar, birthdayArt, talentArt, readyArt][step]} alt="" decoding="async" />
      </div>
      <div className="min-w-0 space-y-5" key={step}>
        {step === 0 && <><h1 className="text-3xl font-bold tracking-tight">Welcome, {name}!</h1><p className="text-slate-600 dark:text-slate-300">Let’s make your Puzzles space feel like yours. You can tell us a little about yourself in a few easy steps.</p><p className="text-sm text-slate-600 dark:text-slate-300">These details are optional and used for your student profile. You can skip any of them.</p></>}
        {step === 1 && <><h1 className="text-2xl font-bold">Choose your avatar</h1><p className="text-sm text-slate-600 dark:text-slate-300">Choose an option or skip it. Your profile will use the default avatar when no option is selected.</p><div className="grid grid-cols-3 gap-2">{([['male', maleArt, 'Male'], ['female', femaleArt, 'Female'], ['skip', defaultArt, 'Skip']] as const).map(([value, image, label]) => <button key={value} type="button" aria-pressed={value === 'skip' ? !gender : gender === value} onClick={() => setGender(value === 'skip' ? undefined : value)} className={`rounded-xl border-2 p-2 text-center focus-visible:outline-2 focus-visible:outline-indigo-500 ${(value === 'skip' ? !gender : gender === value) ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950' : 'border-slate-200 dark:border-slate-700'}`}><img src={image} alt="" className="mx-auto h-20 w-full object-contain" /><span className="text-sm font-semibold">{label}</span></button>)}</div></>}
        {step === 2 && <><h1 className="text-2xl font-bold">When is your birthday?</h1><p className="text-sm text-slate-600 dark:text-slate-300">This is optional. You can leave it blank or skip this step.</p><label htmlFor="student-birthday" className="block text-sm font-semibold">Date of birth</label><input id="student-birthday" type="date" value={dateOfBirth} max={today} onChange={(event) => setDateOfBirth(event.target.value)} className="w-full min-h-11 rounded-xl border border-slate-300 bg-white p-3 text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white" />{dateOfBirth && !validDateOfBirth(dateOfBirth, today) && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">Enter a valid date that is not in the future.</p>}</>}
        {step === 3 && <><h1 className="text-2xl font-bold">What do you enjoy?</h1><p className="text-sm text-slate-600 dark:text-slate-300">Pick any talents you like, add your own, or leave this blank.</p><div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-slate-700"><div className="flex flex-wrap gap-2">{TALENTS.map((id) => <button type="button" key={id} aria-pressed={selectedTalents.includes(id)} onClick={() => setSelectedTalents((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id])} className={`rounded-full border px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-indigo-500 ${selectedTalents.includes(id) ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 text-slate-800 dark:border-slate-600 dark:text-slate-100'}`}>{id.replaceAll('_', ' ')}</button>)}</div></div><div><label htmlFor="custom-talent" className="block text-sm font-semibold">Add a talent</label><div className="mt-1 flex flex-wrap gap-2"><input id="custom-talent" value={customInput} onChange={(event) => { setCustomInput(event.target.value); setCustomError(null); }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addCustom(); } }} className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white" /><button type="button" onClick={addCustom} className={secondary}>Add</button></div>{customError && <p role="alert" className="mt-1 text-sm text-rose-700 dark:text-rose-300">{customError}</p>}</div><ul className="flex flex-wrap gap-2">{customTalents.map((talent) => <li key={talent} className="flex items-center gap-1 rounded-full bg-indigo-50 px-3 py-1 text-sm text-indigo-900 dark:bg-indigo-950 dark:text-indigo-100">{talent}<button type="button" aria-label={`Remove ${talent}`} onClick={() => setCustomTalents((items) => items.filter((item) => item !== talent))} className="rounded-full px-1 focus-visible:outline-2 focus-visible:outline-indigo-500">×</button></li>)}</ul></>}
        {step === 4 && <><h1 className="text-2xl font-bold">Ready for your journey?</h1><p className="text-slate-600 dark:text-slate-300">Your Puzzles space is waiting. Review your choices or finish to save your profile.</p><dl className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-800"><div><dt className="font-semibold">Avatar</dt><dd>{gender ?? 'Default'}</dd></div><div><dt className="font-semibold">Birthday</dt><dd>{dateOfBirth || 'Not added'}</dd></div><div><dt className="font-semibold">Talents</dt><dd>{[...selectedTalents.map((id) => id.replaceAll('_', ' ')), ...customTalents].join(', ') || 'Not added'}</dd></div></dl></>}
        {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
        <div className="flex flex-wrap gap-2 pt-2">{step > 0 && <button type="button" disabled={busy} onClick={() => go(step - 1)} className={secondary}>Back</button>}{step === 2 && <button type="button" disabled={busy} onClick={() => { setDateOfBirth(''); go(3); }} className={secondary}>Skip</button>}<button type="button" disabled={busy || (!assessmentReady && step === 4) || (!!completedElsewhere && step === 4) || (step === 2 && !!dateOfBirth && !validDateOfBirth(dateOfBirth, today))} onClick={() => step === 4 ? void finish() : go(step + 1)} className={primary}>{busy ? 'Saving…' : step === 0 ? 'Get Started' : step === 4 ? 'Finish' : 'Continue'}</button>{completedElsewhere && <button type="button" onClick={() => onSaved(completedElsewhere)} className={secondary}>Continue with saved profile</button>}</div>
      </div>
    </div>
  </section>;
}
