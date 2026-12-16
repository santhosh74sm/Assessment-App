import type { QuestionAttemptLog } from './question.ts';

export type PublishMode = 'Selected Questions' | 'Random Questions';

export interface TargetConfig {
  schoolIds: string[];
  schoolNames?: string[];
  classes: string[];
  sections: string[];
}

export interface PublishTarget {
  schoolId: string;
  schoolIds?: string[];
  schoolName?: string;
  schoolNames?: string[];
  classes?: string[]; // Empty means all classes
  sections?: string[]; // Empty means all sections
  studentIds?: string[]; // Empty means all students in target
  targets?: TargetConfig[];
}

export interface PublishedTest {
  id: string;
  publishName: string;
  publishMode: PublishMode;
  target: PublishTarget;
  targets?: TargetConfig[];
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  questionIds: string[]; // for Selected, or resolved pool
  randomCount?: number;
  shuffle: boolean;
  createdAt: string;
  createdBy: string;
}

export type TestAttemptStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'INCOMPLETE' | 'LOCKED_INCOMPLETE';
export type ExitType = 'EXIT' | 'LOGOUT' | null;

export interface StudentTestAssignment {
  id: string;
  assignmentId?: string;
  publishedTestId: string;
  publishName: string;
  studentId: string;
  studentName: string;
  schoolId: string;
  schoolName: string;
  className: string;
  section: string;
  status: TestAttemptStatus;
  exitType?: 'EXIT' | 'LOGOUT' | string | null;
  canStart?: boolean;
  isUpcoming?: boolean;
  isExpired?: boolean;
  startedAt?: string;
  completedAt?: string;
  lockedAt?: string;
  totalQuestions: number;
  correctCount: number;
  wrongCount: number;
  totalPointsEarned: number;
  scoreOutOf100: number;
  totalTimeTakenSeconds: number;
  questions: QuestionAttemptLog[];
}

export interface PublishHistoryRecord {
  id: string;
  publishId: string;
  publishName: string;
  date: string;
  time: string;
  startDate?: string;
  startTime?: string;
  endDate?: string;
  endTime?: string;
  createdAt?: string;
  schoolId: string;
  schoolName: string;
  schoolIds?: string[];
  schoolNames?: string[];
  classes: string[];
  sections: string[];
  totalRecipients: number;
  targets?: TargetConfig[];
  publishMode: PublishMode;
  shuffle?: boolean;
  assignedQuestionsCount: number;
  completedCount: number;
  incompleteCount: number;
  studentsStatus: {
    studentId: string;
    studentName: string;
    assessmentName?: string;
    schoolName?: string;
    className: string;
    section: string;
    status: TestAttemptStatus;
    exitType?: 'EXIT' | 'LOGOUT' | string | null;
    completionDate?: string;
    completionTime?: string;
    scoreOutOf100?: number;
  }[];
}

/** Persisted student status row for a Publish History record. */
export interface PublishHistoryStudentStatus {
  publishHistoryId: string;
  publishId: string;
  studentId: string;
  uniqueStudentId?: string;
  studentName?: string;
  schoolAdmissionNumber?: string;
  schoolId?: string;
  schoolName?: string;
  className?: string;
  section?: string;
  status?: string;
  scoreOutOf100?: number;
  exitType?: string | null;
  completionDate?: string;
  completionTime?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AssessmentTemplate {
  id: string;
  name: string;
  publishMode: PublishMode;
  selectedQuestionIds: string[];
  shuffleQuestions: boolean;
  randomCount: number;
  targets: Array<{
    id?: string;
    selectedSchoolIds: string[];
    selectedClasses: string[];
    selectedSections: string[];
    selectedStudentIds: string[];
  }>;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
}
