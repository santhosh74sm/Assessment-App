import { useLayoutEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, CalendarDays, Check, Plus, Sparkles, Trash2, UserRound } from 'lucide-react';
import type { StudentProfile } from '../types.ts';
import { TALENTS, customTalentError, normalizeCustomTalent, validDateOfBirth } from '../studentProfile.ts';
import { birthdayDays, birthdayFromParts, birthdayMonths, birthdayPartsFromDate, birthdayYears, changeBirthdayPart, emptyBirthdayParts, type BirthdayParts } from '../birthdayDropdown.ts';
import { birthdayBounds } from '../../shared/studentBirthday.ts';

const maleArt = new URL('../assets/images/onboarding/avatar-male.webp', import.meta.url).href;
const femaleArt = new URL('../assets/images/onboarding/avatar-female.webp', import.meta.url).href;
const defaultArt = new URL('../assets/images/onboarding/avatar-default.webp', import.meta.url).href;
const welcomeMascot = new URL('../assets/images/onboarding/welcome-mascot.webp', import.meta.url).href;

export type StudentEditProfilePayload = {
  gender: 'male' | 'female' | null;
  dateOfBirth: string | null;
  selectedTalents: string[];
  customTalents: string[];
  expectedRevision: number;
};

type Props = {
  profile: StudentProfile;
  onBack: () => void;
  onCancel: () => void;
  onSubmit: (changes: StudentEditProfilePayload) => void;
  onDirtyChange?: (dirty: boolean) => void;
  busy?: boolean;
  saveBlocked?: boolean;
  locked?: boolean;
};

const talentIcons: Record<(typeof TALENTS)[number], string> = {
  drawing: '🎨', music: '🎵', singing: '🎤', dancing: '💃', sports: '⚽', acting: '🎭',
  coding: '💻', mathematics: '🔢', science: '🔬', problem_solving: '🧩',
  logical_thinking: '🧠', creativity: '✨', reading: '📚', writing: '✏️',
  storytelling: '📖', public_speaking: '🎙️', leadership: '🌟', teamwork: '🤝',
  photography: '📷', crafts: '🧵', chess: '♟️', gardening: '🌱', cooking: '🍳', designing: '🖌️',
};
const knownTalents = new Set<string>(TALENTS);
const talentLabel = (value: string) => value.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
const normalizedSet = (values: string[], custom = false) => [...new Set(values.map((value) => custom ? normalizeCustomTalent(value).toLocaleLowerCase() : value))].sort().join('\u0000');

type EditSnapshot = { gender: 'male' | 'female' | null; dateOfBirth: string | null; selectedTalents: string[]; customTalents: string[]; revision: number };
type EditDraft = Pick<EditSnapshot, 'gender' | 'selectedTalents' | 'customTalents'> & { birthday: BirthdayParts; customInput: string; birthdayTouched: boolean };

export function editProfileEligibility(original: EditSnapshot, draft: EditDraft, completed: boolean, min: string, max: string) {
  const dateOfBirth = birthdayFromParts(draft.birthday, min, max);
  const birthdayInvalid = !!(draft.birthday.day || draft.birthday.month || draft.birthday.year) && !dateOfBirth;
  const savedBirthdayInvalid = !!original.dateOfBirth && !validDateOfBirth(original.dateOfBirth, max) && !draft.birthdayTouched;
  const selectedValid = draft.selectedTalents.length <= TALENTS.length && draft.selectedTalents.every((value) => knownTalents.has(value));
  const customValid = draft.customTalents.length <= 10 && draft.customTalents.every((value, index) =>
    customTalentError(value, draft.customTalents.filter((_, other) => other !== index).map(normalizeCustomTalent)) === null);
  const dirty = draft.gender !== original.gender || (dateOfBirth || null) !== original.dateOfBirth ||
    normalizedSet(draft.selectedTalents) !== normalizedSet(original.selectedTalents) ||
    normalizedSet(draft.customTalents, true) !== normalizedSet(original.customTalents, true);
  return { dateOfBirth, birthdayInvalid, savedBirthdayInvalid, dirty,
    canSave: completed && !savedBirthdayInvalid && dirty && !birthdayInvalid && !draft.customInput.trim() && selectedValid && customValid };
}

export function editProfilePayload(original: EditSnapshot, draft: EditDraft, dateOfBirth: string): StudentEditProfilePayload {
  return { gender: draft.gender, dateOfBirth: dateOfBirth || null, selectedTalents: [...draft.selectedTalents],
    customTalents: draft.customTalents.map(normalizeCustomTalent), expectedRevision: original.revision };
}

export function StudentEditProfile({ profile, onBack, onCancel, onSubmit, onDirtyChange, busy = false, saveBlocked = false, locked = false }: Props) {
  // Choices initialize once; a confirmed newer baseline can be adopted without losing them.
  const original = {
    gender: profile.gender === 'male' || profile.gender === 'female' ? profile.gender : null,
    dateOfBirth: profile.dateOfBirth ?? null,
    selectedTalents: [...profile.selectedTalents],
    customTalents: [...profile.customTalents],
    revision: profile.revision,
  };
  const [gender, setGender] = useState<'male' | 'female' | null>(original.gender);
  const [birthday, setBirthday] = useState(() => birthdayPartsFromDate(original.dateOfBirth ?? '', birthdayBounds().max));
  const [birthdayTouched, setBirthdayTouched] = useState(false);
  const [selectedTalents, setSelectedTalents] = useState<string[]>(() => [...original.selectedTalents]);
  const [customTalents, setCustomTalents] = useState<string[]>(() => [...original.customTalents]);
  const [customInput, setCustomInput] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const { min, max } = birthdayBounds();
  const draft = { gender, birthday, selectedTalents, customTalents, customInput, birthdayTouched };
  const { dateOfBirth, birthdayInvalid, savedBirthdayInvalid, dirty, canSave } = editProfileEligibility(original, draft, profile.completed, min, max);
  useLayoutEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const pendingCustom = !!customInput.trim();

  const addCustomTalent = () => {
    const error = customTalents.length >= 10 ? 'You can add up to 10 custom talents.' : customTalentError(customInput, customTalents);
    if (error) { setCustomError(error); return; }
    setCustomTalents((current) => [...current, normalizeCustomTalent(customInput)]);
    setCustomInput('');
    setCustomError(null);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || busy || saveBlocked || locked) return;
    onSubmit(editProfilePayload(original, draft, dateOfBirth));
  };

  return <section className="student-edit-profile" aria-labelledby="student-edit-profile-title">
    <header className="student-edit-profile-intro">
      <div className="student-edit-profile-heading"><button className="student-edit-profile-back" type="button" disabled={busy} onClick={onBack} aria-label="Back to My Profile"><ArrowLeft aria-hidden="true" /></button><h1 id="student-edit-profile-title">Edit Profile</h1></div>
      <p>Make your profile yours. Choose the details that show who you are!</p>
    </header>
    <div className="student-edit-profile-layout">
      <aside className="student-edit-profile-welcome" aria-hidden="true"><img src={welcomeMascot} alt="" /><p>A little more about you makes your profile shine!</p></aside>
      <form className="student-edit-profile-form" onSubmit={submit} noValidate aria-busy={busy}>
        <fieldset className="student-edit-profile-fieldset" disabled={busy || locked}>
        <section className="student-edit-profile-card" aria-labelledby="student-edit-avatar-title">
          <h2 id="student-edit-avatar-title"><UserRound aria-hidden="true" />Choose Your Avatar</h2>
          <div className="student-edit-profile-avatar-list" role="group" aria-labelledby="student-edit-avatar-title">
            {([{ value: 'male', label: 'Male', image: maleArt }, { value: 'female', label: 'Female', image: femaleArt }, { value: null, label: 'Default', image: defaultArt }] as const).map((choice) =>
              <button key={choice.label} type="button" className="student-edit-profile-avatar" aria-label={`${choice.label} avatar`} aria-pressed={gender === choice.value} onClick={() => setGender(choice.value)}>
                <span className="student-edit-profile-avatar-image"><img src={choice.image} alt="" />{gender === choice.value && <Check aria-hidden="true" />}</span><span className="student-edit-profile-avatar-label">{choice.label}</span>
              </button>)}
          </div>
        </section>
        <section className="student-edit-profile-card" aria-labelledby="student-edit-birthday-title">
          <h2 id="student-edit-birthday-title"><CalendarDays aria-hidden="true" />Your Birthday</h2>
          <p className="student-edit-profile-help">Your birthday is optional. Pick a date or remove it.</p>
          <div className="student-edit-profile-birthday">
            <label>Day<select value={birthday.day} aria-invalid={birthdayInvalid} onChange={(event) => { setBirthdayTouched(true); setBirthday((current) => changeBirthdayPart(current, 'day', event.target.value, min, max)); }}><option value="">Day</option>{birthdayDays(birthday.year, birthday.month, min, max).map((day) => <option key={day} value={day}>{Number(day)}</option>)}</select></label>
            <label>Month<select value={birthday.month} aria-invalid={birthdayInvalid} onChange={(event) => { setBirthdayTouched(true); setBirthday((current) => changeBirthdayPart(current, 'month', event.target.value, min, max)); }}><option value="">Month</option>{birthdayMonths(birthday.year, min, max).map((month) => <option key={month} value={month}>{new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(new Date(`2024-${month}-01T00:00:00Z`))}</option>)}</select></label>
            <label>Year<select value={birthday.year} aria-invalid={birthdayInvalid} onChange={(event) => { setBirthdayTouched(true); setBirthday((current) => changeBirthdayPart(current, 'year', event.target.value, min, max)); }}><option value="">Year</option>{birthdayYears(min, max).map((year) => <option key={year} value={year}>{year}</option>)}</select></label>
          </div>
          {birthdayInvalid && <p className="student-edit-profile-error" role="status">Choose a complete, valid birthday or remove it.</p>}
          {savedBirthdayInvalid && <p className="student-edit-profile-error" role="status">Your saved birthday needs review before changes can be submitted.</p>}
          <button className="student-edit-profile-remove-birthday" type="button" onClick={() => { setBirthdayTouched(true); setBirthday(emptyBirthdayParts()); }}><Trash2 aria-hidden="true" />Remove Birthday</button>
        </section>
        <section className="student-edit-profile-card" aria-labelledby="student-edit-talents-title">
          <h2 id="student-edit-talents-title"><Sparkles aria-hidden="true" />Your Talents</h2>
          <p className="student-edit-profile-help">Pick as many as you like.</p>
          <div className="student-edit-profile-talents" role="group" aria-labelledby="student-edit-talents-title">
            {TALENTS.map((talent) => {
              const selected = selectedTalents.includes(talent);
              return <button key={talent} type="button" aria-pressed={selected} onClick={() => setSelectedTalents((current) => selected ? current.filter((item) => item !== talent) : [...current, talent])}>
                <span aria-hidden="true">{talentIcons[talent]}</span>{talentLabel(talent)}{selected && <Check aria-hidden="true" />}
              </button>;
            })}
          </div>
          <div className="student-edit-profile-custom">
            <label htmlFor="student-edit-custom-talent">Add your own talent</label>
            <div><input id="student-edit-custom-talent" value={customInput} maxLength={100} aria-describedby={customError ? 'student-edit-custom-error' : pendingCustom ? 'student-edit-custom-pending' : undefined} onChange={(event) => { setCustomInput(event.target.value); setCustomError(null); }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (customInput.trim()) addCustomTalent(); } }} placeholder="e.g. Robotics" /><button type="button" disabled={!pendingCustom || customTalents.length >= 10} onClick={addCustomTalent}><Plus aria-hidden="true" />Add</button></div>
            {customError && <p className="student-edit-profile-error" id="student-edit-custom-error" role="status">{customError}</p>}
            {pendingCustom && !customError && <p className="student-edit-profile-help" id="student-edit-custom-pending">Add or clear this talent before saving.</p>}
            {customTalents.length > 0 && <div className="student-edit-profile-added"><h3>Added talents</h3><ul>{customTalents.map((talent, index) => <li key={`${index}-${talent}`}><span>{talent}</span><button type="button" aria-label={`Remove ${talent}`} onClick={() => { setCustomTalents((current) => current.filter((_, item) => item !== index)); setCustomError(null); }}><Trash2 aria-hidden="true" /></button></li>)}</ul></div>}
          </div>
        </section>
        </fieldset>
        <div className="student-edit-profile-actions"><button type="button" disabled={busy} onClick={onCancel}>Cancel</button><button type="submit" disabled={!canSave || busy || saveBlocked || locked}>{busy ? 'Saving…' : 'Save Changes'}</button></div>
      </form>
    </div>
  </section>;
}
