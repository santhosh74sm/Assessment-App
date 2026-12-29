import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CalendarDays, Check, CircleAlert, LoaderCircle, Monitor, Moon, Pencil, RefreshCw, SkipForward, Sparkles, Sun, TriangleAlert } from 'lucide-react';
import { authenticatedFetch } from '../auth/authClient.ts';
import { getAuthHeaders } from '../utils/csrf.ts';
import { useTheme } from '../context/ThemeContext.tsx';
import { customTalentError, isStudentProfile, normalizeCustomTalent, saveStudentOnboarding, TALENTS, validDateOfBirth } from '../studentProfile.ts';
import { enqueueDraftWrite, onboardingRecoveryPanel, readOnboardingDraft, reconcileOnboardingDraft, restoredOnboardingStep, runDraftSaveSafely, writeOnboardingDraft } from '../onboardingDraft.ts';
import type { DraftAttempt, DraftSnapshot } from '../onboardingDraft.ts';
import { fetchJsonWithTimeout } from '../utils/studentAnswerSave.ts';
import type { StudentOnboardingDraft, StudentProfile } from '../types.ts';
import { birthdayBounds } from '../../shared/studentBirthday.ts';
import { birthdayDays, birthdayFromParts, birthdayMonths, birthdayPartsFromDate, birthdayYears, changeBirthdayPart, emptyBirthdayParts } from '../birthdayDropdown.ts';
import type { BirthdayParts } from '../birthdayDropdown.ts';
import { createSecureUuid, SecureRandomUnavailableError } from '../utils/secureUuid.ts';
import welcomeMascot from '../assets/images/onboarding/welcome-mascot.webp';
import maleArt from '../assets/images/onboarding/avatar-male.webp';
import femaleArt from '../assets/images/onboarding/avatar-female.webp';
import defaultArt from '../assets/images/onboarding/avatar-default.webp';
import birthdayArt from '../assets/images/onboarding/birthday-cake.webp';
import talentArt from '../assets/images/onboarding/talent-mascot.webp';
import readyArt from '../assets/images/student-onboarding/student-onboarding/journey-ready.webp';
import './StudentOnboarding.css';

const steps = ['Welcome', 'Avatar', 'Birthday', 'Talent', 'Review'];
const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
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
  const [birthdayParts, setBirthdayParts] = useState<BirthdayParts>(() => birthdayPartsFromDate(profile.dateOfBirth ?? '', birthdayBounds().max));
  const [selectedTalents, setSelectedTalents] = useState<string[]>(() => [...profile.selectedTalents]);
  const [customTalents, setCustomTalents] = useState<string[]>(() => [...profile.customTalents]);
  const [customInput, setCustomInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [revision, setRevision] = useState(profile.revision);
  const [completedElsewhere, setCompletedElsewhere] = useState<StudentProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadingAction, setLoadingAction] = useState<'back' | 'skip' | 'primary' | null>(null);
  const busyRef = useRef(false);
  const navigationFeedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [restoreStatus, setRestoreStatus] = useState<'loading' | 'ready' | 'error' | 'auth'>('loading');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'error' | 'unconfirmed' | 'auth'>('idle');
  const [retryBusy, setRetryBusy] = useState(false);
  const retryPending = useRef(false);
  const [draftConflict, setDraftConflict] = useState<{ draft: StudentOnboardingDraft | null } | null>(null);
  const conflictRef = useRef(false);
  const authExpired = useRef(false);
  const writeGeneration = useRef(0);
  const navigationEpoch = useRef(0);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queuedAutosave = useRef<{ snapshot: DraftSnapshot; epoch: number } | null>(null);
  const autosaveRunning = useRef(false);
  const draftRevision = useRef(0);
  const persistedSnapshot = useRef<DraftSnapshot | null>(null);
  const uncertainAttempt = useRef<DraftAttempt | null>(null);
  const writeTail = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  const recoveryRef = useRef<HTMLDivElement>(null);
  const lastVisibleRecovery = useRef<'none' | 'draft' | 'conflict' | 'assessment'>('none');
  const { min: earliestBirthday, max: today } = birthdayBounds();
  const selectedBirthday = birthdayFromParts(birthdayParts, earliestBirthday, today);
  const selectBirthdayPart = (part: keyof BirthdayParts, value: string) => {
    const next = changeBirthdayPart(birthdayParts, part, value, earliestBirthday, today);
    setBirthdayParts(next);
    const completed = birthdayFromParts(next, earliestBirthday, today);
    if (completed) setDateOfBirth(completed);
  };
  const snapshot = (destination = step, birthday = dateOfBirth): DraftSnapshot => ({ step: destination, gender, dateOfBirth: birthday || undefined, selectedTalents: [...selectedTalents], customTalents: [...customTalents] });
  const sameSnapshot = (a: DraftSnapshot, b: DraftSnapshot) => JSON.stringify(a) === JSON.stringify(b);

  const acceptDraft = (draft: StudentOnboardingDraft | null) => {
    const restoredStep = restoredOnboardingStep(draft, today);
    writeGeneration.current++;
    draftRevision.current = draft?.revision ?? 0;
    uncertainAttempt.current = null;
    persistedSnapshot.current = draft ? { step: restoredStep, gender: draft.gender, dateOfBirth: draft.dateOfBirth, selectedTalents: draft.selectedTalents, customTalents: draft.customTalents } : null;
    setStep(restoredStep);
    setGender(draft ? draft.gender : profile.gender);
    const restoredBirthday = draft ? draft.dateOfBirth ?? '' : profile.dateOfBirth ?? '';
    setDateOfBirth(restoredBirthday);
    setBirthdayParts(birthdayPartsFromDate(restoredBirthday, today));
    setSelectedTalents(draft ? [...draft.selectedTalents] : [...profile.selectedTalents]);
    setCustomTalents(draft ? [...draft.customTalents] : [...profile.customTalents]);
    conflictRef.current = false;
    authExpired.current = false;
    setCustomInput(''); setError(null); setCustomError(null); setDraftConflict(null); setSaveStatus('idle');
  };

  const checkCompleted = async () => {
    try {
      const result = await fetchJsonWithTimeout(authenticatedFetch, '/api/auth/me', { headers: getAuthHeaders(token), cache: 'no-store' }, 10000);
      const data = result.body && typeof result.body === 'object' ? result.body as Record<string, unknown> : null;
      if (mounted.current && isStudentProfile(data?.studentProfile) && data.studentProfile.completed) onSaved(data.studentProfile);
      else if (mounted.current) setError('We could not verify your completed profile. Please retry.');
    } catch { if (mounted.current) setError('We could not verify your completed profile. Please retry.'); }
  };

  const restore = async (signal?: AbortSignal) => {
    setRestoreStatus('loading');
    const result = await readOnboardingDraft(authenticatedFetch, getAuthHeaders(token), signal);
    if (!mounted.current || signal?.aborted) return;
    if (result.kind === 'ready') { acceptDraft(result.draft); setRestoreStatus('ready'); }
    else if (result.kind === 'completed') { setRestoreStatus('error'); await checkCompleted(); }
    else setRestoreStatus(result.kind === 'auth' ? 'auth' : 'error');
  };

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void restore(controller.signal);
    return () => { mounted.current = false; controller.abort(); if (navigationFeedbackTimer.current) clearTimeout(navigationFeedbackTimer.current); navigationFeedbackTimer.current = null; };
  }, [token]);

  const beginNavigation = (action: 'back' | 'skip' | 'primary') => {
    busyRef.current = true;
    setBusy(true);
    if (navigationFeedbackTimer.current) clearTimeout(navigationFeedbackTimer.current);
    navigationFeedbackTimer.current = setTimeout(() => {
      navigationFeedbackTimer.current = null;
      if (mounted.current && busyRef.current) setLoadingAction(action);
    }, 250);
  };
  const endNavigation = () => {
    if (navigationFeedbackTimer.current) clearTimeout(navigationFeedbackTimer.current);
    navigationFeedbackTimer.current = null;
    busyRef.current = false;
    if (mounted.current) { setLoadingAction(null); setBusy(false); }
  };

  const showRecoverableSaveError = (error: unknown) => {
    if (!mounted.current) return;
    setSaveStatus('error');
    setError(error instanceof SecureRandomUnavailableError
      ? 'This browser cannot securely save progress here. Try a secure connection or another browser, then select Retry Save.'
      : 'Your progress was not saved. Check your connection and select Retry Save.');
  };

  const saveDraft = (next: DraftSnapshot, autoEpoch?: number): Promise<boolean> => {
    const generation = writeGeneration.current;
    return enqueueDraftWrite(writeTail, () => runDraftSaveSafely(async () => {
      if (!mounted.current || restoreStatus !== 'ready' || conflictRef.current || authExpired.current || generation !== writeGeneration.current) return false;
      if (uncertainAttempt.current) {
        const checked = await reconcileOnboardingDraft(uncertainAttempt.current, authenticatedFetch, getAuthHeaders(token));
        if (!mounted.current) return false;
        if (checked.kind === 'saved') {
          draftRevision.current = checked.draft.revision;
          persistedSnapshot.current = { step: checked.draft.step, gender: checked.draft.gender, dateOfBirth: checked.draft.dateOfBirth, selectedTalents: checked.draft.selectedTalents, customTalents: checked.draft.customTalents };
          uncertainAttempt.current = null;
        } else if (checked.kind === 'retry') uncertainAttempt.current = null;
        else if (checked.kind === 'conflict') { uncertainAttempt.current = null; conflictRef.current = true; writeGeneration.current++; setDraftConflict({ draft: checked.draft }); setSaveStatus('error'); setError('Your progress changed in another tab. Choose which version to keep.'); return false; }
        else if (checked.kind === 'completed') { await checkCompleted(); return false; }
        else if (checked.kind === 'auth') { authExpired.current = true; setSaveStatus('auth'); setError('Your session has expired. Please sign in again.'); return false; }
        else { setSaveStatus('unconfirmed'); setError('We could not confirm your last save. Check your connection and select Retry.'); return false; }
      }
      if (persistedSnapshot.current && sameSnapshot(persistedSnapshot.current, next)) { setSaveStatus('idle'); setError(null); return true; }
      setSaveStatus('saving');
      const attempt = { snapshot: next, expectedRevision: draftRevision.current, writeId: createSecureUuid() };
      const result = await writeOnboardingDraft(attempt, authenticatedFetch, getAuthHeaders(token));
      if (!mounted.current) return false;
      if (result.kind === 'saved') {
        draftRevision.current = result.draft.revision;
        persistedSnapshot.current = { step: result.draft.step, gender: result.draft.gender, dateOfBirth: result.draft.dateOfBirth, selectedTalents: result.draft.selectedTalents, customTalents: result.draft.customTalents };
        setSaveStatus('idle'); setError(null); return true;
      }
      if (result.kind === 'conflict') { conflictRef.current = true; writeGeneration.current++; setDraftConflict({ draft: result.draft }); setError('Your progress changed in another tab. Choose which version to keep.'); }
      else if (result.kind === 'completed') { setSaveStatus('idle'); if (result.profile) onSaved(result.profile); else await checkCompleted(); return false; }
      else if (result.kind === 'unconfirmed') { uncertainAttempt.current = result.attempt; setError('We could not confirm your last save. Check your connection and select Retry.'); }
      else { if (result.kind === 'auth') authExpired.current = true; setError(result.kind === 'auth' ? 'Your session has expired. Please sign in again.' : result.kind === 'validation' ? 'Check your birthday and talents, then retry saving.' : 'Your progress was not saved. Check your connection and select Retry.'); }
      setSaveStatus(result.kind === 'unconfirmed' ? 'unconfirmed' : result.kind === 'auth' ? 'auth' : 'error');
      return false;
    }, showRecoverableSaveError), () => navigationEpoch.current, autoEpoch);
  };

  const coalesceAutosave = (next: DraftSnapshot, epoch: number) => {
    queuedAutosave.current = { snapshot: next, epoch };
    if (autosaveRunning.current) return;
    autosaveRunning.current = true;
    void (async () => {
      try {
        while (queuedAutosave.current && mounted.current) {
          const target = queuedAutosave.current;
          queuedAutosave.current = null;
          if (!await saveDraft(target.snapshot, target.epoch)) {
            if (target.epoch !== navigationEpoch.current && queuedAutosave.current) continue;
            queuedAutosave.current = null;
            break;
          }
        }
      } catch (error) { showRecoverableSaveError(error); }
      finally { autosaveRunning.current = false; }
    })();
  };

  useEffect(() => {
    if (restoreStatus !== 'ready' || draftConflict) return;
    const next = snapshot();
    if (step === 0 && !persistedSnapshot.current && !next.gender && !next.dateOfBirth && !next.selectedTalents.length && !next.customTalents.length) return;
    if (persistedSnapshot.current && sameSnapshot(persistedSnapshot.current, next)) return;
    const epoch = navigationEpoch.current;
    const timer = setTimeout(() => { autosaveTimer.current = null; if (navigationEpoch.current === epoch) coalesceAutosave(next, epoch); }, 500);
    autosaveTimer.current = timer;
    return () => { clearTimeout(timer); if (autosaveTimer.current === timer) autosaveTimer.current = null; };
  }, [restoreStatus, gender, dateOfBirth, selectedTalents, customTalents, draftConflict]);

  const go = async (next: number, birthday = dateOfBirth, action: 'back' | 'skip' | 'primary' = 'primary') => {
    if (busyRef.current || restoreStatus !== 'ready') return;
    navigationEpoch.current++;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = null;
    queuedAutosave.current = null;
    beginNavigation(action);
    try {
      if (await saveDraft(snapshot(next, birthday)) && mounted.current) {
        setError(null); setCustomError(null); setDateOfBirth(birthday);
        if (step === 2 && next === 3 && !birthday) setBirthdayParts(emptyBirthdayParts());
        setStep(next);
      }
    } catch (error) { showRecoverableSaveError(error); }
    finally { endNavigation(); }
  };

  const retrySave = () => {
    if (retryPending.current) return;
    retryPending.current = true;
    setRetryBusy(true);
    void (async () => {
      try { await saveDraft(snapshot()); }
      catch (error) { showRecoverableSaveError(error); }
      finally {
        retryPending.current = false;
        if (mounted.current) setRetryBusy(false);
      }
    })();
  };
  const useLatestDraft = () => { if (draftConflict) acceptDraft(draftConflict.draft); };
  const keepMyChoices = () => {
    if (!draftConflict) return;
    writeGeneration.current++;
    draftRevision.current = draftConflict.draft?.revision ?? 0;
    persistedSnapshot.current = draftConflict.draft ? { step: draftConflict.draft.step, gender: draftConflict.draft.gender, dateOfBirth: draftConflict.draft.dateOfBirth, selectedTalents: draftConflict.draft.selectedTalents, customTalents: draftConflict.draft.customTalents } : null;
    conflictRef.current = false;
    setDraftConflict(null);
    setError(null);
  };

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
      setError('Choose a real date from the last 120 years, up to today, or select Skip.'); setStep(2); return;
    }
    navigationEpoch.current++;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = null;
    queuedAutosave.current = null;
    beginNavigation('primary'); setError(null);
    let draftSaved = false;
    try {
      if (!await saveDraft(snapshot())) return;
      draftSaved = true;
      const result = await saveStudentOnboarding({ gender, dateOfBirth: dateOfBirth || undefined, selectedTalents, customTalents },
        revision, authenticatedFetch, getAuthHeaders(token), draftRevision.current);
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
    } catch (error) {
      if (!draftSaved) showRecoverableSaveError(error);
      else if (mounted.current) setError('We could not confirm your profile. Your choices are here. Please try again.');
    } finally { endNavigation(); }
  };

  const recoveryPanel = onboardingRecoveryPanel(step, assessmentCheckFailed, saveStatus, !!draftConflict);
  const visibleRecovery = recoveryPanel === 'draft' && !error ? 'none' : recoveryPanel;

  useEffect(() => {
    if (visibleRecovery === 'none') {
      if (lastVisibleRecovery.current === 'assessment' && (assessmentReady || step !== 4)) lastVisibleRecovery.current = 'none';
      if (lastVisibleRecovery.current === 'draft' && saveStatus === 'idle' && !busy && !retryBusy) lastVisibleRecovery.current = 'none';
      if (lastVisibleRecovery.current === 'conflict' && !draftConflict && saveStatus === 'idle') lastVisibleRecovery.current = 'none';
      return;
    }
    if (lastVisibleRecovery.current === visibleRecovery) return;
    lastVisibleRecovery.current = visibleRecovery;
    const panel = recoveryRef.current;
    if (!panel) return;
    const bounds = panel.getBoundingClientRect();
    if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
      panel.scrollIntoView({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }, [visibleRecovery, assessmentReady, step, saveStatus, busy, retryBusy, draftConflict]);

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
      <nav className="student-onboarding-progress" aria-label="Onboarding progress">
        <ol>{steps.map((label, index) =>
          <li key={label} className={index === step ? 'current' : index < step ? 'complete' : ''} aria-current={step === index ? 'step' : undefined}>
            <span className="student-onboarding-progress-number">{index + 1}</span><span className="student-onboarding-progress-label">{label}</span>
          </li>)}</ol>
        <p className="student-onboarding-step-count">Step {step + 1} of 5</p>
      </nav>
      <span className="student-onboarding-save-status" role="status" aria-live="polite">{saveStatus === 'saving' ? 'Saving progress' : ''}</span>
      {visibleRecovery !== 'none' && <div ref={recoveryRef} className="student-onboarding-recovery-slot">
        {visibleRecovery === 'draft' && <div role="alert" className="student-onboarding-save-recovery">
          <div className="student-onboarding-save-recovery-heading"><CircleAlert size={21} aria-hidden="true" /><div><strong>{saveStatus === 'unconfirmed' ? 'Save status unconfirmed' : 'Your progress needs attention'}</strong><p>{error}</p></div></div>
          <button type="button" disabled={retryBusy || busy} onClick={retrySave}><RefreshCw size={17} aria-hidden="true" />{retryBusy ? 'Checking…' : 'Retry Save'}</button>
        </div>}
        {visibleRecovery === 'conflict' && draftConflict && <div role="alert" className="student-onboarding-conflict-recovery">
          <div className="student-onboarding-conflict-heading"><TriangleAlert size={22} aria-hidden="true" /><div><strong>Progress changed in another tab</strong><p>Your choices are still here. Choose which progress you want to keep.</p></div></div>
          <div className="student-onboarding-conflict-actions">
            <button type="button" className="student-onboarding-conflict-saved" onClick={useLatestDraft}><RefreshCw size={17} aria-hidden="true" />Use Saved Progress</button>
            <button type="button" className="student-onboarding-conflict-local" onClick={keepMyChoices}><Check size={17} aria-hidden="true" />Keep My Choices</button>
          </div>
        </div>}
        {visibleRecovery === 'assessment' && <div role="alert" className="student-onboarding-save-recovery student-onboarding-assessment-recovery">
          <div className="student-onboarding-save-recovery-heading"><CircleAlert size={21} aria-hidden="true" /><div><strong>Assessment check unavailable</strong><p>We couldn’t check for active assessments. Check your connection and try again before finishing.</p></div></div>
          <button type="button" onClick={onRetryAssessments}><RefreshCw size={17} aria-hidden="true" />Retry Assessment Check</button>
        </div>}
      </div>}
      <svg className="student-onboarding-puzzle student-onboarding-puzzle-left" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
      <svg className="student-onboarding-puzzle student-onboarding-puzzle-right" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" /></svg>
      {restoreStatus !== 'ready' ? <div className="student-onboarding-stage student-onboarding-legacy" role="status"><div className="student-onboarding-copy"><h1>{restoreStatus === 'loading' ? 'Loading your progress…' : 'Could not load your progress'}</h1><p>{restoreStatus === 'auth' ? 'Your session has expired. Please sign in again.' : restoreStatus === 'error' ? 'We could not check your saved progress. Check your connection and retry.' : 'Checking your saved onboarding choices.'}</p>{restoreStatus === 'error' && <button type="button" className={primary} onClick={() => void restore()}>Retry</button>}</div></div> : <div className={`student-onboarding-stage ${step === 0 ? 'student-onboarding-welcome' : step === 1 ? 'student-onboarding-avatar' : step === 2 ? 'student-onboarding-birthday' : step === 3 ? 'student-onboarding-talent' : 'student-onboarding-legacy'}`}>
        <div className="student-onboarding-art"><img src={step < 2 ? welcomeMascot : [birthdayArt, talentArt, readyArt][step - 2]} alt="" decoding="async" /></div>
        <div className="student-onboarding-copy" key={step}>
        {step === 0 && <><h1>Welcome!</h1><h2>Let’s get to know you!</h2><p className="student-onboarding-greeting">Welcome, {name}.</p><p>Complete a few simple steps to set up your profile and start your assessment journey.</p><p className="student-onboarding-optional">These details are optional and used for your student profile. You can skip any of them.</p></>}
        {step === 1 && <><h1>Choose your avatar!</h1><p>Pick an avatar or skip it. Your profile will use the default avatar when no option is selected.</p><div className="student-onboarding-avatar-options">{([['male', maleArt, 'Male'], ['female', femaleArt, 'Female'], ['skip', defaultArt, 'Skip']] as const).map(([value, image, label]) => { const selected = value === 'skip' ? !gender : gender === value; return <button key={value} type="button" disabled={busy} aria-pressed={selected} onClick={() => setGender(value === 'skip' ? undefined : value)} className={`student-onboarding-avatar-option ${selected ? 'selected' : ''}`}><span className="student-onboarding-avatar-image"><img src={image} alt="" /></span><span className="student-onboarding-avatar-label">{label}</span>{selected && <Check className="student-onboarding-avatar-check" size={17} aria-hidden="true" />}</button>; })}</div></>}
        {step === 2 && <>
          <span className="student-onboarding-birthday-badge" aria-hidden="true"><CalendarDays /></span>
          <h1>When is your <span>birthday?</span></h1>
          <p>This is optional. You can leave it blank or skip this step.</p>
          <fieldset className="student-onboarding-birthday-fields">
            <legend className="student-onboarding-birthday-label">Date of birth</legend>
            <div className="student-onboarding-birthday-selects">
              <label htmlFor="student-birthday-day">Day
                <select id="student-birthday-day" value={birthdayParts.day} disabled={busy} onChange={(event) => selectBirthdayPart('day', event.target.value)}>
                  <option value="">Day</option>
                  {birthdayDays(birthdayParts.year, birthdayParts.month, earliestBirthday, today).map((day) => <option key={day} value={day}>{Number(day)}</option>)}
                </select>
              </label>
              <label htmlFor="student-birthday-month">Month
                <select id="student-birthday-month" value={birthdayParts.month} disabled={busy} onChange={(event) => selectBirthdayPart('month', event.target.value)}>
                  <option value="">Month</option>
                  {birthdayMonths(birthdayParts.year, earliestBirthday, today).map((month) => <option key={month} value={month}>{monthNames[Number(month) - 1]}</option>)}
                </select>
              </label>
              <label htmlFor="student-birthday-year">Year
                <select id="student-birthday-year" value={birthdayParts.year} disabled={busy} onChange={(event) => selectBirthdayPart('year', event.target.value)}>
                  <option value="">Year</option>
                  {birthdayYears(earliestBirthday, today).map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
              </label>
            </div>
          </fieldset>
          {dateOfBirth && !validDateOfBirth(dateOfBirth, today) && <p role="alert" className="student-onboarding-birthday-error">Choose a real date from the last 120 years, up to today, or select Skip.</p>}
        </>}
        {step === 3 && <>
          <h1 className="student-onboarding-talent-title">Discover your <span>talents!</span></h1>
          <p className="student-onboarding-talent-intro">Pick any talents you like, add your own, or leave this blank.</p>
          <div className="student-onboarding-talent-options" role="group" aria-label="Talents">
            {TALENTS.map((id) => {
              const selected = selectedTalents.includes(id);
              return <button type="button" key={id} disabled={busy} aria-pressed={selected}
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
              <input id="custom-talent" disabled={busy} value={customInput} placeholder="Type a talent"
                onChange={(event) => { setCustomInput(event.target.value); setCustomError(null); }}
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (customInput.trim()) addCustom(); } }} />
              <button type="button" onClick={addCustom} disabled={busy || !customInput.trim()} className="student-onboarding-talent-add">+ Add</button>
            </div>
            {customError && <p role="alert" className="student-onboarding-talent-error">{customError}</p>}
          </div>
          {customTalents.length > 0 && <div className="student-onboarding-talent-added">
            <p className="student-onboarding-talent-added-label">Added talents</p>
            <ul className="student-onboarding-talent-custom-list">{customTalents.map((talent) =>
              <li key={talent}><Sparkles size={15} aria-hidden="true" /><span>{talent}</span>
                <button type="button" disabled={busy} aria-label={`Remove ${talent}`}
                  onClick={() => setCustomTalents((items) => items.filter((item) => item !== talent))}>×</button></li>)}</ul>
          </div>}
        </>}
        {step === 4 && <><h1 className="text-2xl font-bold">Ready for your journey?</h1><p className="text-slate-600 dark:text-slate-300">Your Puzzles space is waiting. Review your choices or finish to save your profile.</p><dl className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm dark:bg-slate-800"><div><dt className="font-semibold">Avatar</dt><dd>{gender ?? 'Default'}</dd></div><div><dt className="font-semibold">Birthday</dt><dd>{dateOfBirth || 'Not added'}</dd></div><div><dt className="font-semibold">Talents</dt><dd>{[...selectedTalents.map((id) => id.replaceAll('_', ' ')), ...customTalents].join(', ') || 'Not added'}</dd></div></dl></>}
        {error && !draftConflict && recoveryPanel !== 'draft' && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
        <div className={step < 4 ? 'student-onboarding-navigation' : 'flex flex-wrap gap-2 pt-2'}>
          {step > 0 && <button type="button" disabled={busy || retryBusy || !!draftConflict || saveStatus === 'auth'} onClick={() => void go(step - 1, dateOfBirth, 'back')} className={`${step < 4 ? 'student-onboarding-back' : secondary} student-onboarding-nav-button`} aria-label={loadingAction === 'back' ? 'Saving progress' : undefined}><span className={`student-onboarding-nav-content${loadingAction === 'back' ? ' is-loading' : ''}`}>{step < 4 && <ArrowLeft size={19} aria-hidden="true" />}Back</span>{loadingAction === 'back' && <LoaderCircle className="student-onboarding-nav-spinner" aria-hidden="true" />}</button>}
          {step === 2 && <button type="button" disabled={busy || retryBusy || !!draftConflict || saveStatus === 'auth'} onClick={() => void go(3, '', 'skip')} className="student-onboarding-back student-onboarding-nav-button" aria-label={loadingAction === 'skip' ? 'Saving progress' : undefined}><span className={`student-onboarding-nav-content${loadingAction === 'skip' ? ' is-loading' : ''}`}>Skip<SkipForward size={19} aria-hidden="true" /></span>{loadingAction === 'skip' && <LoaderCircle className="student-onboarding-nav-spinner" aria-hidden="true" />}</button>}
          <button type="button" disabled={busy || retryBusy || !!draftConflict || saveStatus === 'auth' || (!assessmentReady && step === 4) || (!!completedElsewhere && step === 4) || (step === 2 && !selectedBirthday)} onClick={() => step === 4 ? void finish() : void go(step + 1, step === 2 ? selectedBirthday : dateOfBirth)} className={`${step < 4 ? 'student-onboarding-next' : primary} student-onboarding-nav-button`} aria-label={loadingAction === 'primary' ? 'Saving progress' : undefined}><span className={`student-onboarding-nav-content${loadingAction === 'primary' ? ' is-loading' : ''}`}>{step === 0 ? 'Let’s Begin' : step === 4 ? 'Finish' : 'Continue'}{step < 4 && <ArrowRight size={20} aria-hidden="true" />}</span>{loadingAction === 'primary' && <LoaderCircle className="student-onboarding-nav-spinner" aria-hidden="true" />}</button>
          {completedElsewhere && <button type="button" onClick={() => onSaved(completedElsewhere)} className={secondary}>Continue with saved profile</button>}
        </div>
      </div>
    </div>}
    </div>
    <svg className="student-onboarding-waves" viewBox="0 0 1440 150" preserveAspectRatio="none" aria-hidden="true"><path className="student-onboarding-wave-back" d="M0 45C170-15 244 150 451 83S716 20 907 89s280-90 533-43v104H0Z"/><path className="student-onboarding-wave-front" d="M0 93c172-55 211 90 431 25s264-64 466 5 329-88 543-12v39H0Z"/></svg>
  </section>;
}
