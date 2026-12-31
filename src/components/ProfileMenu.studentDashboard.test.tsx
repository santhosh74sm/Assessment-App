import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { ThemeProvider } from '../context/ThemeContext.tsx';
import { ProfileMenu } from './ProfileMenu.tsx';
import type { AuthenticatedUser } from '../types.ts';

const base: AuthenticatedUser = { id: 'student-a', username: 'login-handle', role: 'student', studentName: 'Alex Rivera', uniqueStudentId: 'ST001' };
const render = (user: AuthenticatedUser, dashboardHeader = true) => renderToStaticMarkup(<ThemeProvider><ProfileMenu user={user} onLogout={() => {}} studentDashboard dashboardHeader={dashboardHeader} /></ThemeProvider>);

test('student header uses actual name, ID and selected onboarding avatar', () => {
  for (const gender of ['male', 'female'] as const) {
    const html = render({ ...base, studentProfile: { gender, completed: true, revision: 1, selectedTalents: [], customTalents: [] } });
    assert.match(html, /Alex Rivera/);
    assert.match(html, /ST001/);
    assert.match(html, new RegExp(`avatar-${gender}\\.webp`));
    assert.doesNotMatch(html, />login-handle<|>student<|>Student</);
  }
});

test('unsupported or unfinished profile uses default avatar and never substitutes username for ID', () => {
  const html = render({ ...base, uniqueStudentId: undefined, studentProfile: { completed: false, gender: 'male', revision: 0, selectedTalents: [], customTalents: [] } });
  assert.match(html, /avatar-default\.webp/);
  assert.match(html, /ID unavailable/);
  assert.doesNotMatch(html, />login-handle</);
});

test('assessment and admin presentation retain the original initials and role layout', () => {
  const assessment = render(base, false);
  assert.doesNotMatch(assessment, /avatar-(male|female|default)\.webp/);
  assert.match(assessment, />student</);
  const admin = renderToStaticMarkup(<ThemeProvider><ProfileMenu user={{ id: 'admin', username: 'admin', role: 'super_admin' }} onLogout={() => {}} /></ThemeProvider>);
  assert.doesNotMatch(admin, /avatar-(male|female|default)\.webp/);
  assert.match(admin, /super admin/);
});

test('student settings presentation is role-scoped and contains only approved identity and controls', () => {
  const source = readFileSync(new URL('./ProfileMenu.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('{studentMenu ? <div className="student-profile-settings">');
  const end = source.indexOf(' : <>', start);
  assert.ok(start > 0 && end > start);
  const student = source.slice(start, end);
  assert.match(source, /studentDashboard && user\.role === 'student'/);
  assert.match(student, /src=\{studentAvatar\}/);
  assert.match(student, /\{displayName\}/);
  assert.match(student, /user\.uniqueStudentId \|\| 'ID unavailable'/);
  assert.match(student, /onClick=\{\(\) => \{ setIsOpen\(false\); onNavigateProfile\?\.\(\); \}\}/);
  assert.match(student, /disabled=\{!onNavigateProfile\}/);
  assert.match(student, /\[\['light', Sun, 'Light'\], \['dark', Moon, 'Dark'\], \['system', Monitor, 'System'\]\]/);
  assert.match(student, /aria-pressed=\{theme === mode\}/);
  assert.match(student, /theme === mode && <Check/);
  assert.match(student, /onClick=\{handleLogoutClick\}/);
  assert.doesNotMatch(student, /schoolAdmissionNumber|schoolName|user\.className|user\.section|effectiveTheme|Sign out/);
  assert.match(source, /role=\{studentMenu \? 'dialog' : 'menu'\}/);
});

test('student logout presentation keeps confirmation protections and active-test warning', () => {
  const source = readFileSync(new URL('./ProfileMenu.tsx', import.meta.url), 'utf8');
  assert.match(source, /studentMenu \? 'student-dashboard-logout-modal' : ''/);
  assert.match(source, /isAssessmentActive \? 'Leave Test Early\?' : studentMenu \? 'Ready to log out\?'/);
  assert.match(source, /if \(studentDashboard\) focusable\(\)\[0\]\?\.focus\(\)/);
  assert.match(source, /onClick=\{\(\) => setShowConfirmModal\(false\)\}/);
  assert.match(source, /onClick=\{handleConfirmLogout\}/);
  assert.match(source, /if \(logoutTriggeredRef\.current\) return/);
});
