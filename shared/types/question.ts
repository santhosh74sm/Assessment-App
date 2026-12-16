export type QuestionDifficulty = 'Easy' | 'Medium' | 'Hard';

export interface QuestionGroup {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
}

export interface MatchPair {
  left: string;
  right: string;
}

export type AnswerType = 'single' | 'multiple';

export interface QuestionImage {
  id: string;
  url: string;
  s3Key: string;
  label?: string;
  caption?: string;
  order: number;
  role?: 'question' | 'option';
  optionIndex?: number;
}

export type QuestionImageLayout = 'single_top' | 'comparison' | 'options_grid' | 'auto';

export type StudentAnswerValue =
  | string
  | number
  | boolean
  | Record<string, unknown>
  | Array<string | Record<string, unknown>>
  | null
  | undefined;

export interface Question {
  id: string;
  groupId: string;
  groupName: string;
  difficulty: QuestionDifficulty;
  questionType?: string;
  answerType?: AnswerType;
  isRanking?: boolean;
  isRankingQuestion?: boolean;
  content: string;
  timeSeconds?: number | null;
  points?: number | null;
  options?: string[];
  correctAnswer?: unknown; // string, number, or record of match pairs
  correctAnswers?: string[];
  enableWrittenExplanation?: boolean;
  defaultInput?: boolean;
  scoringGuide?: string;
  expectedResponse?: unknown;
  images?: QuestionImage[];
  imageLayout?: QuestionImageLayout;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface QuestionAttemptLog {
  id?: string;
  _id?: unknown;
  questionId: string;
  groupName: string;
  difficulty: QuestionDifficulty;
  questionType?: string;
  answerType?: AnswerType;
  isRanking?: boolean;
  isRankingQuestion?: boolean;
  content: string;
  points?: number | null;
  studentAnswer: StudentAnswerValue;
  writtenExplanation?: string;
  enableWrittenExplanation?: boolean;
  defaultInput?: boolean;
  correctAnswer?: unknown;
  correctAnswers?: string[];
  isCorrect?: boolean;
  timeAllowedSeconds?: number | null;
  timeSeconds?: number | null;
  timeTakenSeconds: number;
  earnedPoints?: number;
  assessorScore?: number | null;
  assessorNotes?: string;
  assessedBy?: string;
  assessedAt?: string;
  scoringGuide?: string;
  expectedResponse?: unknown;
  options?: string[];
  images?: QuestionImage[];
  imageLayout?: QuestionImageLayout;
  metadata?: Record<string, unknown>;
}
