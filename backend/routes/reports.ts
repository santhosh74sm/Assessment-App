import express from 'express';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import {
  UserModel,
  QuestionGroupModel,
  QuestionModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
  PublishHistoryModel,
} from '../../database/models.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import { internalHttpError } from '../errors/httpError.ts';
import { hasAutomaticallyScorableAnswer } from '../services/questionScoring.ts';
import { serializeStudentQuestion } from '../services/studentQuestionSerializer.ts';
import type { QuestionAttemptLog, User } from '../types.ts';
import { updateStudentStatus } from '../services/publishHistoryStudents.ts';

interface ReportsRouteHelpers {
  parseJson1MiB: express.RequestHandler;
  parseStudentListPagination: (
    rawPage: unknown,
    rawPageSize: unknown,
    res: express.Response,
  ) => { page: number; pageSize: number; offset: number } | null;
  escapeRegExp: (value: string) => string;
  formatDocs: <T = any>(docs: unknown) => T[];
}

// Preserve decimal strings accepted by the API without coercing blanks, booleans or arrays.
function scoringNumber(value: unknown): number | null {
  if (typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    value = Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function calculateReviewedTotals(questions: readonly QuestionAttemptLog[]) {
  let earnedPointsTotal = 0;
  let possiblePointsTotal = 0;
  let correctCount = 0;
  let wrongCount = 0;
  for (const q of questions) {
    const maximum = scoringNumber(q.points);
    const automatic = hasAutomaticallyScorableAnswer(q);
    if (maximum === null || maximum <= 0) {
      // Automatic grading counts keyed questions even when they carry no points.
      if (automatic) q.isCorrect ? correctCount++ : wrongCount++;
      continue;
    }
    const manual = q.assessorScore != null;
    if (!manual && !automatic) continue;
    const earned = manual
      ? scoringNumber(q.assessorScore)
      : q.isCorrect ? scoringNumber(q.earnedPoints ?? maximum) : 0;
    if (earned === null || earned < 0 || earned > maximum) return null;
    possiblePointsTotal += maximum;
    earnedPointsTotal += earned;
    if (manual ? earned > 0 : q.isCorrect) correctCount++;
    else wrongCount++;
  }
  if (!Number.isFinite(possiblePointsTotal) || !Number.isFinite(earnedPointsTotal)) return null;
  const finalScore = possiblePointsTotal > 0 ? Math.round((earnedPointsTotal / possiblePointsTotal) * 100) : 0;
  return { earnedPointsTotal, correctCount, wrongCount, finalScore };
}

export async function persistAssignmentScoreAndStatus(
  assignment: any,
  scoreOutOf100: number,
  startSession: () => Promise<mongoose.ClientSession> = () => mongoose.startSession(),
  updateStatus: typeof updateStudentStatus = updateStudentStatus,
): Promise<void> {
  const session = await startSession();
  try {
    await session.withTransaction(async () => {
      await assignment.save({ session });
      await updateStatus(
        { publishId: assignment.publishedTestId, studentId: assignment.studentId },
        { scoreOutOf100 },
        session,
      );
    }, { readConcern: { level: 'local' }, writeConcern: { w: 'majority' } });
  } finally {
    await session.endSession();
  }
}

export function createReportsRouter({
  parseJson1MiB,
  parseStudentListPagination,
  escapeRegExp,
  formatDocs,
}: ReportsRouteHelpers) {
  const router = express.Router();
// ==========================================
// 8. REPORTS & STUDENT TEST TIMELINE
// ==========================================

// Get unique classes for a school from actual student records in MongoDB Atlas
router.get('/reports/schools/:schoolId/classes', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { schoolId } = req.params;
    const rawClasses = await UserModel.distinct('className', {
      role: 'student',
      schoolId,
    });

    const cleanClasses = Array.from(
      new Set(
        rawClasses
          .filter((c: any) => typeof c === 'string' && c.trim().length > 0)
          .map((c: string) => c.trim())
      )
    ).sort((a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

    return res.json({ classes: cleanClasses });
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch classes for school', 'REPORT_CLASSES_FAILED', err));
  }
});

// Get unique sections for a school and class from actual student records in MongoDB Atlas
router.get('/reports/schools/:schoolId/sections', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { schoolId } = req.params;
    const { className } = req.query as { className?: string };

    const query: any = {
      role: 'student',
      schoolId,
    };

    if (className && className.trim()) {
      query.className = { $regex: new RegExp(`^${escapeRegExp(className.trim())}$`, 'i') };
    }

    const rawSections = await UserModel.distinct('section', query);

    const cleanSections = Array.from(
      new Set(
        rawSections
          .filter((s: any) => typeof s === 'string' && s.trim().length > 0)
          .map((s: string) => s.trim().toUpperCase())
      )
    ).sort((a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

    return res.json({ sections: cleanSections });
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch sections for school and class', 'REPORT_SECTIONS_FAILED', err));
  }
});

// Super Admin Student Reports List (School -> Class -> Section -> Search)
router.get('/reports/schools/:schoolId/students', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const pagination = parseStudentListPagination(req.query.page, req.query.pageSize, res);
    if (!pagination) return;
    const { page, pageSize, offset } = pagination;
    const { schoolId } = req.params;
    const { className, section, search } = req.query as { className?: string; section?: string; search?: string };

    const query: any = { role: 'student', schoolId };

    if (className && className.trim()) {
      query.className = { $regex: new RegExp(`^${escapeRegExp(className.trim())}$`, 'i') };
    }
    if (section && section.trim()) {
      query.section = { $regex: new RegExp(`^${escapeRegExp(section.trim())}$`, 'i') };
    }
    if (search && search.trim()) {
      const escapedQ = escapeRegExp(search.trim());
      query.$or = [
        { studentName: { $regex: escapedQ, $options: 'i' } },
        { schoolAdmissionNumber: { $regex: escapedQ, $options: 'i' } },
        { uniqueStudentId: { $regex: escapedQ, $options: 'i' } },
        { username: { $regex: escapedQ, $options: 'i' } },
      ];
    }

    const [students, total] = await Promise.all([
      UserModel.find(query, { passwordHash: 0 }).sort({ studentName: 1, _id: 1 }).skip(offset).limit(pageSize),
      UserModel.countDocuments(query),
    ]);
    return res.json({ students: formatDocs<User>(students), pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch student reports list', 'STUDENT_REPORT_LIST_FAILED', err));
  }
});

// Helper to format date and time as DD-MM-YYYY | hh:mm A
function formatAssessmentDateTime(dateVal?: Date | string | null): string {
  if (!dateVal) return '—';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = pad(d.getDate());
  const month = pad(d.getMonth() + 1);
  const year = d.getFullYear();
  let hours = d.getHours();
  const minutes = pad(d.getMinutes());
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  hours = hours ? hours : 12;
  const hoursStr = pad(hours);
  return `${day}-${month}-${year} | ${hoursStr}:${minutes} ${ampm}`;
}

// Student Individual Report & Timeline
router.get('/reports/students/:studentId', authenticate, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { studentId } = req.params;

    const isMongoId = mongoose.Types.ObjectId.isValid(studentId);
    const student = await UserModel.findOne({
      $or: [
        { uniqueStudentId: studentId },
        { username: studentId },
        ...(isMongoId ? [{ _id: studentId }] : []),
      ],
    });

    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    // Student can only access their own report
    if (req.user!.role === 'student') {
      const isSelf = req.user!.studentId === student.uniqueStudentId || req.user!.username === student.username || req.user!.userId === student._id.toString();
      if (!isSelf) {
        return res.status(403).json({ error: 'Access forbidden: You can only view your own report' });
      }
    }

    // Finding 2 Fix: Enforce strict school tenant isolation for School Admins
    if (req.user!.role === 'school_admin' && student.schoolId !== req.user!.schoolId) {
      return res.status(403).json({ error: 'Access forbidden: You can only view reports for students in your own school' });
    }

    const targetStudentId = student?.uniqueStudentId || studentId;
    const assignments = await StudentTestAssignmentModel.find({
      $or: [
        { studentId: targetStudentId },
        { studentId },
      ],
    });

    // Sort assignments chronologically (oldest attempt first = Assessment - 1, then Assessment - 2, etc.)
    const sortedAssignments = [...assignments].sort((a, b) => {
      const timeA = new Date(a.createdAt || a.startedAt || a.completedAt || 0).getTime();
      const timeB = new Date(b.createdAt || b.startedAt || b.completedAt || 0).getTime();
      return timeA - timeB;
    });

    // Fetch published tests and publish histories to get exact assessment name, mode, and published timestamp
    const publishIds = Array.from(new Set(sortedAssignments.map((a) => a.publishedTestId).filter(Boolean)));
    const publishedTests = await PublishedTestModel.find({ _id: { $in: publishIds } }).lean();
    const pubMap = new Map<string, any>(publishedTests.map((pt: any) => [pt._id.toString(), pt]));
    const publishHistories = await PublishHistoryModel.find({ publishId: { $in: publishIds } }, { studentsStatus: 0 }).lean();
    const histMap = new Map<string, any>(publishHistories.map((ph: any) => [ph.publishId, ph]));

    // Fetch only needed questions and groups for this student's attempts
    const neededQuestionIds = Array.from(
      new Set(
        sortedAssignments.flatMap((a) => (a.questions || []).map((q: any) => q.questionId).filter(Boolean))
      )
    );
    const relevantQuestions = neededQuestionIds.length > 0
      ? await QuestionModel.find({ _id: { $in: neededQuestionIds } }).lean()
      : [];
    const qMap = new Map<string, any>(relevantQuestions.map((q: any) => [q._id.toString(), q]));

    const neededGroupIds = Array.from(
      new Set(
        [
          ...relevantQuestions.map((q: any) => q.groupId),
          ...sortedAssignments.flatMap((a) => (a.questions || []).map((q: any) => q.groupId)),
        ].filter(Boolean)
      )
    );
    const relevantGroups = neededGroupIds.length > 0
      ? await QuestionGroupModel.find({ _id: { $in: neededGroupIds } }).lean()
      : [];
    const gMap = new Map<string, any>(relevantGroups.map((g: any) => [g._id.toString(), g]));

    // Timeline entries
    const timeline = sortedAssignments.map((a, idx) => {
      const assessmentNumber = idx + 1;
      const assessmentTitle = `Assessment - ${assessmentNumber}`;
      const effectiveDateObj =
        a.status === 'COMPLETED'
          ? a.completedAt || a.updatedAt || a.startedAt || a.createdAt
          : a.lockedAt || a.startedAt || a.updatedAt || a.createdAt;

      const formattedDate = formatAssessmentDateTime(effectiveDateObj);

      const pubTest = pubMap.get(a.publishedTestId);
      const hist = histMap.get(a.publishedTestId);
      const assessmentName = pubTest?.publishName || hist?.publishName || a.publishName || assessmentTitle;
      const publishMode = pubTest?.publishMode || hist?.publishMode || 'Selected Questions';
      const publishedCreatedAt = pubTest?.createdAt || hist?.createdAt || pubTest?.publishedAt || hist?.publishedAt || a.createdAt;

      return {
        assignmentId: a._id.toString(),
        publishedTestId: a.publishedTestId,
        studentId: a.studentId,
        studentName: student?.studentName || a.studentName,
        schoolAdmissionNumber: student?.schoolAdmissionNumber || a.schoolAdmissionNumber || '',
        assessmentNumber,
        assessmentTitle,
        testName: assessmentTitle,
        assessmentName,
        publishName: assessmentName,
        publishMode,
        publishedCreatedAt: publishedCreatedAt ? new Date(publishedCreatedAt).toISOString() : null,
        originalPublishName: a.publishName,
        status: a.status,
        exitType: (a.status === 'COMPLETED' || a.status === 'NOT_STARTED') ? null : (a.exitType === 'EXIT' || a.exitType === 'LOGOUT' ? a.exitType : null),
        completedAt: a.completedAt,
        startedAt: a.startedAt,
        lockedAt: a.lockedAt,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        date: formattedDate,
        formattedDateTime: formattedDate,
        scoreOutOf100: a.scoreOutOf100,
        totalPointsEarned: a.totalPointsEarned,
        correctCount: a.correctCount,
        wrongCount: a.wrongCount,
        totalTimeTakenSeconds: a.totalTimeTakenSeconds,
        questions: (a.questions || []).map((q: any) => {
          if (a.status === 'COMPLETED') {
            // For a COMPLETED assessment, preserve exactly the immutable historical snapshot used for that assessment.
            // Do NOT dynamically resolve the completed student's question from the current Question Bank.
            const isRanking = Boolean(
              q.isRanking ||
              q.isRankingQuestion ||
              String(q.questionType || '').toLowerCase() === 'ranking'
            );

            const reportQuestion = {
              ...q,
              questionId: q.questionId || q.id || q._id,
              groupName: q.groupName || 'General',
              difficulty: q.difficulty || 'Medium',
              isRanking,
              isRankingQuestion: isRanking,
              questionType: isRanking ? 'Ranking' : (q.questionType || (q.answerType === 'multiple' ? 'Multiple Selection' : 'Single Selection')),
              answerType: q.answerType || 'single',
              content: q.content || 'Question',
              points: q.points != null ? Number(q.points) : null,
              timeAllowedSeconds: q.timeAllowedSeconds != null ? Number(q.timeAllowedSeconds) : (q.timeSeconds != null ? Number(q.timeSeconds) : null),
              timeSeconds: q.timeAllowedSeconds != null ? Number(q.timeAllowedSeconds) : (q.timeSeconds != null ? Number(q.timeSeconds) : null),
              options: Array.isArray(q.options) ? q.options : [],
              correctAnswer: q.correctAnswer ?? null,
              correctAnswers: Array.isArray(q.correctAnswers)
                ? q.correctAnswers
                : (q.correctAnswer ? [String(q.correctAnswer)] : []),
              studentAnswer: q.studentAnswer !== undefined ? q.studentAnswer : null,
              isCorrect: Boolean(q.isCorrect),
              timeTakenSeconds: q.timeTakenSeconds != null ? Number(q.timeTakenSeconds) : 0,
              earnedPoints: q.earnedPoints != null ? Number(q.earnedPoints) : 0,
              assessorScore: q.assessorScore !== undefined ? q.assessorScore : (q.earnedPoints !== undefined ? q.earnedPoints : null),
              assessorNotes: q.assessorNotes || '',
              assessedBy: q.assessedBy || '',
              assessedAt: q.assessedAt || null,
              scoringGuide: q.scoringGuide || q.metadata?.scoringGuide,
              expectedResponse: q.expectedResponse || q.metadata?.expectedResponse,
              metadata: q.metadata || {},
              images: (Array.isArray(q.images) && q.images.length > 0) ? q.images : (q.questionId ? qMap.get(String(q.questionId))?.images : []) || [],
              imageLayout: q.imageLayout || (q.questionId ? qMap.get(String(q.questionId))?.imageLayout : 'auto') || 'auto',
              writtenExplanation: q.writtenExplanation !== undefined && q.writtenExplanation !== null ? String(q.writtenExplanation) : '',
              enableWrittenExplanation: q.enableWrittenExplanation !== undefined ? Boolean(q.enableWrittenExplanation) : Boolean(qMap.get(String(q.questionId))?.enableWrittenExplanation),
            };
            return req.user!.role === 'student'
              ? serializeStudentQuestion(reportQuestion)
              : reportQuestion;
          }

          // SEC-CRIT-02: For NOT_STARTED, IN_PROGRESS, or non-completed assessments,
          // NEVER expose correctAnswer or correctAnswers!
          const qCopy = { ...q };
          delete qCopy.correctAnswer;
          delete qCopy.correctAnswers;

          const fullQ = q.questionId ? qMap.get(String(q.questionId)) : null;
          const groupFromId = q.groupId ? gMap.get(String(q.groupId))?.name : (fullQ?.groupId ? gMap.get(String(fullQ.groupId))?.name : null);
          const isRanking = Boolean(
            qCopy.isRanking ||
            qCopy.isRankingQuestion ||
            fullQ?.isRanking ||
            fullQ?.isRankingQuestion ||
            String(qCopy.questionType || fullQ?.questionType || '').toLowerCase() === 'ranking'
          );

          const reportQuestion = {
            ...qCopy,
            questionId: q.questionId || q.id || q._id,
            groupName: q.groupName || groupFromId || fullQ?.groupName || 'General',
            difficulty: q.difficulty || fullQ?.difficulty || 'Medium',
            isRanking,
            isRankingQuestion: isRanking,
            questionType: isRanking ? 'Ranking' : (q.questionType || fullQ?.questionType || (q.answerType === 'multiple' ? 'Multiple Selection' : 'Single Selection')),
            answerType: q.answerType || fullQ?.answerType || 'single',
            content: q.content || fullQ?.content || 'Question',
            points: q.points != null ? q.points : (fullQ?.points != null ? fullQ.points : null),
            timeAllowedSeconds: q.timeAllowedSeconds != null ? q.timeAllowedSeconds : (fullQ?.timeSeconds != null ? fullQ.timeSeconds : null),
            timeSeconds: q.timeAllowedSeconds != null ? q.timeAllowedSeconds : (fullQ?.timeSeconds != null ? fullQ.timeSeconds : null),
            options: q.options || fullQ?.options || [],
            images: (Array.isArray(q.images) && q.images.length > 0) ? q.images : (fullQ?.images || []),
            imageLayout: q.imageLayout || fullQ?.imageLayout || 'auto',
            studentAnswer: q.studentAnswer !== undefined ? q.studentAnswer : null,
            isCorrect: false,
            earnedPoints: 0,
            timeTakenSeconds: q.timeTakenSeconds != null ? Number(q.timeTakenSeconds) : 0,
            scoringGuide: q.scoringGuide || fullQ?.scoringGuide || q.metadata?.scoringGuide || fullQ?.metadata?.scoringGuide,
            expectedResponse: q.expectedResponse || fullQ?.expectedResponse || q.metadata?.expectedResponse || fullQ?.metadata?.expectedResponse,
            writtenExplanation: q.writtenExplanation !== undefined && q.writtenExplanation !== null ? String(q.writtenExplanation) : (fullQ?.writtenExplanation || ''),
            enableWrittenExplanation: q.enableWrittenExplanation !== undefined ? Boolean(q.enableWrittenExplanation) : Boolean(fullQ?.enableWrittenExplanation),
          };
          return req.user!.role === 'student'
            ? serializeStudentQuestion(reportQuestion)
            : reportQuestion;
        }),
      };
    });

    return res.json({
      student: student ? {
        id: student._id.toString(),
        studentName: student.studentName,
        className: student.className,
        section: student.section,
        schoolAdmissionNumber: student.schoolAdmissionNumber,
        uniqueStudentId: student.uniqueStudentId,
        schoolName: student.schoolName,
      } : (sortedAssignments.length > 0 ? {
        id: targetStudentId,
        studentName: sortedAssignments[0].studentName || targetStudentId,
        className: sortedAssignments[0].className || '',
        section: sortedAssignments[0].section || '',
        schoolAdmissionNumber: sortedAssignments[0].schoolAdmissionNumber || targetStudentId,
        uniqueStudentId: targetStudentId,
        schoolName: sortedAssignments[0].schoolName || '',
      } : null),
      timeline,
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch student report', 'STUDENT_REPORT_FAILED', err));
  }
});

// Assessor Manual Scoring and Notes
const requireAssessmentScorer: express.RequestHandler = (req, res, next) => {
  if (req.user?.role === 'student') {
    return res.status(403).json({ error: 'Students cannot score assessments.' });
  }
  next();
};

router.put(
  '/assessments/:assignmentId/questions/:questionId/score',
  authenticate,
  requireAssessmentScorer,
  parseJson1MiB,
  async (req: Request, res: Response, next: express.NextFunction) => {
    try {
      const { assignmentId, questionId } = req.params;
      const { score, notes } = req.body ?? {};

      if (req.user!.role === 'student') {
        return res.status(403).json({ error: 'Students cannot score assessments.' });
      }

      const parsedScore = scoringNumber(score);
      if (parsedScore === null || parsedScore < 0) {
        return res.status(400).json({ error: 'A valid non-negative score number is required.' });
      }

      const assignment = await StudentTestAssignmentModel.findById(assignmentId);
      if (!assignment) {
        return res.status(404).json({ error: 'Assessment not found.' });
      }

      // School tenant isolation: school_admin can only score students in their own school
      if (req.user!.role === 'school_admin' && assignment.schoolId !== req.user!.schoolId) {
        return res.status(403).json({ error: 'Access forbidden: You can only score assessments in your own school.' });
      }

      const qIdx = assignment.questions.findIndex(
        (q: QuestionAttemptLog) => String(q.questionId || q.id || q._id) === String(questionId)
      );
      if (qIdx === -1) {
        return res.status(404).json({ error: 'Question not found in this assessment.' });
      }

      const qItem: QuestionAttemptLog = assignment.questions[qIdx];
      const maxPts = scoringNumber(qItem.points);
      if (maxPts === null || maxPts <= 0) {
        return res.status(400).json({ error: 'Manual scoring requires positive, finite maximum points.' });
      }
      if (parsedScore > maxPts) {
        return res.status(400).json({ error: `Score cannot exceed the question's maximum points (${maxPts} pts).` });
      }

      const totals = calculateReviewedTotals(assignment.questions.map((q: QuestionAttemptLog, index: number) =>
        index === qIdx ? { ...q, assessorScore: parsedScore } : q
      ));
      if (!totals) {
        return res.status(409).json({ error: 'Existing marks are inconsistent with the assessment maximums.' });
      }
      const { earnedPointsTotal, correctCount, wrongCount, finalScore } = totals;

      // Update question score and notes
      qItem.assessorScore = parsedScore;
      qItem.earnedPoints = parsedScore;
      qItem.assessorNotes = typeof notes === 'string' ? notes.trim() : (notes || '');
      qItem.assessedBy = req.user!.username || 'Assessor';
      qItem.assessedAt = new Date().toISOString();
      qItem.isCorrect = parsedScore > 0;

      assignment.totalPointsEarned = earnedPointsTotal;
      assignment.correctCount = correctCount;
      assignment.wrongCount = wrongCount;
      assignment.scoreOutOf100 = finalScore;
      assignment.markModified('questions');
      await persistAssignmentScoreAndStatus(assignment, finalScore);

      return res.json({
        success: true,
        message: 'Score and notes saved successfully.',
        assignmentId: assignment._id.toString(),
        questionId,
        assessorScore: parsedScore,
        assessorNotes: qItem.assessorNotes,
        totalPointsEarned: earnedPointsTotal,
        scoreOutOf100: finalScore,
        question: qItem,
      });
    } catch (err: any) {
      return next(internalHttpError('Failed to save score and notes.', 'ASSESSOR_SCORE_SAVE_FAILED', err));
    }
  }
);
  return router;
}
