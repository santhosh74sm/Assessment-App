import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { StudentDashboardList } from './StudentDashboardList.tsx';
import { groupStudentAssessments } from '../utils/studentDashboardPresentation.ts';
import type { StudentAssignmentView } from '../types.ts';

const assignment = (id: string, overrides: Partial<StudentAssignmentView> = {}): StudentAssignmentView => ({
  id, publishedTestId: id, publishName: `Assessment ${id}`, studentId: 'student', studentName: 'Student',
  schoolId: 'school', schoolName: 'School', className: '7', section: 'A',
  status: 'NOT_STARTED', totalQuestions: 2, correctCount: 0, wrongCount: 0,
  totalPointsEarned: 0, scoreOutOf100: 0, totalTimeTakenSeconds: 0, questions: [],
  startDate: '2026-12-22', startTime: '10:00 AM', endDate: '2026-12-22', endTime: '11:00 AM',
  ...overrides,
});
const callbacks = { pendingStartAssignmentId: null, onStart: () => {}, onRetry: () => {}, animateCards: false };

test('loading, error, and empty are mutually exclusive and retry stays available', () => {
  const loading = renderToStaticMarkup(<StudentDashboardList list={{ status: 'loading' }} groups={null} {...callbacks} />);
  assert.match(loading, /Loading assessments/);
  assert.doesNotMatch(loading, /all caught up!|Unable to load assessments/);
  const error = renderToStaticMarkup(<StudentDashboardList list={{ status: 'error' }} groups={null} {...callbacks} />);
  assert.match(error, /Unable to load assessments/);
  assert.match(error, /Check your connection and try again/);
  assert.match(error, /sd-assessment-error-retry/);
  assert.match(error, /Retry<\/button>/);
  assert.doesNotMatch(error, /all caught up!/);
  const empty = renderToStaticMarkup(<StudentDashboardList list={{ status: 'success', tests: [] }} groups={groupStudentAssessments([])} {...callbacks} />);
  assert.match(empty, /all caught up!/);
  assert.doesNotMatch(empty, /Unable to load assessments/);
});

test('renders grouped states, one card per assignment, and no fabricated result link', () => {
  const tests = [
    assignment('start', { canStart: true }), assignment('resume', { status: 'IN_PROGRESS', canResume: true }),
    assignment('upcoming', { isUpcoming: true }), assignment('completed', { status: 'COMPLETED' }),
    assignment('incomplete', { status: 'INCOMPLETE', exitType: 'EXIT' }),
    assignment('locked', { status: 'LOCKED_INCOMPLETE', exitType: 'LOGOUT' }),
    assignment('expired', { isExpired: true }), assignment('paused', { isPaused: true }),
    assignment('invalid', { isScheduleInvalid: true }), assignment('unavailable'),
  ];
  const html = renderToStaticMarkup(<StudentDashboardList list={{ status: 'success', tests }} groups={groupStudentAssessments(tests)} {...callbacks} />);
  assert.match(html, /Ready or in progress/);
  assert.match(html, /Upcoming/);
  assert.match(html, /Past and unavailable/);
  assert.match(html, /Start Assessment/);
  assert.match(html, /Resume Assessment/);
  assert.match(html, /You chose to exit this assessment/);
  assert.match(html, /The assessment ended when you logged out/);
  assert.match(html, /This assessment is currently unavailable/);
  assert.doesNotMatch(html, /Reason: EXIT|Reason: LOGOUT|View result|scoreOutOf100/);
  assert.equal((html.match(/<article /g) || []).length, tests.length);
});

test('pending start disables every action and labels the pending assessment', () => {
  const tests = [assignment('one', { canStart: true }), assignment('two', { status: 'IN_PROGRESS', canResume: true })];
  const html = renderToStaticMarkup(<StudentDashboardList list={{ status: 'success', tests }} groups={groupStudentAssessments(tests)} {...callbacks} pendingStartAssignmentId="one" />);
  assert.equal((html.match(/disabled=""/g) || []).length, 2);
  assert.match(html, /Opening assessment/);
});

test('previously loaded assessment actions stay disabled during a background refresh', () => {
  const tests = [assignment('one', { canStart: true }), assignment('two', { status: 'IN_PROGRESS', canResume: true })];
  const html = renderToStaticMarkup(<StudentDashboardList list={{ status: 'success', tests }} groups={groupStudentAssessments(tests)} {...callbacks} isRefreshing />);
  assert.equal((html.match(/disabled=""/g) || []).length, 2);
  assert.doesNotMatch(html, /Opening assessment|Resuming assessment/);
});
