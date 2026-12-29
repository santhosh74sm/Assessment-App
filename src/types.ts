export type * from '../shared/types/index.ts';

import type { UserRole } from '../shared/types/identity.ts';
import type { QuestionAttemptLog, StudentTestAssignment } from '../shared/types/index.ts';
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
  studentProfile?: StudentProfile;
}

export interface StudentProfile {
  gender?: 'male' | 'female';
  dateOfBirth?: string;
  selectedTalents: string[];
  customTalents: string[];
  revision: number;
  completed: boolean;
  completedAt?: string;
}

export interface StudentOnboardingDraft {
  schemaVersion: 1;
  step: number;
  gender?: 'male' | 'female';
  dateOfBirth?: string;
  selectedTalents: string[];
  customTalents: string[];
  revision: number;
  updatedAt: string;
  writeId: string;
}

export type ValidatedAuthenticatedUser = AuthenticatedUser & { id: string };

export interface StudentAssessmentQuestion extends QuestionAttemptLog {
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
