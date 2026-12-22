import type { StudentAssignmentView } from '../types.ts';

export type AssessmentGroup = 'ready' | 'upcoming' | 'unavailable';
export type AssessmentDisplayStatus =
  | 'completed' | 'incomplete' | 'paused' | 'invalid' | 'expired'
  | 'upcoming' | 'resume' | 'ready' | 'unavailable';

/** Presentation only: the server remains authoritative for both actions. */
export function getAssessmentDisplayStatus(card: StudentAssignmentView): AssessmentDisplayStatus {
  if (card.status === 'COMPLETED') return 'completed';
  if (card.status === 'INCOMPLETE' || card.status === 'LOCKED_INCOMPLETE') return 'incomplete';
  if (card.isPaused) return 'paused';
  if (card.isScheduleInvalid) return 'invalid';
  if (card.isExpired) return 'expired';
  if (card.isUpcoming) return 'upcoming';
  if (card.status === 'IN_PROGRESS' && card.canResume === true) return 'resume';
  if (card.status === 'NOT_STARTED' && card.canStart === true) return 'ready';
  return 'unavailable';
}

export function groupStudentAssessments(tests: StudentAssignmentView[]): Record<AssessmentGroup, StudentAssignmentView[]> {
  const groups: Record<AssessmentGroup, StudentAssignmentView[]> = { ready: [], upcoming: [], unavailable: [] };
  const resumable: StudentAssignmentView[] = [];
  const startable: StudentAssignmentView[] = [];
  for (const card of tests) {
    const displayStatus = getAssessmentDisplayStatus(card);
    if (displayStatus === 'resume') resumable.push(card);
    else if (displayStatus === 'ready') startable.push(card);
    else if (displayStatus === 'upcoming') groups.upcoming.push(card);
    else groups.unavailable.push(card);
  }
  groups.ready = resumable.concat(startable);
  return groups;
}
