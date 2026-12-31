import { ArrowLeft, CalendarDays, GraduationCap, Pencil, School, Sparkles, UserRound, IdCard, Layers3 } from 'lucide-react';
import type { AuthenticatedUser } from '../types.ts';
import { TALENTS, customTalentError, validDateOfBirth } from '../studentProfile.ts';
import { formatClassLabel } from '../utils/formatClassLabel.ts';

const avatars = {
  male: new URL('../assets/images/onboarding/avatar-male.webp', import.meta.url).href,
  female: new URL('../assets/images/onboarding/avatar-female.webp', import.meta.url).href,
  default: new URL('../assets/images/onboarding/avatar-default.webp', import.meta.url).href,
};
const knownTalents = new Set<string>(TALENTS);
const talentIcons: Record<(typeof TALENTS)[number], string> = {
  drawing: '🎨', music: '🎵', singing: '🎤', dancing: '💃', sports: '⚽', acting: '🎭',
  coding: '💻', mathematics: '🔢', science: '🔬', problem_solving: '🧩',
  logical_thinking: '🧠', creativity: '✨', reading: '📚', writing: '✏️',
  storytelling: '📖', public_speaking: '🎙️', leadership: '🌟', teamwork: '🤝',
  photography: '📷', crafts: '🧵', chess: '♟️', gardening: '🌱', cooking: '🍳', designing: '🖌️',
};
const present = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : 'Not available';
const talentLabel = (value: string) => value.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
const roundedPuzzlePath = 'M8 4h10a3 3 0 0 1 3 3v2c0 1.4 1.1 2.5 2.5 2.5.9 0 1.6-.5 2-1.3a4 4 0 0 1 7 0c.4.8 1.1 1.3 2 1.3 1.4 0 2.5-1.1 2.5-2.5V7a3 3 0 0 1 3-3h1a4 4 0 0 1 4 4v10a3 3 0 0 1-3 3h-2c-1.4 0-2.5 1.1-2.5 2.5 0 .9.5 1.6 1.3 2a4 4 0 0 1 0 7c-.8.4-1.3 1.1-1.3 2 0 1.4 1.1 2.5 2.5 2.5h2a3 3 0 0 1 3 3v1a4 4 0 0 1-4 4H30a3 3 0 0 1-3-3v-2c0-1.4-1.1-2.5-2.5-2.5-.9 0-1.6.5-2 1.3a4 4 0 0 1-7 0c-.4-.8-1.1-1.3-2-1.3-1.4 0-2.5 1.1-2.5 2.5v2a3 3 0 0 1-3 3H8a4 4 0 0 1-4-4V30a3 3 0 0 1 3-3h2c1.4 0 2.5-1.1 2.5-2.5 0-.9-.5-1.6-1.3-2a4 4 0 0 1 0-7c.8-.4 1.3-1.1 1.3-2 0-1.4-1.1-2.5-2.5-2.5H7a3 3 0 0 1-3-3V8a4 4 0 0 1 4-4Z';

export function StudentMyProfile({ user, onBack, onEdit }: { user: AuthenticatedUser; onBack: () => void; onEdit?: () => void }) {
  const profile = user.studentProfile;
  const avatar = profile?.completed && (profile.gender === 'male' || profile.gender === 'female') ? avatars[profile.gender] : avatars.default;
  const birthday = typeof profile?.dateOfBirth === 'string' && validDateOfBirth(profile.dateOfBirth)
    ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${profile.dateOfBirth}T00:00:00.000Z`))
    : 'Not added';
  const selected = Array.isArray(profile?.selectedTalents)
    ? profile.selectedTalents.filter((value): value is (typeof TALENTS)[number] => typeof value === 'string' && knownTalents.has(value)) : [];
  const custom = Array.isArray(profile?.customTalents)
    ? profile.customTalents.filter((value): value is string => typeof value === 'string' && customTalentError(value, []) === null) : [];

  return <section className="student-my-profile" aria-labelledby="student-my-profile-title">
    <div className="student-my-profile-heading">
      <button type="button" onClick={onBack} aria-label="Back to Dashboard"><ArrowLeft aria-hidden="true" /></button>
      <h1 id="student-my-profile-title">My Profile</h1>
    </div>
    <div className="student-my-profile-identity">
      <img src={avatar} width="144" height="144" alt="" />
      <div><h2>{present(user.studentName)}</h2><p>ID: {present(user.uniqueStudentId)}</p></div>
      <svg className="student-my-profile-puzzle student-my-profile-puzzle-one" viewBox="0 0 48 48" aria-hidden="true"><path d={roundedPuzzlePath} /></svg>
      <svg className="student-my-profile-puzzle student-my-profile-puzzle-two" viewBox="0 0 48 48" aria-hidden="true"><path d={roundedPuzzlePath} /></svg>
    </div>
    <div className="student-my-profile-grid">
      <section className="student-my-profile-card" aria-labelledby="student-profile-academic-title">
        <h2 id="student-profile-academic-title"><GraduationCap aria-hidden="true" />Academic Information</h2>
        <dl>
          <div><dt><IdCard aria-hidden="true" />Admission Number</dt><dd>{present(user.schoolAdmissionNumber)}</dd></div>
          <div><dt><School aria-hidden="true" />School</dt><dd>{present(user.schoolName)}</dd></div>
          <div><dt><GraduationCap aria-hidden="true" />Grade / Class</dt><dd>{typeof user.className === 'string' && user.className.trim() ? formatClassLabel(user.className) : 'Not available'}</dd></div>
          <div><dt><Layers3 aria-hidden="true" />Section</dt><dd>{present(user.section)}</dd></div>
        </dl>
      </section>
      <section className="student-my-profile-card" aria-labelledby="student-profile-personal-title">
        <h2 id="student-profile-personal-title"><UserRound aria-hidden="true" />Personal Information</h2>
        <dl>
          <div><dt><CalendarDays aria-hidden="true" />Birthday</dt><dd>{birthday}</dd></div>
          <div><dt><Sparkles aria-hidden="true" />Talents</dt><dd>{selected.length || custom.length ? <ul className="student-my-profile-talents">
            {selected.map((talent) => <li key={`known-${talent}`}><span className="student-my-profile-talent-icon" aria-hidden="true">{talentIcons[talent]}</span><span>{talentLabel(talent)}</span></li>)}
            {custom.map((talent, index) => <li key={`custom-${index}-${talent}`}><Sparkles aria-hidden="true" /><span>{talent}</span></li>)}
          </ul> : 'Not added'}</dd></div>
        </dl>
      </section>
    </div>
    <div className="student-my-profile-edit"><button type="button" disabled={!onEdit} onClick={onEdit} aria-describedby={!onEdit ? 'student-profile-edit-note' : undefined}><Pencil aria-hidden="true" />Edit Profile</button>{!onEdit && <p id="student-profile-edit-note">Profile editing coming soon.</p>}</div>
  </section>;
}
