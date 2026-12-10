export type * from '../shared/types/index.ts';

import type { AnswerType, QuestionDifficulty, StudentAnswerValue } from '../shared/types/question.ts';

export interface ScorableQuestionLike {
  questionId?: string;
  id?: string;
  _id?: unknown;
  groupId?: string;
  groupName?: string;
  difficulty?: QuestionDifficulty;
  questionType?: string;
  answerType?: AnswerType | 'single' | 'multiple' | string;
  isRanking?: boolean;
  isRankingQuestion?: boolean;
  content?: string;
  options?: string[];
  correctAnswer?: unknown;
  correctAnswers?: string[];
  enableWrittenExplanation?: boolean;
  defaultInput?: boolean;
  scoringGuide?: string;
  expectedResponse?: unknown;
  points?: number | null;
  timeAllowedSeconds?: number | null;
  timeSeconds?: number | null;
  writtenExplanation?: string;
  studentAnswer?: StudentAnswerValue;
  metadata?: {
    expectedOrder?: unknown;
    expectedResponse?: unknown;
    pairs?: unknown;
    [key: string]: unknown;
  };
}
