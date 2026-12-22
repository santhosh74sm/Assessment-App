import express from 'express';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import type { ClientSession } from 'mongoose';
import jwt from 'jsonwebtoken';
import {
  UserModel,
  QuestionModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
  PublishHistoryModel,
} from '../../database/models.ts';
import {
  findStudentStatus,
  updateStudentStatus,
  type PublishHistoryStudentIdentity,
  type PublishHistoryStudentStatusUpdate,
} from '../services/publishHistoryStudents.ts';
import {
  AUTH_COOKIE_NAMES,
  authenticate,
  clearAuthCookies,
  getJwtSecret,
} from '../middleware/auth.ts';
import { AuthSessionStoreUnavailableError, revokeAuthSession } from '../services/authSessions.ts';
import { internalHttpError } from '../errors/httpError.ts';
import { aggregateAssessmentScore, hasAutomaticallyScorableAnswer } from '../services/questionScoring.ts';
import { evaluateQuestionCorrectness } from './questions.ts';
import { serializeStudentQuestion } from '../services/studentQuestionSerializer.ts';
import { to12Hour } from '../../shared/date-time/format.ts';
import { evaluateAssessmentSchedule, type AssessmentScheduleLike } from '../../shared/date-time/schedule.ts';
import type { Question, QuestionAttemptLog, StudentAnswerValue } from '../types.ts';

export type ExpiringAssessmentLike = AssessmentScheduleLike;

export const formatCompletionHistory = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return {
    completionDate: `${get('year')}-${get('month')}-${get('day')}`,
    completionTime: new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', second: '2-digit',
    }).format(date),
  };
};

interface StudentAssessmentRouteHelpers {
  parseJson1MiB: express.RequestHandler;
  parseJson5MiB: express.RequestHandler;
  answerRateLimiter: express.RequestHandler;
  requireStudentRole: (message: string) => express.RequestHandler;
  getServerAuthoritativeNow: () => Date;
  escapeRegExp: (value: string) => string;
}

export interface AssignmentHistoryFinalizationDependencies {
  startSession: () => Promise<ClientSession>;
  assignmentModel: any;
  historyModel: any;
  findStudentStatus: (identity: PublishHistoryStudentIdentity, session?: ClientSession) => Promise<any>;
  updateStudentStatus: (identity: PublishHistoryStudentIdentity, updates: PublishHistoryStudentStatusUpdate, session?: ClientSession) => Promise<unknown>;
  findPublication?: (publishId: string, session: ClientSession) => Promise<any>;
  markPublicationForDeadline?: (publishId: string, session: ClientSession) => Promise<{ matchedCount?: number }>;
}

export class AssessmentStatusConflictError extends Error {
  constructor() {
    super('Student status does not match the in-progress assignment.');
    this.name = 'AssessmentStatusConflictError';
  }
}

const defaultFinalizationDependencies: AssignmentHistoryFinalizationDependencies = {
  startSession: () => mongoose.startSession(),
  assignmentModel: StudentTestAssignmentModel,
  historyModel: PublishHistoryModel,
  findStudentStatus,
  updateStudentStatus,
  findPublication: (publishId, session) => PublishedTestModel.findById(publishId).session(session),
  markPublicationForDeadline: (publishId, session) => PublishedTestModel.updateOne(
    { _id: publishId }, { $set: { deadlineProcessedAt: null } }, { session }),
};

async function withAssignmentHistoryTransaction<T>(
  execute: (session: ClientSession) => Promise<T>,
  startSession: () => Promise<ClientSession>,
): Promise<T> {
  const session = await startSession();
  try {
    const result = await session.withTransaction(
      () => execute(session),
      { readConcern: { level: 'local' }, writeConcern: { w: 'majority' } },
    );
    return result as T;
  } finally {
    await session.endSession();
  }
}

function assertHistoryMatched(result: { matchedCount?: number } | null | undefined): void {
  if (result?.matchedCount !== 1) {
    throw new Error('Publish History record or student status entry is missing; finalization was aborted.');
  }
}

export async function finalizeCompletedAssignmentWithHistory(
  assignmentFilter: Record<string, any>,
  assignmentUpdate: Record<string, any>,
  studentIdentity: PublishHistoryStudentIdentity,
  studentStatusUpdate: PublishHistoryStudentStatusUpdate,
  historyFilter: Record<string, any>,
  historyUpdate: Record<string, any>,
  dependencies: AssignmentHistoryFinalizationDependencies = defaultFinalizationDependencies,
): Promise<any | null> {
  return withAssignmentHistoryTransaction(async (session) => {
    const completedAssignment = await dependencies.assignmentModel.findOneAndUpdate(
      assignmentFilter,
      assignmentUpdate,
      { new: true, session },
    );
    if (!completedAssignment) return null;

    await dependencies.updateStudentStatus(studentIdentity, studentStatusUpdate, session);
    const historyResult = await dependencies.historyModel.updateOne(
      historyFilter,
      historyUpdate,
      { session },
    );
    assertHistoryMatched(historyResult);
    return completedAssignment;
  }, dependencies.startSession);
}

export async function startAssignmentWithStudentStatus(
  assignmentFilter: Record<string, any>,
  assignmentUpdate: Record<string, any>,
  studentIdentity: PublishHistoryStudentIdentity,
  dependencies: AssignmentHistoryFinalizationDependencies = defaultFinalizationDependencies,
): Promise<any | null> {
  return withAssignmentHistoryTransaction(async (session) => {
    const startedAssignment = await dependencies.assignmentModel.findOneAndUpdate(
      assignmentFilter,
      assignmentUpdate,
      { new: true, session },
    );
    if (!startedAssignment) return null;
    await dependencies.updateStudentStatus(studentIdentity, { status: 'IN_PROGRESS', exitType: null }, session);
    if (dependencies.markPublicationForDeadline) {
      assertHistoryMatched(await dependencies.markPublicationForDeadline(startedAssignment.publishedTestId, session));
    }
    return startedAssignment;
  }, dependencies.startSession);
}

export async function validateResumedStudentStatus(
  identity: PublishHistoryStudentIdentity,
  dependencies: AssignmentHistoryFinalizationDependencies = defaultFinalizationDependencies,
): Promise<any> {
  const status = await dependencies.findStudentStatus(identity);
  if (status.status !== 'IN_PROGRESS') {
    throw new AssessmentStatusConflictError();
  }
  return status;
}

export async function markAssignmentIncomplete(
  assignmentId: string,
  studentId: string,
  exitType: 'EXIT' | 'LOGOUT',
  reason?: string,
  dependencies: AssignmentHistoryFinalizationDependencies = defaultFinalizationDependencies,
) {
  return withAssignmentHistoryTransaction(async (session) => {
    const assignment = await dependencies.assignmentModel.findOne({ _id: assignmentId, studentId }).session(session);
    if (!assignment || assignment.studentId !== studentId) {
      return { error: 'Assessment not found', code: 404, errorCode: 'ASSESSMENT_NOT_FOUND' };
    }

    if (assignment.status !== 'IN_PROGRESS') {
      return { error: 'Assessment is not in progress and cannot be exited or locked.', code: 409 };
    }
    const publication = await dependencies.findPublication?.(assignment.publishedTestId, session);
    const schedule = publication ? evaluateAssessmentSchedule(publication, new Date()) : null;
    if (schedule?.expiredForActions) {
      return { error: 'Assessment deadline reached. Automatic submission is pending.', code: 409 };
    }

    let earnedTotal = 0;
    let possibleTotal = 0;
    let correctCount = 0;
    let wrongCount = 0;
    let totalTime = 0;

    for (const q of assignment.questions) {
      const hasCorrectAnswer = hasAutomaticallyScorableAnswer(q);
      const hasPoints = q.points != null && !isNaN(Number(q.points)) && Number(q.points) > 0;
      if (hasCorrectAnswer && hasPoints) possibleTotal += Number(q.points);
      totalTime += q.timeTakenSeconds || 0;
      if (hasCorrectAnswer) {
        if (q.isCorrect) {
          earnedTotal += q.earnedPoints || (hasPoints ? Number(q.points) : 0);
          correctCount++;
        } else {
          wrongCount++;
        }
      }
    }

    const completedAt = new Date();
    const completionHistory = formatCompletionHistory(completedAt);
    const scoreOutOf100 = possibleTotal > 0 ? Math.round((earnedTotal / possibleTotal) * 100) : 0;
    const incompleteAssignment = await dependencies.assignmentModel.findOneAndUpdate(
      { _id: assignmentId, studentId, status: 'IN_PROGRESS',
        ...(schedule?.endAt ? { $expr: { $lt: ['$$NOW', schedule.endAt] } } : {}) },
      {
        $set: {
          status: 'INCOMPLETE',
          exitType,
          lockedAt: completedAt,
          totalPointsEarned: earnedTotal,
          correctCount,
          wrongCount,
          totalTimeTakenSeconds: totalTime,
          scoreOutOf100,
        },
      },
      { new: true, session },
    );
    if (!incompleteAssignment) {
      return { error: 'Assessment is no longer in progress and cannot be exited or locked.', code: 409 };
    }

    await dependencies.updateStudentStatus(
      { publishId: incompleteAssignment.publishedTestId, studentId },
      {
        status: 'INCOMPLETE',
        exitType,
        scoreOutOf100,
        ...completionHistory,
      },
      session,
    );

    const historyResult = await dependencies.historyModel.updateOne(
      { publishId: incompleteAssignment.publishedTestId },
      { $inc: { incompleteCount: 1 } },
      { session },
    );
    assertHistoryMatched(historyResult);

    return {
      status: 'INCOMPLETE',
      exitType,
      message: reason || `Assessment marked INCOMPLETE (${exitType}).`,
      scoreOutOf100,
    };
  }, dependencies.startSession);
}

const MAX_STUDENT_ANSWER_TEXT = 20_000;

function isPlainAnswerObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Validates the value against the stored question, without consulting client question metadata. */
export function validateStudentAnswerValue(
  question: QuestionAttemptLog,
  answer: unknown,
  mode: 'answer' | 'submit',
): string | null {
  const options = Array.isArray(question.options) ? question.options.filter((option): option is string => typeof option === 'string') : [];
  const isRanking = Boolean(question.isRanking || question.isRankingQuestion || String(question.questionType || '').toLowerCase() === 'ranking');
  const isMultiple = question.answerType === 'multiple';
  const rawPairs = (question as QuestionAttemptLog & { pairs?: unknown }).pairs ?? question.metadata?.pairs;
  const pairs = Array.isArray(rawPairs) ? rawPairs.filter((pair): pair is { left: string; right: string } =>
    isPlainAnswerObject(pair) && typeof pair.left === 'string' && typeof pair.right === 'string') : [];
  const matchingKey = isPlainAnswerObject(question.correctAnswer) ? question.correctAnswer : null;
  const isMatching = !isRanking && !isMultiple && (pairs.length > 0 || matchingKey !== null);
  if (answer === null) return null;
  if (Array.isArray(answer) && answer.length === 0) {
    return mode === 'submit' || isMultiple || isRanking ? null : 'Answer has an unsupported format for this question.';
  }
  if (answer === undefined) return mode === 'submit' ? null : 'Answer is required; use null to leave the question unanswered.';

  if (Array.isArray(answer)) {
    if (!isRanking && !isMultiple) return 'Answer has an unsupported format for this question.';
    if (answer.length > Math.max(options.length, 1)) return 'Answer contains too many selections.';
    if (isRanking) {
      if (options.length > 0 && answer.length !== options.length) return 'Answer must rank every available option.';
      const rankedValues: string[] = [];
      for (const [rankIndex, item] of answer.entries()) {
        if (typeof item === 'string') {
          if (item.length > MAX_STUDENT_ANSWER_TEXT || (options.length > 0 && !options.includes(item))) return 'Answer contains an invalid ranking item.';
          rankedValues.push(item);
        } else if (isPlainAnswerObject(item)) {
          if (Object.keys(item).some((key) => !['id', 'text', 'rank'].includes(key)) ||
              typeof item.id !== 'string' || typeof item.text !== 'string' || !Number.isInteger(item.rank)) return 'Answer contains an invalid ranking item.';
          const optionIndex = options.indexOf(item.text);
          if (item.text.length > MAX_STUDENT_ANSWER_TEXT ||
              (options.length > 0 && (optionIndex < 0 || item.id !== `stmt-${optionIndex}`)) ||
              item.rank !== rankIndex + 1) return 'Answer contains a ranking item that does not match its question options.';
          rankedValues.push(item.text);
        } else return 'Answer contains an invalid ranking item.';
      }
      if (new Set(rankedValues).size !== rankedValues.length) return 'Answer contains duplicate ranking items.';
      return null;
    }
    if (answer.some((value) => typeof value !== 'string' || value.length > MAX_STUDENT_ANSWER_TEXT || (options.length > 0 && !options.includes(value)))) return 'Answer contains an invalid multiple-choice selection.';
    return null;
  }

  if (isPlainAnswerObject(answer)) {
    const entries = Object.entries(answer);
    if (entries.length > 100 || entries.some(([key, value]) => key.length > MAX_STUDENT_ANSWER_TEXT || typeof value !== 'string' || value.length > MAX_STUDENT_ANSWER_TEXT)) return 'Answer has an invalid structured answer.';
    if (mode === 'submit') return !isRanking && !isMultiple ? null : 'Answer has an unsupported format for this question.';
    if (!isMatching) return 'Answer has an unsupported format for this question.';
    const allowedLeft = new Set(pairs.length ? pairs.map((pair) => pair.left) : Object.keys(matchingKey || {}));
    const allowedRight = new Set(pairs.length ? pairs.map((pair) => pair.right) : Object.values(matchingKey || {}).filter((value): value is string => typeof value === 'string'));
    if (entries.some(([left, right]) => left.length > MAX_STUDENT_ANSWER_TEXT ||
        typeof right !== 'string' || right.length > MAX_STUDENT_ANSWER_TEXT ||
        !allowedLeft.has(left) || !allowedRight.has(right))) return 'Answer contains an invalid matching pair.';
    return null;
  }

  if (typeof answer === 'string') {
    if (answer.length > MAX_STUDENT_ANSWER_TEXT) return 'Answer exceeds the maximum length.';
    if (mode === 'answer' && (isRanking || isMultiple || isMatching)) return 'Answer has an unsupported format for this question.';
    if (isRanking && options.length > 0) {
      const rankedOptions = answer.split(',').map((value) => value.trim()).filter(Boolean);
      return rankedOptions.length > options.length || rankedOptions.some((value) => !options.includes(value)) ? 'Answer contains an invalid ranking.' : null;
    }
    if (options.length > 0) {
      const selectedOptions = isMultiple ? answer.split(',').map((value) => value.trim()).filter(Boolean) : [answer];
      return selectedOptions.some((value) => !options.includes(value)) || (isMultiple && selectedOptions.length > options.length) ? 'Answer contains an option not available for its question.' : null;
    }
    return null;
  }
  if (mode === 'submit' && typeof answer === 'number') {
    if (!Number.isFinite(answer)) return 'Answer must contain a finite number.';
    return !isRanking && !isMultiple && options.length > 0 && !options.includes(String(answer)) ? 'Answer contains an option not available for its question.' : null;
  }
  if (mode === 'submit' && typeof answer === 'boolean') {
    return options.length > 0 && !options.includes(String(answer)) ? 'Answer contains an option not available for its question.' : null;
  }
  return 'Answer has an unsupported answer type.';
}

export function createStudentAssessmentsRouter({
  parseJson1MiB,
  parseJson5MiB,
  answerRateLimiter,
  requireStudentRole,
  getServerAuthoritativeNow,
  escapeRegExp,
}: StudentAssessmentRouteHelpers) {
  const router = express.Router();

// ==========================================
// 6. STUDENT ASSESSMENT PORTAL & EXECUTION
// ==========================================

const getQuestionTimeLimitSeconds = (question: any): number | null => {
  const rawLimit = question?.timeAllowedSeconds ?? question?.timeSeconds;
  const limit = Number(rawLimit);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
};

const deadlineHasPassed = async (assignment: any) => {
  if (assignment.status !== 'IN_PROGRESS') return false;
  const publication = await PublishedTestModel.findById(assignment.publishedTestId);
  return publication ? evaluateAssessmentSchedule(publication, getServerAuthoritativeNow()).expiredForActions : false;
};

const getQuestionTimerFields = (question: any, startedAt: Date) => {
  const timeLimit = getQuestionTimeLimitSeconds(question);
  return {
    activeQuestionId: question ? String(question.questionId || question.id || question._id) : null,
    activeQuestionStartedAt: question ? startedAt : null,
    activeQuestionDeadlineAt: question && timeLimit != null
      ? new Date(startedAt.getTime() + timeLimit * 1000)
      : null,
  };
};

const serializeQuestionTimer = (assignment: any, serverNow = new Date()) => {
  const deadline = assignment.activeQuestionDeadlineAt
    ? new Date(assignment.activeQuestionDeadlineAt)
    : null;
  return {
    activeQuestionId: assignment.activeQuestionId || null,
    activeQuestionStartedAt: assignment.activeQuestionStartedAt
      ? new Date(assignment.activeQuestionStartedAt).toISOString()
      : null,
    activeQuestionDeadlineAt: deadline?.toISOString() || null,
    timerVersion: Number(assignment.timerVersion) || 0,
    serverNow: serverNow.toISOString(),
    remainingSeconds: deadline
      ? Math.max(0, Math.ceil((deadline.getTime() - serverNow.getTime()) / 1000))
      : null,
  };
};

const serializeActiveQuestion = (assignment: any, serializedQuestion?: ReturnType<typeof serializeStudentQuestion>) => {
  if (!assignment.activeQuestionId || !Array.isArray(assignment.questions)) return null;
  const activeQuestionIndex = assignment.questions.findIndex(
    (question: any) => String(question.questionId) === String(assignment.activeQuestionId)
  );
  if (activeQuestionIndex < 0) return null;
  return {
    activeQuestionIndex,
    totalQuestions: assignment.questions.length,
    questions: [serializedQuestion ?? serializeStudentQuestion(assignment.questions[activeQuestionIndex])],
  };
};

const firstUnansweredQuestionIndex = (questions: any[]) => {
  const index = questions.findIndex((question) => question.studentAnswer == null && !(Number(question.timeTakenSeconds) > 0));
  return index >= 0 ? index : Math.max(0, questions.length - 1);
};

const expireActiveTimedQuestion = async (assignment: any, expiredAt: Date) => {
  const activeQuestionId = String(assignment.activeQuestionId || '');
  const questionIndex = assignment.questions.findIndex((question: any) => String(question.questionId) === activeQuestionId);
  const question = assignment.questions[questionIndex];
  const deadline = assignment.activeQuestionDeadlineAt ? new Date(assignment.activeQuestionDeadlineAt) : null;
  if (
    questionIndex < 0 ||
    !deadline ||
    deadline.getTime() > expiredAt.getTime() ||
    questionIndex >= assignment.questions.length - 1
  ) {
    return { assignment, expiredQuestionId: null as string | null };
  }

  const nextQuestion = assignment.questions[questionIndex + 1];
  const nextStartedAt = new Date();
  const nextTimerFields = getQuestionTimerFields(nextQuestion, nextStartedAt);
  const version = Number(assignment.timerVersion) || 0;
  const updated = await StudentTestAssignmentModel.findOneAndUpdate(
    {
      _id: assignment._id,
      status: 'IN_PROGRESS',
      activeQuestionId,
      timerVersion: version,
      activeQuestionDeadlineAt: { $lte: expiredAt },
    },
    {
      $set: {
        [`questions.${questionIndex}.timeTakenSeconds`]: getQuestionTimeLimitSeconds(question),
        ...nextTimerFields,
      },
      $inc: { timerVersion: 1 },
    },
    { new: true }
  );
  if (updated) {
    return { assignment: updated, expiredQuestionId: activeQuestionId };
  }
  return {
    assignment: await StudentTestAssignmentModel.findOne({ _id: assignment._id, studentId: assignment.studentId }) || assignment,
    expiredQuestionId: null as string | null,
  };
};

// Get All Tests Assigned to Current Student
router.get('/student/tests', authenticate, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    if (req.user!.role !== 'student') {
      return res.status(403).json({ error: 'Only student accounts can access candidate assessments' });
    }

    const studentId = req.user!.studentId || req.user!.username;
    const assignments = await StudentTestAssignmentModel.find({ studentId }, {
      _id: 1, publishedTestId: 1, publishName: 1, studentName: 1, schoolAdmissionNumber: 1,
      status: 1, exitType: 1, startTime: 1, endTime: 1,
      'questions.questionId': 1, 'questions.id': 1, 'questions._id': 1,
    }).sort({ createdAt: -1 });

    const publishedTests = await PublishedTestModel.find({
      _id: { $in: assignments.map((a) => a.publishedTestId) },
    }, { _id: 1, publishName: 1, status: 1, isPaused: 1,
      startDate: 1, startTime: 1, endDate: 1, endTime: 1, startAtUtc: 1, endAtUtc: 1 });
    const pubMap = new Map<string, any>();
    for (const pt of publishedTests) {
      pubMap.set(pt._id.toString(), pt);
    }

    const escapedStudentId = escapeRegExp(studentId);
    const hasValidUserId = Boolean(req.user!.userId && mongoose.isValidObjectId(req.user!.userId));
    const studentUser = (hasValidUserId ? await UserModel.findById(req.user!.userId,
      { studentName: 1, schoolAdmissionNumber: 1 }).lean() : null) ||
      await UserModel.findOne({
        $or: [
          { uniqueStudentId: { $regex: new RegExp(`^${escapedStudentId}$`, 'i') } },
          { username: { $regex: new RegExp(`^${escapedStudentId}$`, 'i') } },
        ],
      }, { studentName: 1, schoolAdmissionNumber: 1 }).lean();

    // SEC-CRIT-04: Determine current time from the server clock only.
    const currentTime = getServerAuthoritativeNow();

    // Pre-fetch active question IDs only for question IDs present in student's NOT_STARTED tests
    const unstartedQuestionIds = Array.from(
      new Set(
        assignments
          .filter((a) => a.status === 'NOT_STARTED')
          .flatMap((a) => (a.questions || []).map((q: any) => String(q.questionId || q.id || q._id || '')).filter(Boolean))
      )
    );
    const activeQuestionsDocs = unstartedQuestionIds.length > 0
      ? await QuestionModel.find({ _id: { $in: unstartedQuestionIds } }, { _id: 1 }).lean()
      : [];
    const activeQuestionIdSet = new Set(activeQuestionsDocs.map((q: any) => q._id.toString()));

    const result: any[] = [];

    for (const a of assignments) {
      const pubId = a.publishedTestId?.toString ? a.publishedTestId.toString() : String(a.publishedTestId);
      const pub = pubMap.get(pubId);
      if (!pub) {
        continue;
      }

      const scheduleState = evaluateAssessmentSchedule(pub as AssessmentScheduleLike, currentTime);
      const isUpcoming = scheduleState.isUpcoming;
      const isExpired = scheduleState.isExpired;

      // The backend deadline worker finalizes expired in-progress attempts.

      let activeQuestionsCount = (a.questions || []).length;
      if (a.status === 'NOT_STARTED') {
        const validActive = (a.questions || []).filter((q: any) => {
          const qId = String(q.questionId || q.id || q._id || '');
          return activeQuestionIdSet.has(qId);
        });
        activeQuestionsCount = validActive.length;
      }

      const isPaused = pub?.isPaused === true || pub?.status === 'PAUSED';
      const hasActiveQuestions = a.status !== 'NOT_STARTED' || activeQuestionsCount > 0;
      const canStart = a.status === 'NOT_STARTED' && scheduleState.canStart && !isPaused && hasActiveQuestions;
      // Finding 15 Fix: Support test resumption for in-progress tests
      const canResume = a.status === 'IN_PROGRESS' && scheduleState.canContinue && !isPaused;

      result.push({
        id: a._id.toString(),
        _id: a._id.toString(),
        assignmentId: a._id.toString(),
        publishedTestId: pubId,
        studentName: studentUser?.studentName || a.studentName || '',
        schoolAdmissionNumber: studentUser?.schoolAdmissionNumber || a.schoolAdmissionNumber || '',
        publishName: pub?.publishName || a.publishName,
        status: a.status,
        exitType: a.exitType || null,
        totalQuestions: activeQuestionsCount,
        startDate: pub?.startDate || 'Today',
        startTime: to12Hour(pub?.startTime || a.startTime || '12:00 AM'),
        endDate: pub?.endDate || 'Open',
        endTime: to12Hour(pub?.endTime || a.endTime || '11:59 PM'),
        isUpcoming,
        isExpired,
        isScheduleInvalid: !scheduleState.valid,
        serverNow: currentTime.toISOString(),
        assessmentEndAtUtc: scheduleState.endAt?.toISOString() || null,
        isPaused,
        canStart,
        canResume,
      });
    }

    return res.json(result);
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch student tests', 'STUDENT_TEST_LIST_FAILED', err));
  }
});

// Start or Resume an Assessment
router.post('/student/tests/:assignmentId/start', authenticate, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const requestReceivedAt = new Date();
    if (req.user!.role !== 'student') {
      return res.status(403).json({ error: 'Access denied' });
    }

    const { assignmentId } = req.params;
    const studentId = req.user!.studentId || req.user!.username;

    let assignment = await StudentTestAssignmentModel.findOne({ _id: assignmentId, studentId });
    if (!assignment || assignment.studentId !== studentId) {
      return res.status(404).json({ error: 'Assessment not found', code: 'ASSESSMENT_NOT_FOUND' });
    }

    // Block start if assessment is paused by admin or not found
    const pubTest = await PublishedTestModel.findById(assignment.publishedTestId);
    if (!pubTest) {
      return res.status(404).json({ error: 'Test not found' });
    }
    if (pubTest?.isPaused || pubTest?.status === 'PAUSED') {
      return res.status(403).json({ error: 'This test is temporarily paused. Please check back later.' });
    }

    // SEC-CRIT-04: Server-authoritative assessment date & time validation
    const currentTime = getServerAuthoritativeNow();
    const scheduleState = evaluateAssessmentSchedule(pubTest, currentTime);
    if (!scheduleState.valid) {
      return res.status(400).json({ error: 'Assessment schedule is invalid. Please contact your administrator.' });
    }
    if (scheduleState.isUpcoming) {
      return res.status(400).json({ error: 'This assessment is scheduled for a future date and time and cannot be started yet.' });
    }
    if (scheduleState.expiredForActions) {
      return res.status(400).json({ error: 'This assessment has expired and can no longer be started.' });
    }

    // Strict One-Time Attempt Enforcement:
    if (assignment.status === 'COMPLETED') {
      return res.status(400).json({ error: 'You have already completed this test.' });
    }
    if (assignment.status === 'LOCKED_INCOMPLETE' || assignment.status === 'INCOMPLETE') {
      return res.status(400).json({ error: 'This test ended early and cannot be reopened.' });
    }

    // Finding 15 Fix: If test is already IN_PROGRESS, allow resuming the same attempt without restarting
    if (assignment.status === 'IN_PROGRESS') {
      try {
        await validateResumedStudentStatus({ publishId: assignment.publishedTestId, studentId });
      } catch (statusError) {
        if (statusError instanceof AssessmentStatusConflictError) {
          return res.status(409).json({ error: 'This assessment status changed. Please refresh and resume it.' });
        }
        throw statusError;
      }
      const existingActiveIndex = assignment.questions.findIndex(
        (question: any) => String(question.questionId) === String(assignment.activeQuestionId)
      );
      const existingActiveQuestion = existingActiveIndex >= 0
        ? assignment.questions[existingActiveIndex]
        : null;
      const existingLimit = getQuestionTimeLimitSeconds(existingActiveQuestion);
      const hasDeadlineConsistentWithQuestion = existingLimit == null
        ? assignment.activeQuestionDeadlineAt == null
        : assignment.activeQuestionDeadlineAt != null;
      const hasTimerMetadata = Boolean(
        existingActiveQuestion &&
        assignment.activeQuestionStartedAt &&
        Number.isFinite(new Date(assignment.activeQuestionStartedAt).getTime()) &&
        (!assignment.activeQuestionDeadlineAt || Number.isFinite(new Date(assignment.activeQuestionDeadlineAt).getTime())) &&
        Number(assignment.timerVersion) > 0 &&
        hasDeadlineConsistentWithQuestion
      );
      if (!hasTimerMetadata && assignment.questions.length > 0) {
        const legacyIndex = firstUnansweredQuestionIndex(assignment.questions);
        const legacyQuestion = assignment.questions[legacyIndex];
        const legacyStartedAt = new Date();
        const legacyTimerFields = getQuestionTimerFields(legacyQuestion, legacyStartedAt);
        const legacyFilter: Record<string, any> = {
          _id: assignment._id,
          status: 'IN_PROGRESS',
          activeQuestionId: assignment.activeQuestionId ?? { $in: [null] },
          activeQuestionStartedAt: assignment.activeQuestionStartedAt ?? { $in: [null] },
          activeQuestionDeadlineAt: assignment.activeQuestionDeadlineAt ?? { $in: [null] },
          timerVersion: assignment.timerVersion === undefined ? { $exists: false } : assignment.timerVersion,
        };
        const initialized = await StudentTestAssignmentModel.findOneAndUpdate(
          legacyFilter,
          {
            $set: { ...legacyTimerFields, timerVersion: 1 },
          },
          { new: true }
        );
        assignment = initialized || await StudentTestAssignmentModel.findOne({ _id: assignment._id, studentId }) || assignment;
      }

      let expiredQuestionId: string | null = null;
      const currentIndex = assignment.questions.findIndex(
        (question: any) => String(question.questionId) === String(assignment.activeQuestionId)
      );
      if (
        currentIndex >= 0 &&
        currentIndex < assignment.questions.length - 1 &&
        assignment.activeQuestionDeadlineAt &&
        new Date(assignment.activeQuestionDeadlineAt).getTime() <= requestReceivedAt.getTime()
      ) {
        const expiration = await expireActiveTimedQuestion(assignment, requestReceivedAt);
        assignment = expiration.assignment;
        expiredQuestionId = expiration.expiredQuestionId;
      }

      const targetQuestionIds = [String(assignment.activeQuestionId || '')].filter(Boolean);
      const validQuestionIds = targetQuestionIds.filter((id) => mongoose.isValidObjectId(id));
      const relevantQuestionDocs = validQuestionIds.length > 0
        ? await QuestionModel.find({ _id: { $in: validQuestionIds } }).lean()
        : [];
      const qMap = new Map<string, any>();
      for (const q of relevantQuestionDocs) {
        const idStr = q._id ? q._id.toString() : '';
        if (idStr) qMap.set(idStr, q);
        if (q.id && String(q.id) !== idStr) qMap.set(String(q.id), q);
      }
      const activeQuestionIndex = assignment.questions.findIndex((q: any) => String(q.questionId) === String(assignment.activeQuestionId));
      if (!assignment.activeQuestionId || activeQuestionIndex < 0) return res.status(409).json({ error: 'The active question is unavailable. Resume the assessment.' });
      const sanitizedQuestions = [assignment.questions[activeQuestionIndex]].map((q: any) => {
        const fullQ = qMap.get(String(q.questionId || q.id || q._id));
        const isRanking = Boolean(
          q.isRanking ||
          q.isRankingQuestion ||
          fullQ?.isRanking ||
          fullQ?.isRankingQuestion ||
          String(q.questionType || fullQ?.questionType || '').toLowerCase() === 'ranking'
        );
        return serializeStudentQuestion({
          questionId: q.questionId || q.id || q._id,
          groupName: q.groupName || fullQ?.groupName || 'General',
          difficulty: q.difficulty || fullQ?.difficulty || 'Medium',
          content: q.content || fullQ?.content || 'Question',
          points: q.points != null ? Number(q.points) : (fullQ?.points != null ? Number(fullQ.points) : null),
          timeAllowedSeconds: getQuestionTimeLimitSeconds(q),
          options: (q.options && q.options.length > 0) ? q.options : (fullQ?.options || []),
          answerType: q.answerType || fullQ?.answerType || 'single',
          isRanking,
          isRankingQuestion: isRanking,
          questionType: isRanking ? 'Ranking' : (q.questionType || fullQ?.questionType || (q.answerType === 'multiple' ? 'Multiple Selection' : 'Single Selection')),
          enableWrittenExplanation: q.enableWrittenExplanation !== undefined ? q.enableWrittenExplanation : fullQ?.enableWrittenExplanation,
          defaultInput: q.defaultInput !== undefined ? q.defaultInput : (fullQ?.defaultInput !== undefined ? fullQ.defaultInput : true),
          writtenExplanation: q.writtenExplanation !== undefined ? q.writtenExplanation : '',
          metadata: q.metadata || fullQ?.metadata || {},
          pairs: q.pairs || fullQ?.pairs || fullQ?.metadata?.pairs || q.metadata?.pairs || [],
          images: q.images || fullQ?.images || [],
          imageLayout: q.imageLayout || fullQ?.imageLayout || 'auto',
          timeTakenSeconds: q.timeTakenSeconds || 0,
          studentAnswer: q.studentAnswer !== undefined ? q.studentAnswer : null,
        });
      });

      res.set('Cache-Control', 'no-store');
      return res.json({
        assignmentId: assignment._id.toString(),
        id: assignment._id.toString(),
        publishedTestId: assignment.publishedTestId,
        publishName: assignment.publishName,
        status: assignment.status,
        startedAt: assignment.startedAt,
        assessmentEndAtUtc: scheduleState.endAt?.toISOString() || null,
        ...serializeQuestionTimer(assignment),
        expiredQuestionId,
        ...serializeActiveQuestion(assignment, sanitizedQuestions[0]),
        isResumed: true,
      });
    }

    if (assignment.status !== 'NOT_STARTED') {
      return res.status(400).json({ error: 'Only unstarted tests can be started.' });
    }

    // Defensive active question check:
    // Ensure that if any question was deleted from the active Question Bank while this assignment was NOT_STARTED,
    // that deleted question is excluded when starting.
    // Efficiently query only the questions referenced in this assignment instead of scanning the entire collection.
    const targetQuestionIds = Array.from(
      new Set(
        (assignment.questions || [])
          .map((q: any) => String(q.questionId || q.id || q._id || '').trim())
          .filter(Boolean)
      )
    );
    const validQuestionIds = targetQuestionIds.filter((id) => mongoose.isValidObjectId(id));
    const relevantQuestionDocs = validQuestionIds.length > 0
      ? await QuestionModel.find({ _id: { $in: validQuestionIds } }).lean()
      : [];
    const activeQuestionIdSet = new Set(
      relevantQuestionDocs.map((q: any) => (q._id ? q._id.toString() : String(q.id || '')))
    );

    const activeQuestions = (assignment.questions || []).filter((q: any) => {
      const qId = String(q.questionId || q.id || q._id || '');
      return activeQuestionIdSet.has(qId);
    });

    if (activeQuestions.length === 0) {
      // Finding 13 Fix: Do not destroy the assignment questions array snapshot
      return res.status(400).json({
        error: 'This test cannot be started because its questions are no longer available in the Question Bank.',
      });
    }

    if (evaluateAssessmentSchedule(pubTest, getServerAuthoritativeNow()).expiredForActions) {
      return res.status(400).json({ error: 'This assessment has expired and can no longer be started.' });
    }
    const startedAt = new Date();
    const firstQuestion = activeQuestions[0];
    const timerFields = getQuestionTimerFields(firstQuestion, startedAt);
    const startedAssignment = await startAssignmentWithStudentStatus(
      { _id: assignment._id, status: 'NOT_STARTED',
        ...(scheduleState.endAt ? { $expr: { $lt: ['$$NOW', scheduleState.endAt] } } : {}) },
      {
        $set: {
          questions: activeQuestions,
          totalQuestions: activeQuestions.length,
          status: 'IN_PROGRESS',
          exitType: null,
          startedAt,
          ...timerFields,
        },
        $inc: { timerVersion: 1 },
      },
      { publishId: assignment.publishedTestId, studentId },
    );
    if (!startedAssignment) {
      return res.status(409).json({ error: 'This assessment changed while starting. Please refresh and resume it.' });
    }
    assignment = startedAssignment;

    const qMap = new Map<string, any>();
    for (const q of relevantQuestionDocs) {
      const idStr = q._id ? q._id.toString() : '';
      if (idStr) qMap.set(idStr, q);
      if (q.id && String(q.id) !== idStr) qMap.set(String(q.id), q);
    }

    const activeQuestionIndex = assignment.questions.findIndex((q: any) => String(q.questionId) === String(assignment.activeQuestionId));
    if (!assignment.activeQuestionId || activeQuestionIndex < 0) return res.status(409).json({ error: 'The active question is unavailable. Resume the assessment.' });
    const sanitizedQuestions = [assignment.questions[activeQuestionIndex]].map((q: any) => {
      const fullQ = qMap.get(String(q.questionId || q.id || q._id));
      const isRanking = Boolean(
        q.isRanking ||
        q.isRankingQuestion ||
        fullQ?.isRanking ||
        fullQ?.isRankingQuestion ||
        String(q.questionType || fullQ?.questionType || '').toLowerCase() === 'ranking'
      );
      return serializeStudentQuestion({
        questionId: q.questionId || q.id || q._id,
        groupName: q.groupName || fullQ?.groupName || 'General',
        difficulty: q.difficulty || fullQ?.difficulty || 'Medium',
        content: q.content || fullQ?.content || 'Question',
        points: q.points != null ? Number(q.points) : (fullQ?.points != null ? Number(fullQ.points) : null),
        timeAllowedSeconds: getQuestionTimeLimitSeconds(q),
        options: (q.options && q.options.length > 0) ? q.options : (fullQ?.options || []),
        answerType: q.answerType || fullQ?.answerType || 'single',
        isRanking,
        isRankingQuestion: isRanking,
        questionType: isRanking ? 'Ranking' : (q.questionType || fullQ?.questionType || (q.answerType === 'multiple' ? 'Multiple Selection' : 'Single Selection')),
        enableWrittenExplanation: q.enableWrittenExplanation !== undefined ? q.enableWrittenExplanation : fullQ?.enableWrittenExplanation,
        defaultInput: q.defaultInput !== undefined ? q.defaultInput : (fullQ?.defaultInput !== undefined ? fullQ.defaultInput : true),
        writtenExplanation: q.writtenExplanation !== undefined ? q.writtenExplanation : '',
        metadata: q.metadata || fullQ?.metadata || {},
        pairs: q.pairs || fullQ?.pairs || fullQ?.metadata?.pairs || q.metadata?.pairs || [],
        images: q.images || fullQ?.images || [],
        imageLayout: q.imageLayout || fullQ?.imageLayout || 'auto',
        timeTakenSeconds: q.timeTakenSeconds || 0,
        studentAnswer: q.studentAnswer !== undefined ? q.studentAnswer : null,
      });
    });

    res.set('Cache-Control', 'no-store');
    return res.json({
      assignmentId: assignment._id.toString(),
      id: assignment._id.toString(),
      publishedTestId: assignment.publishedTestId,
      publishName: assignment.publishName,
      status: assignment.status,
      startedAt: assignment.startedAt,
      assessmentEndAtUtc: scheduleState.endAt?.toISOString() || null,
      ...serializeQuestionTimer(assignment),
      ...serializeActiveQuestion(assignment, sanitizedQuestions[0]),
    });
  } catch (err: any) {
    return next(internalHttpError('Unable to start test. Please try again.', 'ASSESSMENT_START_FAILED', err));
  }
});

// Student Assessment Explicit Exit (Recorded as INCOMPLETE with Exit Type: EXIT)
router.get('/student/tests/:assignmentId/status', authenticate, requireStudentRole('Access denied'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const studentId = req.user!.studentId || req.user!.username;
    const attempt = await StudentTestAssignmentModel.findOne(
      { _id: req.params.assignmentId, studentId },
      { status: 1, exitType: 1, scoreOutOf100: 1, totalPointsEarned: 1, correctCount: 1, wrongCount: 1, totalTimeTakenSeconds: 1, autoSubmittedAt: 1, scheduledDeadlineAt: 1 },
    ).lean();
    res.set('Cache-Control', 'no-store');
    if (!attempt) return res.status(404).json({ error: 'Assessment not found' });
    return res.json(attempt);
  } catch (err) {
    return next(internalHttpError('Failed to check assessment status', 'ASSESSMENT_STATUS_FAILED', err));
  }
});

router.post('/student/tests/:assignmentId/exit', authenticate, requireStudentRole('Access denied'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    if (req.user!.role !== 'student') {
      return res.status(403).json({ error: 'Access denied' });
    }
    const { assignmentId } = req.params;
    const studentId = req.user!.studentId || req.user!.username;
    const requestedExitType: 'EXIT' | 'LOGOUT' = req.body.exitType === 'LOGOUT' ? 'LOGOUT' : 'EXIT';
    const reason = req.body.reason || (requestedExitType === 'LOGOUT' ? 'Student logged out during assessment' : 'Student explicitly exited assessment');
    const assignment = await StudentTestAssignmentModel.findOne({ _id: assignmentId, studentId });
    if (assignment && await deadlineHasPassed(assignment)) return res.status(409).json({ error: 'Assessment deadline reached. Automatic submission is pending.' });

    const result = await markAssignmentIncomplete(assignmentId, studentId, requestedExitType, reason);
    if ('error' in result) {
      return res.status(result.code || 400).json({ error: result.error, ...(result.errorCode ? { code: result.errorCode } : {}) });
    }
    return res.json(result);
  } catch (err: any) {
    return next(internalHttpError('Failed to record assessment exit', 'ASSESSMENT_EXIT_FAILED', err));
  }
});

// Security Lockout / Violation / Timeout Trigger (also sets status: INCOMPLETE)
router.post('/student/tests/:assignmentId/lock', authenticate, requireStudentRole('Access forbidden'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { assignmentId } = req.params;
    const studentId = req.user!.studentId || req.user!.username;
    const exitType: 'EXIT' | 'LOGOUT' = req.body.exitType === 'LOGOUT' ? 'LOGOUT' : 'EXIT';
    const reason = req.body.reason || 'Assessment exit or security lock';
    const assignment = await StudentTestAssignmentModel.findOne({ _id: assignmentId, studentId });
    if (assignment && await deadlineHasPassed(assignment)) return res.status(409).json({ error: 'Assessment deadline reached. Automatic submission is pending.' });

    const result = await markAssignmentIncomplete(assignmentId, studentId, exitType, reason);
    if ('error' in result) {
      return res.status(result.code || 400).json({ error: result.error, ...(result.errorCode ? { code: result.errorCode } : {}) });
    }
    return res.json(result);
  } catch (err: any) {
    return next(internalHttpError('Failed to lock assessment', 'ASSESSMENT_LOCK_FAILED', err));
  }
});

// Student Logout Handler: Automatically marks any IN_PROGRESS test as INCOMPLETE with Exit Type: LOGOUT
router.post('/student/logout', authenticate, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    if (req.user!.role !== 'student') {
      await revokeAuthSession(req.user!.sid, req.user!.userId);
      clearAuthCookies(res);
      return res.json({ success: true, message: 'Logged out' });
    }
    const studentId = req.user!.studentId || req.user!.username;

    // Find all IN_PROGRESS assignments for this student
    const inProgressList = await StudentTestAssignmentModel.find({
      studentId,
      status: 'IN_PROGRESS',
    });

    let markedIncompleteCount = 0;
    for (const assignment of inProgressList) {
      if (await deadlineHasPassed(assignment)) continue;
      await markAssignmentIncomplete(
        assignment._id.toString(),
        studentId,
        'LOGOUT',
        'Student logged out during active assessment'
      );
      markedIncompleteCount++;
    }

    // The session ID is shared by the access/refresh pair, so this revokes any
    // replacement tokens created by a refresh request already in flight.
    await revokeAuthSession(req.user!.sid, req.user!.userId);
    clearAuthCookies(res);

    return res.json({
      success: true,
      markedIncompleteCount,
      message: markedIncompleteCount > 0
        ? `Marked ${markedIncompleteCount} in-progress assessment(s) as INCOMPLETE (LOGOUT).`
        : 'Logged out successfully.'
    });
  } catch (err: any) {
    if (err instanceof AuthSessionStoreUnavailableError) {
      return res.status(503).json({ error: 'Unable to confirm logout. Please try again shortly.', code: 'AUTH_SESSION_UNAVAILABLE' });
    }
    return next(internalHttpError('Failed to handle student logout', 'STUDENT_LOGOUT_FAILED', err));
  }
});

// Answer Question & Real-Time Timing / Correctness Evaluation
// SEC-HIGH-04: Rate limiting on answer submission
// SEC-CRIT-03: No real-time answer correctness leakage and no repeated answer changes
router.post('/student/tests/:assignmentId/answer', authenticate, answerRateLimiter, requireStudentRole('Access denied'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const requestReceivedAt = new Date();
    const { assignmentId } = req.params;
    const { questionId, answer, writtenExplanation } = req.body || {};
    const studentId = req.user!.studentId || req.user!.username;

    const assignment = await StudentTestAssignmentModel.findOne({ _id: assignmentId, studentId });
    if (!assignment || assignment.studentId !== studentId) {
      return res.status(404).json({ error: 'Assessment not found', code: 'ASSESSMENT_NOT_FOUND' });
    }

    // Block answers if assessment is temporarily paused
    const pubTest = await PublishedTestModel.findById(assignment.publishedTestId);
    if (!pubTest) {
      return res.status(404).json({ error: 'Assessment schedule could not be found.' });
    }
    if (pubTest?.isPaused || pubTest?.status === 'PAUSED') {
      return res.status(403).json({ error: 'This test is temporarily paused. Please check back later.' });
    }

    const scheduleState = evaluateAssessmentSchedule(pubTest, getServerAuthoritativeNow());
    if (pubTest) {
      if (!scheduleState.valid) {
        return res.status(400).json({ error: 'Assessment schedule is invalid. Please contact your administrator.' });
      }
      if (scheduleState.expiredForActions) {
        return res.status(400).json({ error: 'Assessment has expired and can no longer accept answers.' });
      }
    }

    if (assignment.status === 'COMPLETED') {
      return res.status(400).json({ error: 'This test has already been completed and is no longer accepting answers.' });
    }

    if (assignment.status === 'LOCKED_INCOMPLETE') {
      return res.status(400).json({ error: 'This test is no longer accepting answers' });
    }

    if (assignment.status === 'INCOMPLETE') {
      return res.status(400).json({
        error: assignment.exitType === 'EXIT'
          ? 'Assessment was exited and cannot accept further answers.'
          : 'Assessment is not in progress and cannot accept answers.',
      });
    }

    if (assignment.status !== 'IN_PROGRESS') {
      return res.status(400).json({ error: 'This assessment is not in progress.' });
    }

    const activeQuestionId = String(assignment.activeQuestionId || '');
    if (!activeQuestionId || String(questionId) !== activeQuestionId) {
      return res.status(409).json({
        error: 'This question is no longer active. Refresh the assessment to continue.',
        ...serializeQuestionTimer(assignment),
      });
    }

    const questionIndex = assignment.questions.findIndex((q: QuestionAttemptLog) => q.questionId === questionId);
    if (questionIndex === -1) return res.status(404).json({ error: 'Question not found in this test' });
    if (questionIndex >= assignment.questions.length - 1) {
      return res.status(400).json({ error: 'Submit the final question through the assessment submission endpoint.' });
    }

    const qItem: QuestionAttemptLog = assignment.questions[questionIndex];
    const timeLimit = getQuestionTimeLimitSeconds(qItem);
    const deadline = assignment.activeQuestionDeadlineAt
      ? new Date(assignment.activeQuestionDeadlineAt)
      : null;
    if ((timeLimit != null && !deadline) || (timeLimit == null && deadline)) {
      return res.status(409).json({ error: 'The active question timer is inconsistent. Resume the assessment.' });
    }

    if (deadline && requestReceivedAt.getTime() >= deadline.getTime()) {
      const expiration = await expireActiveTimedQuestion(assignment, requestReceivedAt);
      if (!expiration.expiredQuestionId) {
        return res.status(409).json({
          error: 'The question timer expired or the assessment changed. Refresh to continue.',
          ...serializeQuestionTimer(expiration.assignment),
        });
      }
      res.set('Cache-Control', 'no-store');
      return res.json({
        success: true,
        answerAccepted: false,
        expired: true,
        expiredQuestionId: expiration.expiredQuestionId,
        ...serializeQuestionTimer(expiration.assignment),
        ...serializeActiveQuestion(expiration.assignment),
      });
    }

    // SEC-CRIT-03: Once a question answer is accepted, it must not be changed through repeated answer requests
    const alreadyAnswered = qItem.studentAnswer !== undefined && qItem.studentAnswer !== null;
    if (alreadyAnswered) {
      return res.status(400).json({ error: 'Answer for this question has already been submitted and cannot be changed.' });
    }

    if (!isPlainAnswerObject(req.body) ||
        !Object.prototype.hasOwnProperty.call(req.body, 'answer') ||
        typeof questionId !== 'string') {
      return res.status(400).json({ error: 'Invalid answer request.' });
    }
    if (writtenExplanation !== undefined &&
        (typeof writtenExplanation !== 'string' || writtenExplanation.length > MAX_STUDENT_ANSWER_TEXT)) {
      return res.status(400).json({ error: 'Invalid or oversized written explanation.' });
    }
    const answerError = validateStudentAnswerValue(qItem, answer, 'answer');
    if (answerError) return res.status(400).json({ error: answerError });

    // Evaluate answer correctness ONLY if question has a configured correct answer
    const hasCorrectAnswer = hasAutomaticallyScorableAnswer(qItem);
    const isCorrect = evaluateQuestionCorrectness(qItem, answer);
    const hasPoints = qItem.points != null && !isNaN(Number(qItem.points)) && Number(qItem.points) > 0;
    const pointsEarned = (hasCorrectAnswer && isCorrect && hasPoints) ? Number(qItem.points) : 0;

    const questionStartedAt = assignment.activeQuestionStartedAt
      ? new Date(assignment.activeQuestionStartedAt)
      : null;
    if (!questionStartedAt || !Number.isFinite(questionStartedAt.getTime())) {
      return res.status(409).json({ error: 'The active question timer is unavailable. Resume the assessment.' });
    }
    const elapsedSeconds = Math.max(1, Math.ceil((requestReceivedAt.getTime() - questionStartedAt.getTime()) / 1000));
    const sanitizedTime = timeLimit == null ? elapsedSeconds : Math.min(timeLimit, elapsedSeconds);
    const nextQuestion = assignment.questions[questionIndex + 1];
    const nextStartedAt = new Date();
    const nextTimerFields = getQuestionTimerFields(nextQuestion, nextStartedAt);
    const version = Number(assignment.timerVersion) || 0;

    const updatePayload: Record<string, any> = {
      [`questions.${questionIndex}.studentAnswer`]: answer,
      [`questions.${questionIndex}.isCorrect`]: hasCorrectAnswer ? (isCorrect ?? false) : false,
      [`questions.${questionIndex}.timeTakenSeconds`]: sanitizedTime,
      [`questions.${questionIndex}.earnedPoints`]: pointsEarned,
      ...nextTimerFields,
    };
    if (writtenExplanation !== undefined) {
      updatePayload[`questions.${questionIndex}.writtenExplanation`] = writtenExplanation;
    }

    const timerMatch = deadline
      ? { activeQuestionDeadlineAt: { $gt: requestReceivedAt } }
      : { activeQuestionDeadlineAt: null };
    if (evaluateAssessmentSchedule(pubTest, getServerAuthoritativeNow()).expiredForActions) {
      return res.status(400).json({ error: 'Assessment has expired and can no longer accept answers.' });
    }
    const updatedAssignment = await StudentTestAssignmentModel.findOneAndUpdate(
      {
        _id: assignmentId,
        studentId,
        status: 'IN_PROGRESS',
        activeQuestionId,
        timerVersion: version,
        ...timerMatch,
        ...(scheduleState.endAt ? { $expr: { $lt: ['$$NOW', scheduleState.endAt] } } : {}),
      },
      {
        $set: updatePayload,
        $inc: { timerVersion: 1 },
      },
      { new: true }
    );
    if (!updatedAssignment) {
      const latest = await StudentTestAssignmentModel.findOne({ _id: assignmentId, studentId });
      if (
        latest?.status === 'IN_PROGRESS' &&
        latest.activeQuestionId === activeQuestionId &&
        latest.activeQuestionDeadlineAt &&
        new Date(latest.activeQuestionDeadlineAt).getTime() <= requestReceivedAt.getTime()
      ) {
        const expiration = await expireActiveTimedQuestion(latest, requestReceivedAt);
        if (expiration.expiredQuestionId) {
          res.set('Cache-Control', 'no-store');
          return res.json({
            success: true,
            answerAccepted: false,
            expired: true,
            expiredQuestionId: expiration.expiredQuestionId,
            ...serializeQuestionTimer(expiration.assignment),
            ...serializeActiveQuestion(expiration.assignment),
          });
        }
      }
      return res.status(409).json({
        error: 'The assessment advanced in another session. Refresh to continue.',
        ...(latest ? serializeQuestionTimer(latest) : {}),
      });
    }

    // SEC-CRIT-03: Do NOT return isCorrect or earnedPoints immediately to the student
    res.set('Cache-Control', 'no-store');
    return res.json({
      success: true,
      questionId,
      timeTakenSeconds: sanitizedTime,
      ...serializeQuestionTimer(updatedAssignment),
      ...serializeActiveQuestion(updatedAssignment),
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to save question answer', 'STUDENT_ANSWER_FAILED', err));
  }
});

// Final Test Submission
router.post('/student/tests/:assignmentId/submit', authenticate, requireStudentRole('Access denied'), parseJson5MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const requestReceivedAt = new Date();
    const { assignmentId } = req.params;
    const studentId = req.user!.studentId || req.user!.username;

    const assignment = await StudentTestAssignmentModel.findOne({ _id: assignmentId, studentId });
    if (!assignment || assignment.studentId !== studentId) {
      return res.status(404).json({ error: 'Assessment not found', code: 'ASSESSMENT_NOT_FOUND' });
    }

    // Block submit if assessment is temporarily paused
    const pubTest = await PublishedTestModel.findById(assignment.publishedTestId);
    if (!pubTest) {
      return res.status(404).json({ error: 'Assessment schedule could not be found.' });
    }
    if (pubTest?.isPaused || pubTest?.status === 'PAUSED') {
      return res.status(403).json({ error: 'This test is temporarily paused. Please check back later.' });
    }

    const scheduleState = evaluateAssessmentSchedule(pubTest, getServerAuthoritativeNow());
    if (pubTest) {
      if (!scheduleState.valid) {
        return res.status(400).json({ error: 'Assessment schedule is invalid. Please contact your administrator.' });
      }
      if (scheduleState.expiredForActions) {
        return res.status(400).json({ error: 'Assessment has expired and can no longer be submitted.' });
      }
    }

    if (assignment.status === 'COMPLETED') {
      return res.status(400).json({ error: 'Assessment has already been completed.' });
    }

    if (assignment.status === 'LOCKED_INCOMPLETE') {
      return res.status(400).json({ error: 'This test has ended and can no longer be submitted.' });
    }

    if (assignment.status === 'INCOMPLETE') {
      return res.status(400).json({
        error: assignment.exitType === 'EXIT'
          ? 'Assessment was exited and cannot be submitted.'
          : 'Assessment ended early and cannot be submitted.',
      });
    }

    if (assignment.status !== 'IN_PROGRESS') {
      return res.status(400).json({ error: 'This assessment is not in progress.' });
    }

    const activeQuestionId = String(assignment.activeQuestionId || '');
    const activeQuestionIndex = assignment.questions.findIndex(
      (question: QuestionAttemptLog) => String(question.questionId) === activeQuestionId
    );
    if (!activeQuestionId || activeQuestionIndex !== assignment.questions.length - 1) {
      return res.status(409).json({ error: 'The final question is not active. Resume the assessment to continue.' });
    }
    const activeQuestion = assignment.questions[activeQuestionIndex];
    const activeQuestionStartedAt = assignment.activeQuestionStartedAt
      ? new Date(assignment.activeQuestionStartedAt)
      : null;
    if (!activeQuestionStartedAt || !Number.isFinite(activeQuestionStartedAt.getTime())) {
      return res.status(409).json({ error: 'The final question timer is unavailable. Resume the assessment.' });
    }
    const activeQuestionTimeLimit = getQuestionTimeLimitSeconds(activeQuestion);
    const activeQuestionDeadline = assignment.activeQuestionDeadlineAt
      ? new Date(assignment.activeQuestionDeadlineAt)
      : null;
    if (
      (activeQuestionTimeLimit != null && !activeQuestionDeadline) ||
      (activeQuestionTimeLimit == null && activeQuestionDeadline)
    ) {
      return res.status(409).json({ error: 'The final question timer is inconsistent. Resume the assessment.' });
    }
    const finalQuestionExpired = Boolean(
      activeQuestionDeadline &&
      requestReceivedAt.getTime() >= activeQuestionDeadline.getTime()
    );

    // Validate the complete submission before changing the assignment in memory.
    const invalidSubmission = (message: string) => res.status(400).json({ error: message });
    if (!isPlainAnswerObject(req.body)) return invalidSubmission('Request body must be a JSON object.');
    const bodyKeys = Object.keys(req.body);
    if (bodyKeys.some((key) => key !== 'answers')) {
      return invalidSubmission('Request body contains unexpected properties.');
    }
    const answers = req.body.answers;
    if (!Array.isArray(answers)) return invalidSubmission('Answers must be an array.');
    if (answers.length > assignment.questions.length) {
      return invalidSubmission('Answer count cannot exceed the number of questions in this assessment.');
    }

    const questionById = new Map<string, QuestionAttemptLog>(assignment.questions.map((question: QuestionAttemptLog) => [question.questionId, question]));
    const seenQuestionIds = new Set<string>();
    const maxTextLength = MAX_STUDENT_ANSWER_TEXT;
    const maxTimeTakenSeconds = 86_400;
    const submittedAnswers: Array<{
      questionId: string;
      answer: StudentAnswerValue;
      timeTakenSeconds?: number;
      writtenExplanation?: string;
    }> = [];

    for (const [index, rawItem] of answers.entries()) {
      if (!isPlainAnswerObject(rawItem)) return invalidSubmission(`Answer at index ${index} must be an object.`);
      const allowedKeys = new Set(['questionId', 'answer', 'timeTakenSeconds', 'writtenExplanation']);
      if (Object.keys(rawItem).some((key) => !allowedKeys.has(key))) {
        return invalidSubmission(`Answer at index ${index} contains unexpected properties.`);
      }
      const { questionId, answer, timeTakenSeconds, writtenExplanation } = rawItem;
      if (!Object.prototype.hasOwnProperty.call(rawItem, 'answer')) {
        return invalidSubmission(`Answer at index ${index} is missing the answer field.`);
      }
      if (typeof questionId !== 'string' || questionId.trim().length === 0 || questionId.length > 200) {
        return invalidSubmission(`Answer at index ${index} has an invalid questionId.`);
      }
      if (seenQuestionIds.has(questionId)) return invalidSubmission(`Duplicate questionId: ${questionId}.`);
      seenQuestionIds.add(questionId);
      const question = questionById.get(questionId);
      if (!question) return invalidSubmission(`Question ${questionId} does not belong to this assessment.`);

      if (
        timeTakenSeconds !== undefined &&
        (typeof timeTakenSeconds !== 'number' || !Number.isFinite(timeTakenSeconds) || timeTakenSeconds < 0 || timeTakenSeconds > maxTimeTakenSeconds)
      ) {
        return invalidSubmission(`Answer at index ${index} has an invalid timeTakenSeconds value.`);
      }
      if (writtenExplanation !== undefined && (typeof writtenExplanation !== 'string' || writtenExplanation.length > maxTextLength)) {
        return invalidSubmission(`Answer at index ${index} has an invalid or oversized writtenExplanation.`);
      }

      const answerError = validateStudentAnswerValue(question, answer, 'submit');
      if (answerError) return invalidSubmission(`Answer at index ${index}: ${answerError}`);

      submittedAnswers.push({
        questionId,
        answer: answer as StudentAnswerValue,
        timeTakenSeconds: timeTakenSeconds as number | undefined,
        writtenExplanation: writtenExplanation as string | undefined,
      });
    }

    // Preserve previously accepted answers so they cannot be altered on final submit.
    for (const ansItem of submittedAnswers) {
      const qIdx = assignment.questions.findIndex((q: QuestionAttemptLog) => q.questionId === ansItem.questionId);
      if (qIdx !== -1) {
        const qItem: QuestionAttemptLog = assignment.questions[qIdx];
        const alreadyAnswered = qItem.studentAnswer !== undefined && qItem.studentAnswer !== null;
        const isActiveFinalQuestion = qItem.questionId === activeQuestionId;
        const answerToUse = alreadyAnswered
          ? qItem.studentAnswer
          : isActiveFinalQuestion
            ? (finalQuestionExpired ? null : ansItem.answer)
            : (qItem.studentAnswer ?? null);
        const elapsedSeconds = Math.max(
          1,
          Math.ceil((requestReceivedAt.getTime() - activeQuestionStartedAt.getTime()) / 1000)
        );
        const activeQuestionTimeTaken = activeQuestionTimeLimit == null
          ? elapsedSeconds
          : Math.min(activeQuestionTimeLimit, elapsedSeconds);
        const timeToUse = alreadyAnswered
          ? qItem.timeTakenSeconds
          : isActiveFinalQuestion
            ? activeQuestionTimeTaken
            : Math.max(0, Number(qItem.timeTakenSeconds) || 0);

        const hasCorrectAnswer = hasAutomaticallyScorableAnswer(qItem);
        const isCorrect = evaluateQuestionCorrectness(qItem, answerToUse);
        const hasPoints = qItem.points != null && !isNaN(Number(qItem.points)) && Number(qItem.points) > 0;
        const pointsEarned = (hasCorrectAnswer && isCorrect && hasPoints) ? Number(qItem.points) : 0;
        const explanationToUse = isActiveFinalQuestion && finalQuestionExpired
          ? (qItem.writtenExplanation || '')
          : (ansItem.writtenExplanation !== undefined && ansItem.writtenExplanation !== null)
            ? String(ansItem.writtenExplanation)
            : (qItem.writtenExplanation || '');

        assignment.questions[qIdx].studentAnswer = answerToUse;
        assignment.questions[qIdx].writtenExplanation = explanationToUse;
        assignment.questions[qIdx].isCorrect = hasCorrectAnswer ? (isCorrect ?? false) : false;
        assignment.questions[qIdx].timeTakenSeconds = timeToUse;
        assignment.questions[qIdx].earnedPoints = pointsEarned;
      }
    }

    const activeFinalAnswerWasProvided = submittedAnswers.some(
      (submitted) => submitted.questionId === activeQuestionId
    );
    if (!activeFinalAnswerWasProvided) {
      const finalQuestion = assignment.questions[activeQuestionIndex] as QuestionAttemptLog;
      if (finalQuestion.studentAnswer === undefined || finalQuestion.studentAnswer === null) {
        const elapsedSeconds = Math.max(
          1,
          Math.ceil((requestReceivedAt.getTime() - activeQuestionStartedAt.getTime()) / 1000)
        );
        finalQuestion.studentAnswer = null;
        finalQuestion.writtenExplanation = finalQuestion.writtenExplanation || '';
        finalQuestion.timeTakenSeconds = activeQuestionTimeLimit == null
          ? elapsedSeconds
          : Math.min(activeQuestionTimeLimit, elapsedSeconds);
        finalQuestion.isCorrect = false;
        finalQuestion.earnedPoints = 0;
      }
    }

    const { earnedPointsTotal, correctCount, wrongCount, totalTime,
      scoreOutOf100: finalScore } = aggregateAssessmentScore(assignment.questions);

    const completedAt = new Date();
    const completionHistory = formatCompletionHistory(completedAt);
    // Finding 1 Fix: Check whether THIS specific student was previously incomplete before completing
    const wasPreviouslyIncomplete = assignment.status === 'INCOMPLETE' || assignment.status === 'LOCKED_INCOMPLETE';

    const submitTimerMatch = activeQuestionDeadline
      ? finalQuestionExpired
        ? { activeQuestionDeadlineAt: { $lte: requestReceivedAt } }
        : { activeQuestionDeadlineAt: { $gt: requestReceivedAt } }
      : { activeQuestionDeadlineAt: null };
    if (evaluateAssessmentSchedule(pubTest, getServerAuthoritativeNow()).expiredForActions) {
      return res.status(400).json({ error: 'Assessment has expired and will be automatically submitted.' });
    }
    const completedAssignment = await finalizeCompletedAssignmentWithHistory(
      {
        _id: assignmentId,
        studentId,
        status: 'IN_PROGRESS',
        activeQuestionId,
        timerVersion: Number(assignment.timerVersion) || 0,
        ...submitTimerMatch,
        ...(scheduleState.endAt ? { $expr: { $lt: ['$$NOW', scheduleState.endAt] } } : {}),
      },
      {
        $set: {
          questions: assignment.questions,
          status: 'COMPLETED',
          completedAt,
          activeQuestionId: null,
          activeQuestionStartedAt: null,
          activeQuestionDeadlineAt: null,
          totalPointsEarned: earnedPointsTotal,
          correctCount,
          wrongCount,
          totalTimeTakenSeconds: totalTime,
          scoreOutOf100: finalScore,
        },
        $inc: { timerVersion: 1 },
      },
      { publishId: assignment.publishedTestId, studentId },
      {
        status: 'COMPLETED',
        scoreOutOf100: finalScore,
        ...completionHistory,
        exitType: null,
      },
      { publishId: assignment.publishedTestId },
      {
        $inc: {
          completedCount: 1,
          ...(wasPreviouslyIncomplete ? { incompleteCount: -1 } : {}),
        },
      },
    );
    if (!completedAssignment) {
      return res.status(409).json({ error: 'The assessment changed in another session. Refresh to see its latest status.' });
    }

    return res.json({
      status: 'COMPLETED',
      scoreOutOf100: finalScore,
      totalPointsEarned: earnedPointsTotal,
      correctCount,
      wrongCount,
      totalTimeTakenSeconds: totalTime,
    });
  } catch (err: any) {
    return next(internalHttpError('Unable to submit test. Please try again.', 'ASSESSMENT_SUBMIT_FAILED', err));
  }
});

  return router;
}
