import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { StudentDashboardHome, facts, puzzleReducer, puzzles, selectDashboardDisplay } from './StudentDashboardHome.tsx';
import { groupStudentAssessments } from '../utils/studentDashboardPresentation.ts';
import type { StudentAssignmentView } from '../types.ts';

const callbacks = { pendingStartAssignmentId: null, onStart: () => {}, onRetry: () => {}, animateCards: false };
const render = (list: { status: 'loading' | 'error' } | { status: 'success'; tests: StudentAssignmentView[] }) => renderToStaticMarkup(<StudentDashboardHome name="Alex" list={list} groups={list.status === 'success' ? groupStudentAssessments(list.tests) : null} {...callbacks} />);

test('welcome persists across loading and error; only confirmed empty reveals enrichment', () => {
  const loading = render({ status: 'loading' });
  const error = render({ status: 'error' });
  const empty = render({ status: 'success', tests: [] });
  for (const html of [loading, error, empty]) assert.match(html, /Hey, Alex!/);
  assert.match(loading, /Loading assessments/);
  assert.match(error, /Unable to load assessments/);
  assert.match(error, /Check your connection and try again/);
  assert.match(error, /sd-assessment-error-retry/);
  assert.match(error, /Retry<\/button>/);
  assert.match(loading, /class="sd-enrichment" hidden=""/);
  assert.match(error, /class="sd-enrichment" hidden=""/);
  assert.doesNotMatch(empty, /class="sd-enrichment" hidden=""/);
  assert.match(empty, /all caught up!/);
  assert.match(empty, /No assessments are assigned right now/);
});

test('background refresh keeps the last successful dashboard content mounted', () => {
  const previous = { list: { status: 'success' as const, tests: [] as StudentAssignmentView[] }, groups: groupStudentAssessments([]) };
  assert.equal(selectDashboardDisplay({ list: { status: 'loading' }, groups: null }, previous), previous);
  assert.equal(selectDashboardDisplay({ list: { status: 'error' }, groups: null }, previous), previous);
  assert.equal(selectDashboardDisplay({ list: { status: 'error' }, groups: null }, null).list.status, 'error');
  const next = { list: { status: 'success' as const, tests: [] as StudentAssignmentView[] }, groups: groupStudentAssessments([]) };
  assert.equal(selectDashboardDisplay(next, previous), next);
});

test('nonempty assessment remains prioritized above hidden recreational content', () => {
  const testAssignment = { id: 'one', publishName: 'Math', status: 'NOT_STARTED', canStart: true, questions: [], totalQuestions: 1 } as unknown as StudentAssignmentView;
  const html = render({ status: 'success', tests: [testAssignment] });
  assert.ok(html.indexOf('Math') < html.indexOf('sd-enrichment'));
  assert.match(html, /Start Assessment/);
  assert.match(html, /class="sd-enrichment" hidden=""/);
});

test('both approved puzzles and facts are the only recreational content', () => {
  const source = render({ status: 'success', tests: [] });
  assert.match(source, /2, 4, 8, 16, \?/);
  assert.match(source, /Discover more/);
  assert.match(source, /Octopuses have three hearts/);
  assert.match(source, /Next puzzle/);
});

test('approved puzzle and fact content, answer options, and local illustrations are exact', () => {
  assert.equal(puzzles.length, 2);
  assert.deepEqual(puzzles.map(({ pattern, options, answer, explanation }) => ({ pattern, options, answer, explanation })), [
    { pattern: '2, 4, 8, 16, ?', options: ['20', '24', '32', '36'], answer: '32', explanation: 'Each number is double the previous number.' },
    { pattern: 'Blue, yellow, blue, yellow, blue, ?', options: ['Red', 'Yellow', 'Blue', 'Green'], answer: 'Yellow', explanation: 'Blue and yellow repeat alternately.' },
  ]);
  assert.deepEqual(facts.map(({ text }) => text), ['Octopuses have three hearts.', 'Butterflies taste with their feet.']);
  assert.match(facts[0].image, /fact-octopus\.webp/);
  assert.match(facts[1].image, /fact-butterfly\.webp/);
});

test('welcome stays above cards for ready, resume, upcoming, and terminal assignments', () => {
  const cases: Array<Partial<StudentAssignmentView>> = [
    { status: 'NOT_STARTED', canStart: true }, { status: 'IN_PROGRESS', canResume: true },
    { isUpcoming: true }, { status: 'COMPLETED' }, { isPaused: true }, { isExpired: true },
    { isScheduleInvalid: true }, { status: 'INCOMPLETE' },
  ];
  for (const [index, overrides] of cases.entries()) {
    const assignment = { id: `test-${index}`, publishedTestId: `test-${index}`, publishName: `Assessment ${index}`, studentId: 'student', studentName: 'Alex', schoolId: 'school', schoolName: 'School', className: '7', section: 'A', status: 'NOT_STARTED', totalQuestions: 1, correctCount: 0, wrongCount: 0, totalPointsEarned: 0, scoreOutOf100: 0, totalTimeTakenSeconds: 0, questions: [], ...overrides } as StudentAssignmentView;
    const html = render({ status: 'success', tests: [assignment] });
    assert.ok(html.indexOf('Hey, Alex!') < html.indexOf(`Assessment ${index}`));
    assert.match(html, /class="sd-enrichment" hidden=""/);
  }
});

test('puzzle choices, retry, next, and cycling reset feedback', () => {
  const initial = { index: 0, selection: null };
  const wrong = puzzleReducer(initial, { type: 'select', answer: '20' });
  assert.deepEqual(wrong, { index: 0, selection: '20' });
  const retried = puzzleReducer(wrong, { type: 'retry' });
  assert.deepEqual(retried, initial);
  const correct = puzzleReducer(retried, { type: 'select', answer: '32' });
  assert.deepEqual(puzzleReducer(correct, { type: 'select', answer: '24' }), correct);
  const shape = puzzleReducer(correct, { type: 'next' });
  assert.deepEqual(shape, { index: 1, selection: null });
  assert.deepEqual(puzzleReducer(shape, { type: 'select', answer: 'Yellow' }), { index: 1, selection: 'Yellow' });
  assert.deepEqual(puzzleReducer(shape, { type: 'next' }), initial);
});
