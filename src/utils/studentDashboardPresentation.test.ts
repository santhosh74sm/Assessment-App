import test from 'node:test';
import assert from 'node:assert/strict';
import { getAssessmentDisplayStatus, groupStudentAssessments } from './studentDashboardPresentation.ts';
import type { StudentAssignmentView } from '../types.ts';

const card = (id: string, overrides: Partial<StudentAssignmentView> = {}): StudentAssignmentView => ({
  id, publishedTestId: id, publishName: id, studentId: 'student', studentName: 'Student',
  schoolId: 'school', schoolName: 'School', className: '7', section: 'A',
  status: 'NOT_STARTED', totalQuestions: 1, correctCount: 0, wrongCount: 0,
  totalPointsEarned: 0, scoreOutOf100: 0, totalTimeTakenSeconds: 0, questions: [],
  ...overrides,
});

test('groups every assignment exactly once; resume precedes start and source order is stable within each priority', () => {
  const input = [
    card('start-1', { canStart: true }), card('done', { status: 'COMPLETED' }),
    card('resume-1', { status: 'IN_PROGRESS', canResume: true }),
    card('upcoming', { isUpcoming: true }), card('start-2', { canStart: true }),
    card('resume-2', { status: 'IN_PROGRESS', canResume: true }),
    card('paused', { isPaused: true, canStart: false }),
  ];
  const groups = groupStudentAssessments(input);
  assert.deepEqual(groups.ready.map((item) => item.id), ['resume-1', 'resume-2', 'start-1', 'start-2']);
  assert.deepEqual(groups.upcoming.map((item) => item.id), ['upcoming']);
  assert.deepEqual(groups.unavailable.map((item) => item.id), ['done', 'paused']);
  assert.deepEqual([...groups.ready, ...groups.upcoming, ...groups.unavailable].map((item) => item.id).sort(), input.map((item) => item.id).sort());
  assert.equal(input[0].id, 'start-1');
});

test('all existing status and eligibility combinations have accurate presentation labels', () => {
  const cases = [
    [card('ready', { canStart: true }), 'ready'],
    [card('resume', { status: 'IN_PROGRESS', canResume: true }), 'resume'],
    [card('upcoming', { isUpcoming: true }), 'upcoming'],
    [card('completed', { status: 'COMPLETED' }), 'completed'],
    [card('incomplete', { status: 'INCOMPLETE' }), 'incomplete'],
    [card('locked', { status: 'LOCKED_INCOMPLETE' }), 'incomplete'],
    [card('expired', { isExpired: true }), 'expired'],
    [card('paused', { isPaused: true, canStart: true }), 'paused'],
    [card('invalid', { isScheduleInvalid: true, canStart: true }), 'invalid'],
    [card('unavailable'), 'unavailable'],
    [card('nonresumable', { status: 'IN_PROGRESS', canResume: false }), 'unavailable'],
  ] as const;
  for (const [assignment, expected] of cases) assert.equal(getAssessmentDisplayStatus(assignment), expected, assignment.id);
});

test('terminal and unavailable flags take precedence over contradictory action flags', () => {
  assert.equal(getAssessmentDisplayStatus(card('done', { status: 'COMPLETED', canStart: true })), 'completed');
  assert.equal(getAssessmentDisplayStatus(card('paused', { status: 'IN_PROGRESS', canResume: true, isPaused: true })), 'paused');
  assert.equal(getAssessmentDisplayStatus(card('invalid', { canStart: true, isScheduleInvalid: true })), 'invalid');
  assert.equal(getAssessmentDisplayStatus(card('expired', { canStart: true, isExpired: true })), 'expired');
});
