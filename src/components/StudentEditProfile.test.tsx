import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StudentProfile } from '../types.ts';
import { TALENTS, customTalentError } from '../studentProfile.ts';
import { birthdayBounds } from '../../shared/studentBirthday.ts';
import { birthdayDays, birthdayPartsFromDate, changeBirthdayPart, emptyBirthdayParts } from '../birthdayDropdown.ts';
import { StudentEditProfile, editProfileEligibility, editProfilePayload } from './StudentEditProfile.tsx';

const profile: StudentProfile = { completed: true, revision: 7, gender: 'female', dateOfBirth: '2012-06-15', selectedTalents: ['drawing', 'coding'], customTalents: ['Robotics'] };
const original = { gender: 'female' as const, dateOfBirth: '2012-06-15', selectedTalents: ['drawing', 'coding'], customTalents: ['Robotics'], revision: 7 };
const { min, max } = birthdayBounds();
const draft = () => ({ gender: 'female' as 'male' | 'female' | null, birthday: birthdayPartsFromDate(original.dateOfBirth, max), selectedTalents: [...original.selectedTalents], customTalents: [...original.customTalents], customInput: '', birthdayTouched: false });
const render = (p = profile) => renderToStaticMarkup(<StudentEditProfile profile={p} onBack={() => {}} onCancel={() => {}} onSubmit={() => {}} />);

test('confirmed data initializes editable sections without academic information', () => {
  const html = render();
  for (const value of ['Back to My Profile', 'Edit Profile', 'Your Birthday', 'Your Talents', 'Add your own talent', 'Robotics', 'Cancel', 'Save Changes']) assert.ok(html.includes(value), value);
  for (const value of ['Male', 'Female', 'Default']) assert.match(html, new RegExp(`aria-label="${value} avatar"[^>]*>.*?<span class="student-edit-profile-avatar-label">${value}</span></button>`));
  assert.match(html, /<button class="student-edit-profile-back"[^>]*aria-label="Back to My Profile"[^>]*><svg[^>]*aria-hidden="true"/);
  assert.match(html, /<header class="student-edit-profile-intro"><div class="student-edit-profile-heading"><button[^>]*aria-label="Back to My Profile"[^>]*>.*?<\/button><h1 id="student-edit-profile-title">Edit Profile<\/h1><\/div><p>/);
  assert.doesNotMatch(html, />Back to My Profile<\/button>/);
  assert.match(html, /avatar-female\.webp/);
  assert.match(html, /welcome-mascot\.webp/);
  assert.match(html, /value="15" selected=""/);
  assert.match(html, /value="06" selected=""/);
  assert.match(html, /value="2012" selected=""/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /type="submit" disabled=""/);
  assert.doesNotMatch(html, /Academic Information|Alex Rivera|ST001|ADM-51|Puzzle School|Grade 8|name="studentName"|name="schoolName"|<script>/);
  assert.equal((html.match(/class="student-edit-profile-avatar"/g) ?? []).length, 3);
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 3); // avatar plus two talents
  assert.equal((html.match(/class="student-edit-profile-talents"/g) ?? []).length, 1);
});

test('all 24 talent choices render without academic information', () => {
  const html = render({ completed: true, revision: 1, selectedTalents: [], customTalents: [] });
  assert.equal(TALENTS.length, 24);
  assert.equal((html.match(/aria-pressed="false"/g) ?? []).length, 26); // 24 talents and two unselected avatars
  assert.doesNotMatch(html, /Academic Information|Added talents/);
});

test('uncertain save locks editing while keeping navigation available', () => {
  const html = renderToStaticMarkup(<StudentEditProfile profile={profile} onBack={() => {}} onCancel={() => {}} onSubmit={() => {}} locked />);
  assert.match(html, /<fieldset class="student-edit-profile-fieldset" disabled=""/);
  assert.match(html, /Cancel<\/button>/);
  assert.doesNotMatch(html, /class="student-edit-profile-back" type="button" disabled/);
});

test('avatar choices and normalized, order-independent dirty state', () => {
  const unchanged = draft();
  assert.equal(editProfileEligibility(original, unchanged, true, min, max).canSave, false);
  assert.equal(editProfileEligibility(original, { ...unchanged, selectedTalents: ['coding', 'drawing'], customTalents: [' Robotics '] }, true, min, max).dirty, false);
  for (const gender of ['male', null] as const) {
    const choice = { ...unchanged, gender };
    assert.equal(editProfileEligibility(original, choice, true, min, max).canSave, true);
    assert.equal(editProfilePayload(original, choice, original.dateOfBirth).gender, gender);
  }
  assert.equal(editProfileEligibility(original, { ...unchanged, gender: 'female' }, true, min, max).dirty, false);
  assert.equal(editProfileEligibility(original, { ...unchanged, selectedTalents: [] }, true, min, max).canSave, true);
  assert.equal(editProfileEligibility(original, { ...unchanged, customTalents: [] }, true, min, max).canSave, true);
});

test('birthday helpers and eligibility enforce complete UTC date and explicit removal', () => {
  const d = draft();
  assert.equal(birthdayDays('', '', min, max).length, 31);
  assert.equal(birthdayDays('2012', '02', min, max).length, 29);
  assert.equal(birthdayDays('2011', '02', min, max).length, 28);
  assert.equal(changeBirthdayPart({ day: '31', month: '01', year: '2012' }, 'month', '02', min, max).day, '');
  assert.equal(editProfileEligibility(original, { ...d, birthday: { day: '20', month: '', year: '' } }, true, min, max).canSave, false);
  const removed = { ...d, birthday: emptyBirthdayParts(), birthdayTouched: true };
  assert.equal(editProfileEligibility(original, removed, true, min, max).canSave, true);
  assert.equal(editProfilePayload(original, removed, '').dateOfBirth, null);
  assert.equal(editProfileEligibility(original, { ...d, birthday: { day: '30', month: '02', year: '2012' } }, true, min, max).canSave, false);
  assert.equal(editProfileEligibility(original, { ...d, gender: 'male' }, false, min, max).canSave, false);
});

test('custom talent rules block pending, invalid and duplicate values; payload is isolated', () => {
  const d = draft();
  assert.equal(editProfileEligibility(original, { ...d, gender: 'male', customInput: 'Chess' }, true, min, max).canSave, false);
  assert.equal(customTalentError('  ', d.customTalents), 'Type a talent to add.');
  assert.equal(customTalentError('robotics', d.customTalents), 'That talent is already listed.');
  assert.equal(customTalentError('drawing', d.customTalents), 'That talent is already listed.');
  assert.ok(customTalentError('bad\u0000name', d.customTalents));
  assert.equal(editProfileEligibility(original, { ...d, gender: 'male', customTalents: Array(11).fill('Talent') }, true, min, max).canSave, false);
  const result = editProfilePayload(original, { ...d, gender: null, customTalents: ['  Robotics ', '  Chess  '] }, '2012-06-15');
  assert.deepEqual(result, { gender: null, dateOfBirth: '2012-06-15', selectedTalents: ['drawing', 'coding'], customTalents: ['Robotics', 'Chess'], expectedRevision: 7 });
  result.selectedTalents.push('music');
  assert.deepEqual(profile.selectedTalents, ['drawing', 'coding']);
  assert.deepEqual(profile.customTalents, ['Robotics']);
});

test('form keeps network and route ownership in the portal', () => {
  const source = readFileSync(new URL('./StudentEditProfile.tsx', import.meta.url), 'utf8');
  const overview = readFileSync(new URL('./StudentMyProfile.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /authenticatedFetch|fetch\(|localStorage|sessionStorage|setTimeout|addEventListener|pushState|replaceState/);
  assert.match(overview, /disabled=\{!onEdit\} onClick=\{onEdit\}/);
  assert.match(source, /onKeyDown=\{\(event\) => \{ if \(event\.key === 'Enter'\)/);
  assert.match(source, /onBack|onCancel|onSubmit/);
  const css = readFileSync(new URL('./StudentEditProfile.css', import.meta.url), 'utf8');
  assert.match(css, /html\.dark \.student-edit-profile/);
  assert.match(css, /@media \(max-width: 360px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /:focus-visible/);
});

test('edit recovery styles override dashboard alerts and keep a single 16px heading gap', () => {
  const css = readFileSync(new URL('./StudentEditProfile.css', import.meta.url), 'utf8');
  const portal = readFileSync(new URL('./StudentPortal.tsx', import.meta.url), 'utf8');
  assert.match(css, /\.student-dashboard > main > \.student-edit-profile-recovery\[role="alert"\] button:not\(\.sd-assessment-error-retry\) \{[^}]*background: #ad1e33; color: #fff/);
  assert.match(css, /\.student-dashboard > main > \.student-edit-profile-conflict\[role="alert"\]/);
  assert.match(css, /\.student-dashboard > main > \.student-edit-profile-rate\[role="alert"\]/);
  assert.match(css, /\.student-dashboard \.sd-refresh-error \+ \.student-edit-profile \{ margin-top: 1rem; \}/);
  assert.match(css, /\.student-edit-profile-recovery\[role="alert"\] \{[^}]*margin-bottom: 1rem/);
  assert.match(portal, /showEdit && editOutcome && <div[\s\S]*?showEdit && !editOutcome && assessmentList\.status === 'error'/);
  assert.match(portal, /<RefreshCw aria-hidden="true" \/>Use Saved Profile/);
  assert.match(portal, /<Check aria-hidden="true" \/>Keep My Choices/);
  assert.match(css, /\.student-edit-profile-conflict-actions \{ display: grid; grid-template-columns: minmax\(0, 1fr\); grid-auto-rows: 1fr; gap: \.55rem; width: 100%; \}/);
  assert.match(css, /\.student-edit-profile-conflict\[role="alert"\] \.student-edit-profile-conflict-actions button:first-child \{ background: #92520b; color: #fff/);
  assert.match(css, /\.student-edit-profile-conflict\[role="alert"\] \.student-edit-profile-conflict-actions button \{ width: 100%; min-width: 0; min-height: 2.65rem/);
  assert.match(portal, /aria-hidden="true">\{editRateRemaining > 0/);
});

test('edit route shares account-bound scroll capture and restores only after the form is ready', () => {
  const portal = readFileSync(new URL('./StudentPortal.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  assert.match(portal, /const view = editRoute \? 'edit' : profileRoute \? 'profile' : 'dashboard'/);
  assert.match(portal, /readStudentRouteScroll\(window\.history\.state, 'edit', user\.id\)/);
  assert.match(portal, /pending\.view === 'profile' \? !showProfile : !showEdit/);
  assert.match(portal, /const view = showEdit \? 'edit' : showProfile \? 'profile'/);
  assert.match(portal, /captureStudentScroll\(window, view, user\.id/);
  assert.match(portal, /window\.addEventListener\('pagehide', save\)/);
  assert.match(portal, /saveCurrentEditScroll\(\);\s*onBackFromEditProfile\(\)/);
  assert.match(portal, /if \(!requestEditLeave\(leave\)\) leave\(\)/);
  assert.doesNotMatch(portal, /if \(showEdit && !wasEditVisible\.current\) window\.scrollTo\(0, 0\)/);
  assert.match(app, /discardAllStudentScrollSnapshots\(\)/);
});
