export type * from '../shared/types/index.ts';

import type { UserRole } from '../shared/types/identity.ts';
import type { MatchPair, QuestionAttemptLog, StudentTestAssignment } from '../shared/types/index.ts';
export type { ApiErrorResponse } from '../shared/types/api.ts';

/** User fields returned by the authenticated profile and login endpoints. */
export interface AuthenticatedUser {
  id?: string;
  username: string;
  role: UserRole;
  mustChangePassword?: boolean;
  name?: string;
  schoolId?: string;
  schoolName?: string;
  studentId?: string;
  uniqueStudentId?: string;
  studentName?: string;
  className?: string;
  section?: string;
  schoolAdmissionNumber?: string;
  csrfToken?: string;
  token?: string;
}

export type ValidatedAuthenticatedUser = AuthenticatedUser & { id: string };

export interface StudentAssessmentQuestion extends QuestionAttemptLog {
  pairs?: MatchPair[];
  timeAllowedSeconds?: number | null;
}

export interface StudentAssignmentView extends Omit<StudentTestAssignment, 'questions'> {
  _id?: string;
  questions: StudentAssessmentQuestion[];
  activeQuestionIndex?: number;
  totalQuestions: number;
  activeQuestionId?: string;
  activeQuestionDeadlineAt?: string;
  activeQuestionStartedAt?: string;
  timerVersion?: number;
  serverNow?: string;
  assessmentEndAtUtc?: string | null;
  autoSubmittedAt?: string;
  scheduledDeadlineAt?: string;
  remainingSeconds?: number;
  isScheduleInvalid?: boolean;
  isPaused?: boolean;
  canResume?: boolean;
  startDate?: string;
  startTime?: string;
  endDate?: string;
  endTime?: string;
}
