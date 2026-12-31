import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import type { AuthenticatedUser } from '../types.ts';
import { StudentMyProfile } from './StudentMyProfile.tsx';

const source = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const base: AuthenticatedUser = {
  role: 'student', username: 'login-only', studentName: 'Alex Rivera', uniqueStudentId: 'ST001',
  schoolAdmissionNumber: 'ADM-51', schoolName: 'Puzzle School', className: 'Grade 8', section: 'A',
  studentProfile: { completed: true, revision: 3, gender: 'female', dateOfBirth: '2012-06-15', selectedTalents: ['drawing', 'coding'], customTalents: ['Robotics'] },
};
const render = (user: AuthenticatedUser) => renderToStaticMarkup(<StudentMyProfile user={user} onBack={() => {}} />);

test('integrated profile enables Edit while standalone fallback remains disabled', () => {
  const enabled = renderToStaticMarkup(<StudentMyProfile user={base} onBack={() => {}} onEdit={() => {}} />);
  assert.match(enabled, /Edit Profile<\/button>/);
  assert.doesNotMatch(enabled, /Profile editing coming soon|disabled=""/);
  assert.match(render(base), /Profile editing coming soon/);
});

test('overview renders authenticated academic and personal values as read-only text', () => {
  const html = render(base);
  for (const value of ['Alex Rivera', 'ST001', 'ADM-51', 'Puzzle School', 'Grade 8', 'Section', '15 Jun 2012', 'Drawing', 'Coding', 'Robotics']) assert.ok(html.includes(value), value);
  assert.match(html, /avatar-female\.webp/);
  assert.match(html, /Back to Dashboard/);
  assert.match(html, /Edit Profile/);
  assert.match(html, /disabled=""/);
  assert.match(html, /Profile editing coming soon/);
  assert.match(html, /class="student-my-profile-talent-icon" aria-hidden="true">🎨<\/span>/);
  assert.match(html, /class="student-my-profile-talent-icon" aria-hidden="true">💻<\/span>/);
  assert.doesNotMatch(html, /login-only|revision|<input|<select|remove talent|remove avatar/);
});

test('overview handles missing and unsupported profile fields without fabricated values', () => {
  const html = render({ ...base, studentName: undefined, uniqueStudentId: undefined, schoolName: '', className: undefined, studentProfile: { completed: true, revision: 0, gender: 'male', dateOfBirth: '2023-02-29', selectedTalents: ['unapproved'], customTalents: [''] } });
  assert.match(html, /avatar-male\.webp/);
  assert.match(html, /ID: Not available/);
  assert.match(html, /Not added/);
  assert.doesNotMatch(html, /unapproved|2023-02-29|login-only/);
  const fallback = render({ ...base, studentProfile: { completed: false, revision: 0, gender: 'male', selectedTalents: [], customTalents: [] } });
  assert.match(fallback, /avatar-default\.webp/);
});

test('custom talent text is escaped and overview has no remove controls', () => {
  const html = render({ ...base, studentProfile: { completed: true, revision: 1, selectedTalents: [], customTalents: ['<script>alert(1)</script>'] } });
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>|aria-label="Remove/);
});

test('profile route preserves authentication and assessment priority in the existing portal', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const portal = source('./StudentPortal.tsx');
  assert.match(app, /normalized === '\/student\/profile'/);
  assert.match(app, /window\.history\.pushState\(\{ fromStudentDashboard: true, studentNavigationIndex: \+\+historyIndex\.current \}, '', '\/student\/profile'\)/);
  assert.match(app, /window\.history\.back\(\)/);
  assert.ok(app.indexOf('if (logoutPending)') < app.indexOf('if (!isValidFrontendRoute(currentPath))'));
  assert.ok(app.indexOf('if (isSessionChecking && !currentUser)') < app.indexOf('if (currentUser) {'));
  assert.match(app, /currentUser\.role !== 'student'/);
  assert.match(app, /currentUser\.role === 'student' && !currentUser\.mustChangePassword/);
  const sessionInitialization = app.match(/  \/\/ SEC-05: Restore session on initial load[\s\S]*?\n  \}, \[\]\);/);
  assert.ok(sessionInitialization);
  assert.doesNotMatch(sessionInitialization[0], /handleNavigateHome/);
  assert.match(portal, /const confirmedTests = assessmentList\.status === 'success' \? assessmentList\.tests : lastConfirmedAssessmentList\.current/);
  assert.match(portal, /showProfile = profileRoute && isDashboard && !!canonicalProfile\?\.completed && !!confirmedTests/);
  assert.match(portal, /!confirmedTests\.some\(\(test\) => test\.status === 'IN_PROGRESS'\)/);
  assert.match(portal, /showProfile && assessmentList\.status === 'error'/);
  assert.match(portal, /onNavigateProfile\(\);\s*window\.scrollTo\(0, 0\)/);
  assert.match(portal, /if \(\(showOnboarding \|\| keepOnboardingDuringRefresh\)[\s\S]*?return <StudentOnboarding[\s\S]*?return \([\s\S]*?<div className=/);
  assert.match(portal, /dashboardReturnScroll\.current = window\.scrollY/);
  assert.match(portal, /clampStudentScroll\(saved \?\? 0/);
  assert.match(portal, /!profileRoute && !editRoute && !showOnboarding/);
  assert.match(portal, /captureStudentScroll\(window, view, user\.id/);
  assert.match(portal, /window\.addEventListener\('pagehide', save\)/);
  assert.match(portal, /window\.addEventListener\('wheel', cancel/);
  assert.match(portal, /window\.addEventListener\('touchstart', cancel/);
});

test('profile refresh error has a 16px gap before the heading only when present', () => {
  const portal = source('./StudentPortal.tsx');
  const css = source('./StudentMyProfile.css');
  assert.match(portal, /className="sd-refresh-error sd-assessment-error"[\s\S]*?\{showProfile && <StudentMyProfile/);
  assert.match(css, /\.student-dashboard \.sd-refresh-error \+ \.student-my-profile \{ margin-top: 1rem; \}/);
  assert.doesNotMatch(css, /\.student-dashboard \.student-my-profile \{[^}]*margin-top:/);
});

test('confirmed profile stays visible through background loading and error but yields to new assessment priority', () => {
  const portal = source('./StudentPortal.tsx');
  const selection = portal.match(/if \(assessmentList\.status === 'success'\) lastConfirmedAssessmentList\.current = assessmentList\.tests;\s*const confirmedTests[\s\S]*?const showProfile[\s\S]*?IN_PROGRESS'\);/);
  assert.ok(selection);
  const evaluate = new Function('assessmentList', 'lastConfirmedAssessmentList', 'profileRoute', 'isDashboard', 'canonicalProfile',
    transformSync(`${selection[0]} return showProfile;`, { loader: 'ts' }).code) as (...args: unknown[]) => boolean;
  const previous = { current: null as unknown[] | null };
  const visible = (list: unknown, completed = true, dashboard = true) => evaluate(list, previous, true, dashboard, { completed });
  assert.equal(visible({ status: 'loading' }), false);
  assert.equal(visible({ status: 'success', tests: [] }), true);
  assert.equal(visible({ status: 'loading' }), true);
  assert.equal(visible({ status: 'error' }), true);
  assert.equal(visible({ status: 'success', tests: [{ status: 'IN_PROGRESS' }] }), false);
  assert.equal(visible({ status: 'success', tests: [] }, false), false);
  assert.equal(visible({ status: 'success', tests: [] }, true, false), false);
  assert.match(portal, /showProfile && assessmentList\.status === 'error'/);
  assert.match(portal, /className="sd-assessment-error-retry" onClick=\{loadStudentTests\}/);
});

test('intentional scrolling cancels a pending profile restoration once', () => {
  const portal = source('./StudentPortal.tsx');
  const declaration = portal.match(/const cancel = \(\) => \{\s*const pending = pendingScrollRestore\.current;[\s\S]*?discardStudentScrollSnapshot\(pending\.view\);\s*\};/);
  assert.ok(declaration);
  const pending = { current: { view: 'profile', y: 388 } as { view: string; y: number } | null };
  const cover: boolean[] = [];
  const discarded: string[] = [];
  const cancel = new Function('pendingScrollRestore', 'setShowScrollRestoreCover', 'discardStudentScrollSnapshot',
    transformSync(`${declaration[0]} return cancel;`, { loader: 'ts' }).code)(pending, (visible: boolean) => cover.push(visible), (view: string) => discarded.push(view)) as () => void;
  cancel();
  cancel();
  assert.equal(pending.current, null);
  assert.deepEqual(cover, [false]);
  assert.deepEqual(discarded, ['profile']);
});
