import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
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
