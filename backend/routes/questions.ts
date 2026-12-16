import express from 'express';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import ExcelJS from 'exceljs';
import {
  UserModel,
  SchoolModel,
  QuestionGroupModel,
  QuestionModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
  PublishHistoryModel,
} from '../../database/models.ts';
import { HttpError, internalHttpError } from '../errors/httpError.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import { s3Service } from '../services/s3Service.ts';
import { hasAutomaticallyScorableAnswer } from '../services/questionScoring.ts';
import { serializeQuestionForRole } from '../services/studentQuestionSerializer.ts';
import type { Question, QuestionAttemptLog, ScorableQuestionLike, StudentAnswerValue } from '../types.ts';

function isExpectedImageValidationError(error: unknown): error is Error {
  return error instanceof Error && /^(Image file is empty|Image file size|Unsupported image type|Unsupported image content|The uploaded file|The declared image type|The filename extension)/.test(error.message);
}

// Helpers for Single / Multiple selection answer parsing and evaluation
function parseMultipleCorrectAnswers(raw: unknown, options?: string[] | string): string[] {
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof raw !== 'string') {
    return raw != null ? [String(raw).trim()] : [];
  }
  const str = raw.trim();
  if (!str) return [];

  const optsArray = Array.isArray(options)
    ? options
    : typeof options === 'string'
    ? (options as string).split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  if (optsArray.length > 0) {
    if (optsArray.some((opt) => opt.toLowerCase() === str.toLowerCase())) {
      return [str];
    }
  }

  if (str.includes(',')) {
    return str.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (str.includes('+')) {
    return str.split('+').map((s) => s.trim()).filter(Boolean);
  }

  return [str];
}

function normalizeToOptionValue(val: string, options?: string[]): string {
  const trimmed = val.trim();
  const optsArray = Array.isArray(options)
    ? options
    : typeof options === 'string'
    ? (options as string).split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  if (optsArray.length === 0) return trimmed.toLowerCase();

  const directMatch = optsArray.find((o) => o.trim().toLowerCase() === trimmed.toLowerCase());
  if (directMatch) return directMatch.trim().toLowerCase();

  if (/^[A-Za-z]$/.test(trimmed)) {
    const letterIdx = trimmed.toUpperCase().charCodeAt(0) - 65;
    if (letterIdx >= 0 && letterIdx < optsArray.length) {
      return optsArray[letterIdx].trim().toLowerCase();
    }
  }

  if (/^\d+$/.test(trimmed)) {
    const numIdx = Number(trimmed) - 1;
    if (numIdx >= 0 && numIdx < optsArray.length) {
      return optsArray[numIdx].trim().toLowerCase();
    }
  }

  return trimmed.toLowerCase();
}

function validMultipleAnswers(single: unknown, list: unknown, options: string[] = []): string[] | null {
  if (list !== undefined && !Array.isArray(list)) return null;
  const choices = new Set(options.map(option => option.trim().toLowerCase()));
  let answers: string[] | null = null;
  let key: Set<string> | undefined;
  for (const raw of [single, list]) {
    if (raw === undefined) continue;
    if (Array.isArray(raw)) {
      if (raw.some(value => typeof value !== 'string' || !value.trim())) return null;
    } else if (typeof raw !== 'string') return null;
    else if (!choices.has(raw.trim().toLowerCase()) &&
      raw.split(raw.includes(',') ? ',' : '+').some(part => !part.trim())) return null;
    const values = parseMultipleCorrectAnswers(raw, options);
    const normalized = new Set(values.map(value => normalizeToOptionValue(value, options)));
    if (!values.length || normalized.size !== values.length ||
        [...normalized].some(value => !choices.has(value))) return null;
    if (key && (key.size !== normalized.size || [...key].some(value => !normalized.has(value)))) return null;
    key = normalized;
    answers = values;
  }
  return answers;
}

export function evaluateQuestionCorrectness(
  qItem: ScorableQuestionLike,
  studentAnswer: StudentAnswerValue
): boolean | undefined {
  const hasCorrectAnswer = hasAutomaticallyScorableAnswer(qItem);

  if (!hasCorrectAnswer) return undefined;

  if (studentAnswer === undefined || studentAnswer === null || (typeof studentAnswer === 'string' && studentAnswer.trim() === '')) {
    return false;
  }
  if (Array.isArray(studentAnswer) && studentAnswer.length === 0) {
    return false;
  }

  const isRanking = Boolean(
    qItem.isRanking ||
    qItem.isRankingQuestion ||
    String(qItem.questionType || '').toLowerCase() === 'ranking'
  );

  if (isRanking) {
    const expected =
      qItem.correctAnswer ??
      qItem.metadata?.expectedOrder ??
      qItem.metadata?.expectedResponse ??
      qItem.expectedResponse;

    if (!expected) return undefined;

    let studentOrder: string[] = [];
    if (Array.isArray(studentAnswer)) {
      studentOrder = studentAnswer.map((item: unknown) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const obj = item as { text?: unknown; id?: unknown };
          return String(obj.text || obj.id || '').trim();
        }
        return String(item || '').trim();
      }).filter(Boolean);
    } else if (typeof studentAnswer === 'string') {
      studentOrder = studentAnswer.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    let expectedOrder: string[] = [];
    if (Array.isArray(expected)) {
      expectedOrder = expected.map((item: unknown) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const obj = item as { text?: unknown; id?: unknown };
          return String(obj.text || obj.id || '').trim();
        }
        return String(item || '').trim();
      }).filter(Boolean);
    } else if (typeof expected === 'string') {
      expectedOrder = expected.split(',').map((s: string) => s.trim()).filter(Boolean);
    }

    if (studentOrder.length === 0 || expectedOrder.length === 0 || studentOrder.length !== expectedOrder.length) {
      return false;
    }

    return studentOrder.every((stmt, idx) => stmt.toLowerCase() === expectedOrder[idx].toLowerCase());
  }

  const isMultiple = (qItem.answerType || 'single') === 'multiple';
  const options = Array.isArray(qItem.options) ? qItem.options : [];

  if (isMultiple) {
    let studentItems: string[] = [];
    if (Array.isArray(studentAnswer)) {
      studentItems = studentAnswer.map((s: unknown) => String(s).trim()).filter(Boolean);
    } else if (typeof studentAnswer === 'string') {
      studentItems = studentAnswer.split(',').map((s: string) => s.trim()).filter(Boolean);
    } else {
      studentItems = [String(studentAnswer).trim()].filter(Boolean);
    }

    let expectedItems: string[] = [];
    if (Array.isArray(qItem.correctAnswers) && qItem.correctAnswers.length > 0) {
      expectedItems = qItem.correctAnswers.map((s: unknown) => String(s).trim()).filter(Boolean);
    } else if (Array.isArray(qItem.correctAnswer) && qItem.correctAnswer.length > 0) {
      expectedItems = qItem.correctAnswer.map((s: unknown) => String(s).trim()).filter(Boolean);
    } else if (typeof qItem.correctAnswer === 'string' && qItem.correctAnswer.trim()) {
      expectedItems = parseMultipleCorrectAnswers(qItem.correctAnswer, options);
    } else if (qItem.correctAnswer != null) {
      expectedItems = [String(qItem.correctAnswer).trim()];
    }

    if (studentItems.length === 0 || expectedItems.length === 0) {
      return false;
    }

    const studentNormalizedSet = new Set(studentItems.map((item) => normalizeToOptionValue(item, options)));
    const expectedNormalizedSet = new Set(expectedItems.map((item) => normalizeToOptionValue(item, options)));

    if (studentNormalizedSet.size !== expectedNormalizedSet.size) {
      return false;
    }

    for (const item of studentNormalizedSet) {
      if (!expectedNormalizedSet.has(item)) {
        return false;
      }
    }

    return true;
  }

  // Single Selection
  const expected = qItem.correctAnswer;
  if (typeof expected === 'string' && typeof studentAnswer === 'string') {
    return normalizeToOptionValue(expected, options) === normalizeToOptionValue(studentAnswer, options);
  }
  if (typeof expected === 'number' && !isNaN(Number(studentAnswer))) {
    return Number(expected) === Number(studentAnswer);
  }
  return JSON.stringify(expected) === JSON.stringify(studentAnswer);
}

interface QuestionsRouteHelpers {
  parseJson1MiB: express.RequestHandler;
  parseStudentListPagination: (
    rawPage: unknown,
    rawPageSize: unknown,
    res: express.Response,
  ) => { page: number; pageSize: number; offset: number } | null;
  escapeRegExp: (value: string) => string;
  formatDoc: <T = any>(doc: unknown) => T;
  formatDocs: <T = any>(docs: unknown) => T[];
  handleSingleImageUpload: express.RequestHandler;
  handleMultipleImagesUpload: express.RequestHandler;
  handleExcelUpload: express.RequestHandler;
}

export function createQuestionsRouter({
  parseJson1MiB,
  parseStudentListPagination,
  escapeRegExp,
  formatDoc,
  formatDocs,
  handleSingleImageUpload,
  handleMultipleImagesUpload,
  handleExcelUpload,
}: QuestionsRouteHelpers) {
  const router = express.Router();
// ==========================================
// 4. QUESTION GROUPS & QUESTION BANK
// ==========================================

// Create Question Group
router.post('/question-groups', authenticate, requireRole('super_admin'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { name, description } = req.body;
    if (!name) return res.status(400).json({ error: 'Group name is required' });

    const cleanName = name.trim();
    const existing = await QuestionGroupModel.findOne({
      name: { $regex: new RegExp(`^${escapeRegExp(cleanName)}$`, 'i') },
    });
    if (existing) {
      return res.status(400).json({ error: `Question Group '${cleanName}' already exists.` });
    }

    const newGroup = await QuestionGroupModel.create({
      name: cleanName,
      description: description?.trim() || '',
    });

    return res.status(201).json(formatDoc(newGroup));
  } catch (err: any) {
    return next(internalHttpError('Failed to create question group', 'QUESTION_GROUP_CREATE_FAILED', err));
  }
});

// List Question Groups (With Question Counts & Difficulty Breakdown)
// AUD-HIGH-01: Restricted to Super Admin to prevent Question Bank and answer key disclosure
router.get('/question-groups', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const groups = await QuestionGroupModel.find().sort({ createdAt: 1 });
    const questionCounts = await QuestionModel.aggregate([
      {
        $project: {
          groupId: {
            $trim: {
              input: { $convert: { input: '$groupId', to: 'string', onNull: '', onError: '' } },
            },
          },
          groupName: {
            $toLower: {
              $trim: {
                input: { $convert: { input: '$groupName', to: 'string', onNull: '', onError: '' } },
              },
            },
          },
          difficulty: {
            $toLower: {
              $trim: {
                input: { $convert: { input: '$difficulty', to: 'string', onNull: '', onError: '' } },
              },
            },
          },
        },
      },
      {
        $group: {
          _id: { groupId: '$groupId', groupName: '$groupName', difficulty: '$difficulty' },
          count: { $sum: 1 },
        },
      },
    ]);

    const withCounts = groups.map((g) => {
      const gIdStr = g._id.toString();
      const gNameLower = (g.name || '').trim().toLowerCase();
      const groupCounts = questionCounts.filter((entry: any) =>
        entry._id.groupId === gIdStr || (entry._id.groupName && entry._id.groupName === gNameLower)
      );
      const countForDifficulty = (difficulty: string) => groupCounts
        .filter((entry: any) => entry._id.difficulty === difficulty)
        .reduce((total: number, entry: any) => total + entry.count, 0);
      const easyCount = countForDifficulty('easy');
      const mediumCount = countForDifficulty('medium');
      const hardCount = countForDifficulty('hard');
      const questionCount = groupCounts.reduce((total: number, entry: any) => total + entry.count, 0);

      return {
        id: gIdStr,
        _id: gIdStr,
        name: g.name,
        description: g.description,
        createdAt: g.createdAt,
        questionCount,
        easyCount,
        mediumCount,
        hardCount,
        breakdown: {
          Easy: { count: easyCount, questions: [] },
          Medium: { count: mediumCount, questions: [] },
          Hard: { count: hardCount, questions: [] },
        },
      };
    });

    return res.json(withCounts);
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch question groups', 'QUESTION_GROUP_LIST_FAILED', err));
  }
});

// Update Question Group Name (Super Admin Only)
// Allows editing ONLY the Question Group Name.
// Keeps stable Question Group ID, description, questions, difficulty unchanged.
// Synchronizes the new group name globally: live questions, published tests snapshots,
// publish history records, and student assessment question records.
router.put('/question-groups/:id', authenticate, requireRole('super_admin'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { id } = req.params;
    const { name } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Question Group Name is required' });
    }

    const cleanName = name.trim();

    let group = await QuestionGroupModel.findById(id);
    if (!group && mongoose.Types.ObjectId.isValid(id)) {
      group = await QuestionGroupModel.findById(new mongoose.Types.ObjectId(id));
    }

    if (!group) {
      return res.status(404).json({ error: 'Question Group not found' });
    }

    const oldName = group.name;
    const gIdStr = group._id.toString();

    // Check if another group already has this name (case-insensitive)
    const existing = await QuestionGroupModel.findOne({
      _id: { $ne: group._id },
      name: { $regex: new RegExp(`^${escapeRegExp(cleanName)}$`, 'i') },
    });
    if (existing) {
      return res.status(400).json({ error: `Another Question Group with name '${cleanName}' already exists.` });
    }

    // 1. Update group name ONLY - keep ID, description, questions, and other group data intact
    group.name = cleanName;
    await group.save();

    // 2. Identify all question IDs currently belonging to this group
    const groupQuestions = await QuestionModel.find({
      $or: [
        { groupId: gIdStr },
        { groupId: group.id },
        ...(mongoose.Types.ObjectId.isValid(gIdStr) ? [{ groupId: new mongoose.Types.ObjectId(gIdStr) }] : []),
        { groupName: oldName },
        { groupName: { $regex: new RegExp(`^${escapeRegExp(oldName)}$`, 'i') } },
      ],
    });
    const questionIdsInGroup = groupQuestions.map((q) => q._id.toString());

    // 3. Update groupName on live Question Bank records
    await QuestionModel.updateMany(
      {
        $or: [
          { groupId: gIdStr },
          { groupId: group.id },
          ...(mongoose.Types.ObjectId.isValid(gIdStr) ? [{ groupId: new mongoose.Types.ObjectId(gIdStr) }] : []),
          { groupName: oldName },
          { groupName: { $regex: new RegExp(`^${escapeRegExp(oldName)}$`, 'i') } },
        ],
      },
      {
        $set: { groupName: cleanName },
      }
    );

    // 4. Synchronize new groupName across PublishedTestModel snapshots
    const pubDocs = await PublishedTestModel.find({
      $or: [
        { 'questionsSnapshot.groupId': gIdStr },
        { 'questionsSnapshot.groupId': group.id },
        { 'questionsSnapshot.questionId': { $in: questionIdsInGroup } },
        { 'questionsSnapshot.id': { $in: questionIdsInGroup } },
        { 'questionsSnapshot.groupName': oldName },
        { 'questionsSnapshot.groupName': { $regex: new RegExp(`^${escapeRegExp(oldName)}$`, 'i') } },
      ],
    });
    for (const p of pubDocs) {
      let changed = false;
      if (Array.isArray(p.questionsSnapshot)) {
        for (const q of p.questionsSnapshot) {
          const isMatch =
            q.groupId === gIdStr ||
            q.groupId === group.id ||
            (q.questionId && questionIdsInGroup.includes(String(q.questionId))) ||
            (q.id && questionIdsInGroup.includes(String(q.id))) ||
            (q._id && questionIdsInGroup.includes(String(q._id))) ||
            q.groupName === oldName ||
            (q.groupName && q.groupName.trim().toLowerCase() === oldName.trim().toLowerCase());
          if (isMatch) {
            q.groupName = cleanName;
            changed = true;
          }
        }
      }
      if (changed) {
        await PublishedTestModel.findByIdAndUpdate(p._id, { $set: { questionsSnapshot: p.questionsSnapshot } });
      }
    }

    // 5. Synchronize new groupName across PublishHistoryModel snapshots
    const histDocs = await PublishHistoryModel.find({
      $or: [
        { 'questionsSnapshot.groupId': gIdStr },
        { 'questionsSnapshot.groupId': group.id },
        { 'questionsSnapshot.questionId': { $in: questionIdsInGroup } },
        { 'questionsSnapshot.id': { $in: questionIdsInGroup } },
        { 'questionsSnapshot.groupName': oldName },
        { 'questionsSnapshot.groupName': { $regex: new RegExp(`^${escapeRegExp(oldName)}$`, 'i') } },
      ],
    }, { studentsStatus: 0 });
    for (const h of histDocs) {
      let changed = false;
      if (Array.isArray(h.questionsSnapshot)) {
        for (const q of h.questionsSnapshot) {
          const isMatch =
            q.groupId === gIdStr ||
            q.groupId === group.id ||
            (q.questionId && questionIdsInGroup.includes(String(q.questionId))) ||
            (q.id && questionIdsInGroup.includes(String(q.id))) ||
            (q._id && questionIdsInGroup.includes(String(q._id))) ||
            q.groupName === oldName ||
            (q.groupName && q.groupName.trim().toLowerCase() === oldName.trim().toLowerCase());
          if (isMatch) {
            q.groupName = cleanName;
            changed = true;
          }
        }
      }
      if (changed) {
        await PublishHistoryModel.findByIdAndUpdate(h._id, { $set: { questionsSnapshot: h.questionsSnapshot } });
      }
    }

    // 6. Synchronize new groupName across StudentTestAssignmentModel question logs (current & historical)
    const assignDocs = await StudentTestAssignmentModel.find({
      $or: [
        { 'questions.groupId': gIdStr },
        { 'questions.groupId': group.id },
        { 'questions.questionId': { $in: questionIdsInGroup } },
        { 'questions.id': { $in: questionIdsInGroup } },
        { 'questions.groupName': oldName },
        { 'questions.groupName': { $regex: new RegExp(`^${escapeRegExp(oldName)}$`, 'i') } },
      ],
    });
    for (const a of assignDocs) {
      let changed = false;
      if (Array.isArray(a.questions)) {
        for (const q of a.questions) {
          const isMatch =
            q.groupId === gIdStr ||
            q.groupId === group.id ||
            (q.questionId && questionIdsInGroup.includes(String(q.questionId))) ||
            (q.id && questionIdsInGroup.includes(String(q.id))) ||
            (q._id && questionIdsInGroup.includes(String(q._id))) ||
            q.groupName === oldName ||
            (q.groupName && q.groupName.trim().toLowerCase() === oldName.trim().toLowerCase());
          if (isMatch) {
            q.groupName = cleanName;
            changed = true;
          }
        }
      }
      if (changed) {
        await StudentTestAssignmentModel.findByIdAndUpdate(a._id, { $set: { questions: a.questions } });
      }
    }

    return res.json({
      success: true,
      message: `Question Group renamed from '${oldName}' to '${cleanName}' successfully.`,
      group: formatDoc(group),
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to update question group', 'QUESTION_GROUP_UPDATE_FAILED', err));
  }
});

// Delete Question Group with Cascade Question Delete (Super Admin Only)
// Deletes BOTH:
// 1. The Question Group
// 2. ALL questions belonging to that Question Group
// Historical snapshots in PublishedTest, PublishHistory, and completed student attempts are strictly preserved.
router.delete('/question-groups/:id', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { id } = req.params;

    let group = await QuestionGroupModel.findById(id);
    if (!group && mongoose.Types.ObjectId.isValid(id)) {
      group = await QuestionGroupModel.findById(new mongoose.Types.ObjectId(id));
    }

    if (!group) {
      return res.status(404).json({ error: 'Question Group not found' });
    }

    const gIdStr = group._id.toString();
    const groupName = group.name;

    // 1. Identify all questions strictly belonging to this question group
    const groupQuestions = await QuestionModel.find({
      $or: [
        { groupId: gIdStr },
        { groupId: group.id },
        ...(mongoose.Types.ObjectId.isValid(gIdStr) ? [{ groupId: new mongoose.Types.ObjectId(gIdStr) }] : []),
      ],
    });

    const questionIdsToDelete = groupQuestions.map((q) => q._id.toString());

    // 2. Cascade delete all questions belonging to this group from QuestionModel
    if (questionIdsToDelete.length > 0) {
      await QuestionModel.deleteMany({
        _id: { $in: groupQuestions.map((q) => q._id) },
      });
    }

    // 3. Delete the Question Group itself from QuestionGroupModel
    await QuestionGroupModel.findByIdAndDelete(group._id);

    // 4. Safely remove deleted questions ONLY from NOT_STARTED student assignments
    // DO NOT touch COMPLETED, IN_PROGRESS, INCOMPLETE, or LOCKED_INCOMPLETE attempts!
    if (questionIdsToDelete.length > 0) {
      const deletedIdSet = new Set(questionIdsToDelete);
      const matchingAssignments = await StudentTestAssignmentModel.find({
        status: 'NOT_STARTED',
        $or: [
          { 'questions.questionId': { $in: questionIdsToDelete } },
          { 'questions.id': { $in: questionIdsToDelete } },
          { 'questions._id': { $in: questionIdsToDelete } },
        ],
      });

      for (const assign of matchingAssignments) {
        if (Array.isArray(assign.questions)) {
          const originalCount = assign.questions.length;
          assign.questions = assign.questions.filter((q: QuestionAttemptLog) => {
            const qId = String(q.questionId || q.id || q._id || '');
            return !deletedIdSet.has(qId);
          });
          if (assign.questions.length !== originalCount) {
            assign.totalQuestions = assign.questions.length;
            await assign.save();
          }
        }
      }

      // Safely remove deleted question snapshots & IDs from PublishedTestModel
      const matchingPubTests = await PublishedTestModel.find({
        $or: [
          { questionIds: { $in: questionIdsToDelete } },
          { 'questionsSnapshot.id': { $in: questionIdsToDelete } },
          { 'questionsSnapshot._id': { $in: questionIdsToDelete } },
          { 'questionsSnapshot.questionId': { $in: questionIdsToDelete } },
        ],
      });
      for (const pt of matchingPubTests) {
        let modified = false;
        if (Array.isArray(pt.questionIds)) {
          const origLen = pt.questionIds.length;
          pt.questionIds = pt.questionIds.filter((qId: string) => !deletedIdSet.has(String(qId)));
          if (pt.questionIds.length !== origLen) modified = true;
        }
        if (Array.isArray(pt.questionsSnapshot)) {
          const origLen = pt.questionsSnapshot.length;
          pt.questionsSnapshot = pt.questionsSnapshot.filter((q: QuestionAttemptLog) => {
            const qId = String(q.id || q._id || q.questionId || '');
            return !deletedIdSet.has(qId);
          });
          if (pt.questionsSnapshot.length !== origLen) modified = true;
        }
        if (modified) {
          pt.markModified('questionsSnapshot');
          await pt.save();
        }
      }

      // Safely remove deleted question snapshots & IDs from PublishHistoryModel
      const matchingHistories = await PublishHistoryModel.find({
        $or: [
          { questionIds: { $in: questionIdsToDelete } },
          { 'questionsSnapshot.id': { $in: questionIdsToDelete } },
          { 'questionsSnapshot._id': { $in: questionIdsToDelete } },
          { 'questionsSnapshot.questionId': { $in: questionIdsToDelete } },
        ],
      }, { studentsStatus: 0 });
      for (const ph of matchingHistories) {
        let modified = false;
        if (Array.isArray(ph.questionIds)) {
          const origLen = ph.questionIds.length;
          ph.questionIds = ph.questionIds.filter((qId: string) => !deletedIdSet.has(String(qId)));
          if (ph.questionIds.length !== origLen) modified = true;
        }
        if (Array.isArray(ph.questionsSnapshot)) {
          const origLen = ph.questionsSnapshot.length;
          ph.questionsSnapshot = ph.questionsSnapshot.filter((q: QuestionAttemptLog) => {
            const qId = String(q.id || q._id || q.questionId || '');
            return !deletedIdSet.has(qId);
          });
          if (ph.questionsSnapshot.length !== origLen) modified = true;
        }
        if (modified) {
          ph.markModified('questionsSnapshot');
          await ph.save();
        }
      }
    }

    return res.json({
      success: true,
      message: `Question Group '${groupName}' and ${questionIdsToDelete.length} question(s) deleted successfully. Historical assessment snapshots remain preserved.`,
      deletedGroupId: gIdStr,
      deletedQuestionsCount: questionIdsToDelete.length,
      deletedQuestionIds: questionIdsToDelete,
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to delete question group', 'QUESTION_GROUP_DELETE_FAILED', err));
  }
});

// Add Question
router.post('/questions', authenticate, requireRole('super_admin'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const {
      groupId,
      difficulty,
      content,
      timeSeconds,
      points,
      options,
      answerType,
      isRanking,
      isRankingQuestion,
      questionType,
      correctAnswer,
      correctAnswers,
      enableWrittenExplanation,
      defaultInput,
      scoringGuide,
      expectedResponse,
      images,
      imageLayout,
      metadata,
    } = req.body;

    if (!groupId || !difficulty || !content) {
      return res.status(400).json({ error: 'Question Group, Difficulty, and Content are required' });
    }

    const group = await QuestionGroupModel.findById(groupId);
    if (!group) return res.status(404).json({ error: 'Question Group not found' });

    const parsedTime = timeSeconds !== undefined && timeSeconds !== null && timeSeconds !== ''
      ? Number(timeSeconds)
      : null;
    const parsedPoints = points !== undefined && points !== null && points !== ''
      ? Number(points)
      : null;

    let parsedOptions: string[] = [];
    if (Array.isArray(options)) {
      parsedOptions = options.map((s: any) => String(s).trim()).filter(Boolean);
    } else if (typeof options === 'string' && options.trim()) {
      parsedOptions = options.split(',').map((s: any) => s.trim()).filter(Boolean);
    }

    const normalizedIsRanking = Boolean(isRanking || isRankingQuestion || String(questionType || '').toLowerCase() === 'ranking');

    const normalizedAnswerType: 'single' | 'multiple' =
      answerType === 'multiple' ? 'multiple' : 'single';

    let finalCorrectAnswer: any = null;
    let finalCorrectAnswers: string[] = [];

    if (normalizedAnswerType === 'multiple') {
      if (!normalizedIsRanking) {
        const key = validMultipleAnswers(correctAnswer, correctAnswers, parsedOptions);
        if (!key) return res.status(400).json({ error: 'Select at least one valid correct option.' });
        finalCorrectAnswers = key;
      } else if (Array.isArray(correctAnswers) && correctAnswers.length > 0) {
        finalCorrectAnswers = correctAnswers.map((s: any) => String(s).trim()).filter(Boolean);
      } else if (Array.isArray(correctAnswer) && correctAnswer.length > 0) {
        finalCorrectAnswers = correctAnswer.map((s: any) => String(s).trim()).filter(Boolean);
      } else if (correctAnswer !== undefined && correctAnswer !== null && String(correctAnswer).trim() !== '') {
        finalCorrectAnswers = parseMultipleCorrectAnswers(correctAnswer, parsedOptions);
      }
      finalCorrectAnswer = finalCorrectAnswers.length > 0 ? finalCorrectAnswers.join(', ') : null;
    } else {
      if (correctAnswer !== undefined && correctAnswer !== null && String(correctAnswer).trim() !== '') {
        finalCorrectAnswer = typeof correctAnswer === 'string' ? correctAnswer.trim() : correctAnswer;
        finalCorrectAnswers = [String(finalCorrectAnswer)];
      } else if (Array.isArray(correctAnswers) && correctAnswers.length > 0) {
        finalCorrectAnswer = String(correctAnswers[0]).trim();
        finalCorrectAnswers = [finalCorrectAnswer];
      }
    }

    // Process and sanitize images array
    const sanitizedImages = Array.isArray(images)
      ? images.map((img: any, idx: number) => ({
          id: img.id || `img_${Date.now()}_${idx}`,
          url: String(img.url || ''),
          s3Key: String(img.s3Key || ''),
          label: img.label ? String(img.label).trim() : undefined,
          caption: img.caption ? String(img.caption).trim() : undefined,
          order: typeof img.order === 'number' ? img.order : idx,
          role: img.role === 'option' ? 'option' : 'question',
          optionIndex: typeof img.optionIndex === 'number' ? img.optionIndex : undefined,
        }))
      : [];

    const newQuestion = await QuestionModel.create({
      groupId: group._id.toString(),
      groupName: group.name,
      difficulty,
      content: content.trim(),
      timeSeconds: parsedTime,
      points: parsedPoints,
      options: parsedOptions,
      answerType: normalizedAnswerType,
      isRanking: normalizedIsRanking,
      isRankingQuestion: normalizedIsRanking,
      questionType: questionType || (normalizedIsRanking ? 'Ranking' : undefined),
      correctAnswer: finalCorrectAnswer,
      correctAnswers: finalCorrectAnswers,
      enableWrittenExplanation: Boolean(enableWrittenExplanation),
      defaultInput: defaultInput !== undefined ? Boolean(defaultInput) : true,
      scoringGuide: scoringGuide || metadata?.scoringGuide,
      expectedResponse: expectedResponse || metadata?.expectedResponse,
      images: sanitizedImages,
      imageLayout: imageLayout || (sanitizedImages.length > 0 ? 'auto' : undefined),
      metadata: metadata || {},
    });

    return res.status(201).json(formatDoc(newQuestion));
  } catch (err: any) {
    return next(internalHttpError('Failed to add question', 'QUESTION_CREATE_FAILED', err));
  }
});

// Update Question (Super Admin Only)
router.put('/questions/:id', authenticate, requireRole('super_admin'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { id } = req.params;
    const {
      groupId,
      difficulty,
      content,
      timeSeconds,
      points,
      options,
      answerType,
      isRanking,
      isRankingQuestion,
      questionType,
      correctAnswer,
      correctAnswers,
      enableWrittenExplanation,
      defaultInput,
      scoringGuide,
      expectedResponse,
      images,
      imageLayout,
      metadata,
    } = req.body;

    let question = await QuestionModel.findById(id);
    if (!question && mongoose.Types.ObjectId.isValid(id)) {
      question = await QuestionModel.findById(new mongoose.Types.ObjectId(id));
    }
    if (!question) {
      return res.status(404).json({ error: 'Question not found' });
    }

    const normalizedAnswerType = answerType ? (answerType === 'multiple' ? 'multiple' : 'single') : (question.answerType || 'single');
    const hasAnswerUpdate = correctAnswer !== undefined || correctAnswers !== undefined;
    const ranking = isRanking ?? isRankingQuestion ?? (questionType !== undefined
      ? String(questionType).toLowerCase() === 'ranking'
      : question.isRanking || question.isRankingQuestion || question.questionType === 'Ranking');
    const nextOptions = Array.isArray(options) ? options.map((s: unknown) => String(s).trim()).filter(Boolean)
      : typeof options === 'string' && options.trim() ? options.split(',').map((s: string) => s.trim()).filter(Boolean)
      : options === null ? [] : question.options;
    let updatedKey: string[] | null = null;
    if (normalizedAnswerType === 'multiple' && !ranking) {
      const storedList = question.correctAnswers?.length ? question.correctAnswers : undefined;
      updatedKey = hasAnswerUpdate
        ? validMultipleAnswers(correctAnswer, correctAnswers, nextOptions)
        : validMultipleAnswers(storedList ? undefined : question.correctAnswer, storedList, nextOptions);
      if (!updatedKey) return res.status(400).json({ error: 'Select at least one valid correct option.' });
    }

    if (groupId) {
      const grp = await QuestionGroupModel.findById(groupId);
      if (grp) {
        question.groupId = grp._id.toString();
        question.groupName = grp.name;
      }
    }
    if (difficulty && ['Easy', 'Medium', 'Hard'].includes(difficulty)) {
      question.difficulty = difficulty;
    }
    if (content) {
      question.content = content.trim();
    }
    if (timeSeconds !== undefined) {
      question.timeSeconds = timeSeconds !== null && timeSeconds !== '' ? Number(timeSeconds) : null;
    }
    if (points !== undefined) {
      question.points = points !== null && points !== '' ? Number(points) : null;
    }
    if (options !== undefined) question.options = nextOptions;

    if (isRanking !== undefined || isRankingQuestion !== undefined || questionType !== undefined) {
      const isRank = Boolean(
        isRanking ?? isRankingQuestion ?? (String(questionType || '').toLowerCase() === 'ranking')
      );
      question.isRanking = isRank;
      question.isRankingQuestion = isRank;
      if (isRank && !questionType) {
        question.questionType = 'Ranking';
      } else if (questionType !== undefined) {
        question.questionType = questionType;
      }
    }

    if (scoringGuide !== undefined) {
      question.scoringGuide = scoringGuide;
    }
    if (expectedResponse !== undefined) {
      question.expectedResponse = expectedResponse;
    }

    if (images !== undefined) {
      question.images = Array.isArray(images)
        ? images.map((img: any, idx: number) => ({
            id: img.id || `img_${Date.now()}_${idx}`,
            url: String(img.url || ''),
            s3Key: String(img.s3Key || ''),
            label: img.label ? String(img.label).trim() : undefined,
            caption: img.caption ? String(img.caption).trim() : undefined,
            order: typeof img.order === 'number' ? img.order : idx,
            role: img.role === 'option' ? 'option' : 'question',
            optionIndex: typeof img.optionIndex === 'number' ? img.optionIndex : undefined,
          }))
        : [];
    }

    if (imageLayout !== undefined) {
      question.imageLayout = imageLayout;
    }

    if (answerType !== undefined) question.answerType = normalizedAnswerType;

    if (updatedKey && hasAnswerUpdate) {
      question.correctAnswers = updatedKey;
      question.correctAnswer = updatedKey.join(', ');
    } else if (normalizedAnswerType === 'multiple' && hasAnswerUpdate) {
      let finalCorrectAnswers: string[] = [];
      if (Array.isArray(correctAnswers) && correctAnswers.length > 0) {
        finalCorrectAnswers = correctAnswers.map((s: any) => String(s).trim()).filter(Boolean);
      } else if (Array.isArray(correctAnswer) && correctAnswer.length > 0) {
        finalCorrectAnswers = correctAnswer.map((s: any) => String(s).trim()).filter(Boolean);
      } else if (correctAnswer !== undefined && correctAnswer !== null && String(correctAnswer).trim() !== '') {
        finalCorrectAnswers = parseMultipleCorrectAnswers(correctAnswer, question.options);
      }
      question.correctAnswers = finalCorrectAnswers;
      question.correctAnswer = finalCorrectAnswers.length > 0 ? finalCorrectAnswers.join(', ') : null;
    } else if (hasAnswerUpdate) {
      if (correctAnswer !== undefined && correctAnswer !== null && String(correctAnswer).trim() !== '') {
        const val = typeof correctAnswer === 'string' ? correctAnswer.trim() : correctAnswer;
        question.correctAnswer = val;
        question.correctAnswers = [String(val)];
      } else if (Array.isArray(correctAnswers) && correctAnswers.length > 0) {
        const val = String(correctAnswers[0]).trim();
        question.correctAnswer = val;
        question.correctAnswers = [val];
      } else if (correctAnswer === null || correctAnswer === '') {
        question.correctAnswer = null;
        question.correctAnswers = [];
      }
    }

    if (enableWrittenExplanation !== undefined) {
      question.enableWrittenExplanation = Boolean(enableWrittenExplanation);
    }

    if (defaultInput !== undefined) {
      question.defaultInput = Boolean(defaultInput);
    }

    if (metadata) {
      question.metadata = metadata;
    }

    await question.save();

    const qIdStr = question._id.toString();

    // Synchronize edited question ONLY to non-completed student assignments (NOT_STARTED, IN_PROGRESS, etc.).
    // CRITICAL COMPLETED STUDENT RULE:
    // Completed student historical attempts (status === 'COMPLETED') must remain strictly immutable.
    const nonCompletedAssignments = await StudentTestAssignmentModel.find({
      status: { $ne: 'COMPLETED' },
      $or: [
        { 'questions.questionId': qIdStr },
        { 'questions.id': qIdStr },
        { 'questions._id': qIdStr },
      ],
    });

    for (const a of nonCompletedAssignments) {
      let modified = false;
      if (Array.isArray(a.questions)) {
        for (let i = 0; i < a.questions.length; i++) {
          const q = a.questions[i];
          const matches =
            String(q.questionId || '') === qIdStr ||
            String(q.id || '') === qIdStr ||
            String(q._id || '') === qIdStr;

          if (matches) {
            q.content = question.content;
            q.options = question.options || [];
            q.difficulty = question.difficulty;
            q.groupName = question.groupName;
            q.groupId = question.groupId;
            q.answerType = question.answerType || 'single';
            q.isRanking = Boolean(question.isRanking || question.isRankingQuestion);
            q.isRankingQuestion = Boolean(question.isRanking || question.isRankingQuestion);
            if (question.questionType) q.questionType = question.questionType;
            q.points = question.points != null ? Number(question.points) : null;
            q.timeAllowedSeconds = question.timeSeconds != null ? Number(question.timeSeconds) : null;
            q.timeSeconds = question.timeSeconds != null ? Number(question.timeSeconds) : null;
            q.enableWrittenExplanation = Boolean(question.enableWrittenExplanation);
            q.defaultInput = question.defaultInput !== undefined ? Boolean(question.defaultInput) : true;
            q.correctAnswer = question.correctAnswer;
            q.correctAnswers = question.correctAnswers;
            q.images = question.images || [];
            q.imageLayout = question.imageLayout || 'auto';
            if (question.scoringGuide) q.scoringGuide = question.scoringGuide;
            if (question.expectedResponse) q.expectedResponse = question.expectedResponse;
            if (question.metadata) {
              q.metadata = question.metadata;
            }
            modified = true;
          }
        }
      }
      if (modified) {
        a.markModified('questions');
        await a.save();
      }
    }

    // Synchronize active published test snapshots for non-completed / future tests
    const activePubTests = await PublishedTestModel.find({
      $or: [
        { 'questionsSnapshot.questionId': qIdStr },
        { 'questionsSnapshot.id': qIdStr },
        { 'questionsSnapshot._id': qIdStr },
      ],
    });
    for (const p of activePubTests) {
      let modified = false;
      if (Array.isArray(p.questionsSnapshot)) {
        for (const snap of p.questionsSnapshot) {
          const matches =
            String(snap.questionId || '') === qIdStr ||
            String(snap.id || '') === qIdStr ||
            String(snap._id || '') === qIdStr;
          if (matches) {
            snap.content = question.content;
            snap.options = question.options || [];
            snap.difficulty = question.difficulty;
            snap.groupName = question.groupName;
            snap.groupId = question.groupId;
            snap.points = question.points != null ? Number(question.points) : null;
            snap.timeAllowedSeconds = question.timeSeconds != null ? Number(question.timeSeconds) : null;
            snap.timeSeconds = question.timeSeconds != null ? Number(question.timeSeconds) : null;
            snap.answerType = question.answerType || 'single';
            snap.isRanking = Boolean(question.isRanking || question.isRankingQuestion);
            snap.isRankingQuestion = Boolean(question.isRanking || question.isRankingQuestion);
            if (question.questionType) snap.questionType = question.questionType;
            snap.enableWrittenExplanation = Boolean(question.enableWrittenExplanation);
            snap.defaultInput = question.defaultInput !== undefined ? Boolean(question.defaultInput) : true;
            snap.correctAnswer = question.correctAnswer ?? null;
            snap.correctAnswers = Array.isArray(question.correctAnswers)
              ? question.correctAnswers
              : (question.correctAnswer ? [String(question.correctAnswer)] : []);
            snap.images = question.images || [];
            snap.imageLayout = question.imageLayout || 'auto';
            if (question.scoringGuide) snap.scoringGuide = question.scoringGuide;
            if (question.expectedResponse) snap.expectedResponse = question.expectedResponse;
            if (question.metadata) {
              snap.metadata = question.metadata;
            }
            modified = true;
          }
        }
      }
      if (modified) {
        p.markModified('questionsSnapshot');
        await p.save();
      }
    }

    // Synchronize PublishHistoryModel questionsSnapshot for Publish History Preview
    const histPubTests = await PublishHistoryModel.find({
      $or: [
        { 'questionsSnapshot.questionId': qIdStr },
        { 'questionsSnapshot.id': qIdStr },
        { 'questionsSnapshot._id': qIdStr },
      ],
    }, { studentsStatus: 0 });
    for (const h of histPubTests) {
      let modified = false;
      if (Array.isArray(h.questionsSnapshot)) {
        for (const snap of h.questionsSnapshot) {
          const matches =
            String(snap.questionId || '') === qIdStr ||
            String(snap.id || '') === qIdStr ||
            String(snap._id || '') === qIdStr;
          if (matches) {
            snap.content = question.content;
            snap.options = question.options || [];
            snap.difficulty = question.difficulty;
            snap.groupName = question.groupName;
            snap.groupId = question.groupId;
            snap.points = question.points != null ? Number(question.points) : null;
            snap.timeAllowedSeconds = question.timeSeconds != null ? Number(question.timeSeconds) : null;
            snap.timeSeconds = question.timeSeconds != null ? Number(question.timeSeconds) : null;
            snap.answerType = question.answerType || 'single';
            snap.isRanking = Boolean(question.isRanking || question.isRankingQuestion);
            snap.isRankingQuestion = Boolean(question.isRanking || question.isRankingQuestion);
            if (question.questionType) snap.questionType = question.questionType;
            snap.enableWrittenExplanation = Boolean(question.enableWrittenExplanation);
            snap.defaultInput = question.defaultInput !== undefined ? Boolean(question.defaultInput) : true;
            snap.correctAnswer = question.correctAnswer ?? null;
            snap.correctAnswers = Array.isArray(question.correctAnswers)
              ? question.correctAnswers
              : (question.correctAnswer ? [String(question.correctAnswer)] : []);
            snap.images = question.images || [];
            snap.imageLayout = question.imageLayout || 'auto';
            if (question.scoringGuide) snap.scoringGuide = question.scoringGuide;
            if (question.expectedResponse) snap.expectedResponse = question.expectedResponse;
            if (question.metadata) {
              snap.metadata = question.metadata;
            }
            modified = true;
          }
        }
      }
      if (modified) {
        h.markModified('questionsSnapshot');
        await h.save();
      }
    }

    return res.json(formatDoc(question));
  } catch (err: any) {
    return next(internalHttpError('Failed to update question', 'QUESTION_UPDATE_FAILED', err));
  }
});

// SEC-06: List Questions (Filtered by groupId, difficulty) - Super Admin Only
router.get('/questions', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { groupId, groupName, difficulty, search } = req.query as {
      groupId?: string;
      groupName?: string;
      difficulty?: string;
      search?: string;
    };

    const parsePositiveInteger = (value: unknown, fallback: number, field: string): number | null => {
      if (value === undefined) return fallback;
      if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
        res.status(400).json({ error: `${field} must be a positive integer.` });
        return null;
      }
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed)) {
        res.status(400).json({ error: `${field} must be a positive safe integer.` });
        return null;
      }
      return parsed;
    };
    const page = parsePositiveInteger(req.query.page, 1, 'page');
    if (page === null) return;
    const limit = parsePositiveInteger(req.query.limit, 50, 'limit');
    if (limit === null) return;
    if (limit > 100) {
      return res.status(400).json({ error: 'limit must not exceed 100.' });
    }
    if (search !== undefined && (typeof search !== 'string' || search.length > 200)) {
      return res.status(400).json({ error: 'search must be a string no longer than 200 characters.' });
    }

    const query: any = {};
    if (groupId?.trim() && groupName?.trim()) {
      query.$or = [
        { groupId: groupId.trim() },
        { groupName: new RegExp(`^${escapeRegExp(groupName.trim())}$`, 'i') },
      ];
    } else if (groupId?.trim()) {
      query.groupId = groupId.trim();
    } else if (groupName?.trim()) {
      query.groupName = new RegExp(`^${escapeRegExp(groupName.trim())}$`, 'i');
    }
    if (difficulty?.trim()) query.difficulty = difficulty.trim();
    const normalizedSearch = search?.trim();
    if (normalizedSearch) {
      const searchExpression = new RegExp(escapeRegExp(normalizedSearch), 'i');
      const searchFilter = { $or: [
        { content: searchExpression },
        { options: searchExpression },
        { correctAnswer: searchExpression },
        { groupName: searchExpression },
        { difficulty: searchExpression },
      ] };
      if (query.$or) {
        query.$and = [{ $or: query.$or }, searchFilter];
        delete query.$or;
      } else {
        query.$or = searchFilter.$or;
      }
    }

    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) {
      return res.status(400).json({ error: 'Requested page offset is too large.' });
    }
    const [list, total, difficultyCounts] = await Promise.all([
      QuestionModel.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit),
      QuestionModel.countDocuments(query),
      groupId?.trim()
        ? Promise.all(['Easy', 'Medium', 'Hard'].map((value) =>
          QuestionModel.countDocuments({ ...query, difficulty: value })
        )).then(([easy, medium, hard]) => ({ Easy: easy, Medium: medium, Hard: hard }))
        : Promise.resolve(undefined),
    ]);

    const result = {
      questions: formatDocs(list),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      ...(difficultyCounts ? { difficultyCounts } : {}),
    };
    return res.json(result);
  } catch (err: any) {
    return next(internalHttpError('Failed to list questions', 'QUESTION_LIST_FAILED', err));
  }
});

// Delete Question from Question Bank (Super Admin Only)
// CRITICAL: Deleting from Question Bank removes ONLY the live/current Question Bank record.
// Lifecycle rule for student assignments:
// - COMPLETED, IN_PROGRESS, INCOMPLETE, LOCKED_INCOMPLETE: preserve historical snapshot permanently.
// - NOT_STARTED: safely remove the deleted question from pending unstarted assignments.
// - Historical PublishedTest & PublishHistory snapshots remain strictly preserved!
router.delete('/questions/:id', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { id } = req.params;

    let question = await QuestionModel.findById(id);
    if (!question && mongoose.Types.ObjectId.isValid(id)) {
      question = await QuestionModel.findById(new mongoose.Types.ObjectId(id));
    }

    if (!question) {
      return res.status(404).json({ error: 'Question not found in Question Bank' });
    }

    const questionContentPreview = question.content
      ? question.content.substring(0, 60) + (question.content.length > 60 ? '...' : '')
      : 'Question';

    const deletedIdStr = question._id.toString();

    // 1. Delete ONLY the live Question Bank document from QuestionModel
    await QuestionModel.findByIdAndDelete(question._id);

    // 2. Safely remove the deleted question ONLY from NOT_STARTED student assignments that actually contain it
    // DO NOT touch COMPLETED, IN_PROGRESS, INCOMPLETE, or LOCKED_INCOMPLETE attempts!
    const matchingAssignments = await StudentTestAssignmentModel.find({
      status: 'NOT_STARTED',
      $or: [
        { 'questions.questionId': deletedIdStr },
        { 'questions.id': deletedIdStr },
        { 'questions._id': deletedIdStr },
      ],
    });
    for (const assign of matchingAssignments) {
      if (Array.isArray(assign.questions)) {
        const originalCount = assign.questions.length;
        assign.questions = assign.questions.filter((q: any) => {
          const qId = String(q.questionId || q.id || q._id || '');
          return qId !== deletedIdStr;
        });
        if (assign.questions.length !== originalCount) {
          assign.totalQuestions = assign.questions.length;
          await assign.save();
        }
      }
    }

    // 3. Safely remove the deleted question from PublishedTestModel snapshots & IDs so previews do not surface old snapshots
    const matchingPubTests = await PublishedTestModel.find({
      $or: [
        { questionIds: deletedIdStr },
        { 'questionsSnapshot.id': deletedIdStr },
        { 'questionsSnapshot._id': deletedIdStr },
        { 'questionsSnapshot.questionId': deletedIdStr },
      ],
    });
    for (const pt of matchingPubTests) {
      let modified = false;
      if (Array.isArray(pt.questionIds) && pt.questionIds.includes(deletedIdStr)) {
        pt.questionIds = pt.questionIds.filter((qId: any) => String(qId) !== deletedIdStr);
        modified = true;
      }
      if (Array.isArray(pt.questionsSnapshot)) {
        const origLen = pt.questionsSnapshot.length;
        pt.questionsSnapshot = pt.questionsSnapshot.filter((q: any) => {
          const qId = String(q.id || q._id || q.questionId || '');
          return qId !== deletedIdStr;
        });
        if (pt.questionsSnapshot.length !== origLen) {
          modified = true;
        }
      }
      if (modified) {
        pt.markModified('questionsSnapshot');
        await pt.save();
      }
    }

    // 4. Safely remove the deleted question from PublishHistoryModel snapshots & IDs
    const matchingHistories = await PublishHistoryModel.find({
      $or: [
        { questionIds: deletedIdStr },
        { 'questionsSnapshot.id': deletedIdStr },
        { 'questionsSnapshot._id': deletedIdStr },
        { 'questionsSnapshot.questionId': deletedIdStr },
      ],
    }, { studentsStatus: 0 });
    for (const ph of matchingHistories) {
      let modified = false;
      if (Array.isArray(ph.questionIds) && ph.questionIds.includes(deletedIdStr)) {
        ph.questionIds = ph.questionIds.filter((qId: any) => String(qId) !== deletedIdStr);
        modified = true;
      }
      if (Array.isArray(ph.questionsSnapshot)) {
        const origLen = ph.questionsSnapshot.length;
        ph.questionsSnapshot = ph.questionsSnapshot.filter((q: any) => {
          const qId = String(q.id || q._id || q.questionId || '');
          return qId !== deletedIdStr;
        });
        if (ph.questionsSnapshot.length !== origLen) {
          modified = true;
        }
      }
      if (modified) {
        ph.markModified('questionsSnapshot');
        await ph.save();
      }
    }

    // Clean up associated S3 images in the background if any exist
    if (Array.isArray(question.images) && question.images.length > 0) {
      for (const img of question.images) {
        if (img?.s3Key) {
          s3Service.deleteImage(img.s3Key).catch(() => {
            console.warn(JSON.stringify({ timestamp: new Date().toISOString(), event: 'question_image_cleanup_failed', requestId: (req as Request & { requestId?: string }).requestId }));
          });
        }
      }
    }

    return res.json({
      success: true,
      message: `Question '${questionContentPreview}' deleted successfully from Question Bank. Historical assessment snapshots remain preserved.`,
      deletedId: deletedIdStr,
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to delete question', 'QUESTION_DELETE_FAILED', err));
  }
});

// ==========================================
// 4B. AWS S3 IMAGE STORAGE & MEDIA ROUTES
// ==========================================

// Get AWS S3 storage status
router.get('/s3/status', authenticate, async (_req: Request, res: Response, next: express.NextFunction) => {
  return res.json({ status: 'ok', s3: s3Service.getStatus() });
});

// Stream or serve S3 media object securely
router.get('/media/image/:key(*)', async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const s3Key = req.params.key;
    if (!s3Key) {
      return res.status(400).json({ error: 'Image key is required' });
    }

    // SEC-01: Reject path traversal patterns and directory boundary escapes
    if (!s3Service.isSafeKey(s3Key)) {
      return res.status(400).json({ error: 'Invalid or forbidden image path' });
    }

    const media = await s3Service.getObjectStream(s3Key);
    if (!media || !media.stream) {
      return res.status(404).json({ error: 'Image not found' });
    }

    res.setHeader('Content-Type', media.contentType);
    if (media.contentLength) {
      res.setHeader('Content-Length', media.contentLength);
    }
    // Cache for 24 hours to reduce S3 requests
    res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=3600');

    media.stream.pipe(res);
  } catch (err: any) {
    return next(internalHttpError('Failed to load media', 'MEDIA_LOAD_FAILED', err));
  }
});

// Upload Single Image to AWS S3 (Super Admin Only)
router.post(
  '/uploads/image',
  authenticate,
  requireRole('super_admin'),
  handleSingleImageUpload,
  async (req: Request, res: Response, next: express.NextFunction) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No image file provided. Field name must be "image".' });
      }

      const { label, caption, order, role, optionIndex } = req.body;

      const result = await s3Service.uploadImage(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype,
        'questions'
      );

      const imageMeta = {
        id: `img_${Date.now()}_${crypto.randomInt(1000, 9999)}`,
        url: result.url,
        s3Key: result.s3Key,
        originalName: result.originalName,
        mimeType: result.mimeType,
        size: result.size,
        label: label ? String(label).trim() : undefined,
        caption: caption ? String(caption).trim() : undefined,
        order: order !== undefined && order !== '' ? Number(order) : 0,
        role: role === 'option' ? 'option' : 'question',
        optionIndex: optionIndex !== undefined && optionIndex !== '' ? Number(optionIndex) : undefined,
      };

      return res.status(201).json({
        success: true,
        message: 'Image uploaded successfully to AWS S3',
        image: imageMeta,
      });
    } catch (err: any) {
      const isStorageConfigError = typeof err?.message === 'string' &&
        (err.message.includes('Persistent image storage') || err.message.includes('AWS S3'));
      if (isStorageConfigError) {
        return next(new HttpError({ status: 503, code: 'STORAGE_UNAVAILABLE', message: 'Persistent image storage is temporarily unavailable.', cause: err }));
      }
      if (isExpectedImageValidationError(err)) {
        return res.status(400).json({ error: err.message });
      }
      return next(internalHttpError('Failed to upload image.', 'IMAGE_UPLOAD_FAILED', err));
    }
  }
);

// Upload Multiple Images to AWS S3 (Super Admin Only)
router.post(
  '/uploads/images',
  authenticate,
  requireRole('super_admin'),
  handleMultipleImagesUpload,
  async (req: Request, res: Response, next: express.NextFunction) => {
    try {
      const files = req.files as Express.Multer.File[];
      if (!files || files.length === 0) {
        return res.status(400).json({ error: 'No image files provided. Field name must be "images".' });
      }

      const uploadedImages = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const result = await s3Service.uploadImage(
          file.buffer,
          file.originalname,
          file.mimetype,
          'questions'
        );

        uploadedImages.push({
          id: `img_${Date.now()}_${i}_${crypto.randomInt(1000, 9999)}`,
          url: result.url,
          s3Key: result.s3Key,
          originalName: result.originalName,
          mimeType: result.mimeType,
          size: result.size,
          label: `Picture ${String.fromCharCode(65 + i)}`,
          order: i,
          role: 'question' as const,
        });
      }

      return res.status(201).json({
        success: true,
        message: `${uploadedImages.length} image(s) uploaded successfully to AWS S3`,
        images: uploadedImages,
      });
    } catch (err: any) {
      const isStorageConfigError = typeof err?.message === 'string' &&
        (err.message.includes('Persistent image storage') || err.message.includes('AWS S3'));
      if (isStorageConfigError) {
        return next(new HttpError({ status: 503, code: 'STORAGE_UNAVAILABLE', message: 'Persistent image storage is temporarily unavailable.', cause: err }));
      }
      if (isExpectedImageValidationError(err)) {
        return res.status(400).json({ error: err.message });
      }
      return next(internalHttpError('Failed to upload images.', 'IMAGES_UPLOAD_FAILED', err));
    }
  }
);

// Delete Image from AWS S3 (Super Admin Only)
router.delete('/uploads/image', authenticate, requireRole('super_admin'), parseJson1MiB, async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { s3Key } = req.body;
    if (!s3Key) {
      return res.status(400).json({ error: 's3Key is required for deletion' });
    }

    // SEC-01: Reject path traversal patterns and directory boundary escapes
    if (!s3Service.isSafeKey(s3Key)) {
      return res.status(400).json({ error: 'Invalid or forbidden image key for deletion' });
    }

    const deleted = await s3Service.deleteImage(s3Key);
    return res.json({
      success: true,
      message: deleted ? 'Image deleted from AWS S3' : 'Image record processed',
      s3Key,
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to delete image from S3', 'IMAGE_DELETE_FAILED', err));
  }
});

// Import Questions from Excel (Pictorial(1).xlsx) (Super Admin Only)
// The UI uses multipart uploads only; the legacy base64 fallback stays on the
// ordinary 1 MiB JSON cap and decoded data is independently limited to 10 MiB.
router.post(
  '/questions/import-excel',
  authenticate,
  requireRole('super_admin'),
  parseJson1MiB,
  handleExcelUpload,
  async (req: Request, res: Response, next: express.NextFunction) => {
    try {
      let fileBuffer: Buffer | null = null;
      let filename = 'import.xlsx';
      const isDryRun = req.body.dryRun === 'true' || req.body.dryRun === true;
      const targetGroupId = req.body.groupId ? String(req.body.groupId).trim() : null;

      if (req.file) {
        fileBuffer = req.file.buffer;
        filename = req.file.originalname;
      } else if (req.body.base64Data) {
        const base64Data = String(req.body.base64Data).replace(/^data:.*?;base64,/, '');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64Data) || base64Data.length > Math.ceil((10 * 1024 * 1024) * 4 / 3)) {
          return res.status(413).json({ error: 'Excel file data exceeds the 10 MiB limit or is invalid.' });
        }
        fileBuffer = Buffer.from(base64Data, 'base64');
        if (fileBuffer.length > 10 * 1024 * 1024) {
          return res.status(413).json({ error: 'Excel file data exceeds the 10 MiB limit.' });
        }
        if (req.body.filename) filename = req.body.filename;
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        return res.status(400).json({ error: 'No Excel file data provided. Upload via "file" field or send "base64Data".' });
      }

      // Safe Excel parsing using ExcelJS (replaces vulnerable SheetJS / xlsx)
      const workbook = new ExcelJS.Workbook();
      try {
        await workbook.xlsx.load(fileBuffer as any);
      } catch (loadErr: any) {
        return res.status(400).json({
          error: 'Invalid or corrupted Excel file. Please upload a valid .xlsx file.',
          details: 'Failed to parse workbook.',
        });
      }

      const worksheet = workbook.worksheets[0];
      if (!worksheet || worksheet.rowCount < 2) {
        return res.status(400).json({ error: 'The uploaded Excel sheet contains no data rows.' });
      }

      // Extract headers from Row 1
      const headerRow = worksheet.getRow(1);
      const headers: string[] = [];
      headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        const val = cell.value;
        headers[colNumber] = typeof val === 'string' ? val.trim() : (val != null ? String(val).trim() : '');
      });

      if (headers.filter(Boolean).length === 0) {
        return res.status(400).json({ error: 'Excel worksheet does not contain valid column headers in row 1.' });
      }

      // Extract and normalize data rows
      const rawRows: Array<Record<string, any>> = [];
      worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === 1) return; // Skip header row
        const rowObj: Record<string, any> = {};
        let hasAnyValue = false;
        row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
          const header = headers[colNumber];
          if (header) {
            let cellValue = cell.value;
            if (cellValue && typeof cellValue === 'object') {
              if ('text' in cellValue) {
                cellValue = (cellValue as any).text;
              } else if ('result' in cellValue) {
                cellValue = (cellValue as any).result;
              } else if ('richText' in cellValue && Array.isArray((cellValue as any).richText)) {
                cellValue = (cellValue as any).richText.map((rt: any) => rt.text || '').join('');
              }
            }
            const strVal = cellValue != null ? String(cellValue).trim() : '';
            if (strVal !== '') {
              hasAnyValue = true;
            }
            rowObj[header] = strVal;
          }
        });

        if (hasAnyValue) {
          rawRows.push(rowObj);
        }
      });

      if (rawRows.length === 0) {
        return res.status(400).json({ error: 'The uploaded Excel sheet contains no data rows.' });
      }

      // Fetch or resolve question groups
      const allGroups = await QuestionGroupModel.find();
      const groupByName = new Map(allGroups.map((g: any) => [g.name.trim().toLowerCase(), g]));
      let defaultGroup = targetGroupId ? allGroups.find((g: any) => g._id.toString() === targetGroupId || g.id === targetGroupId) : allGroups[0];

      if (!defaultGroup) {
        // Auto-create "Pictorial Puzzles" group if no groups exist
        const newGroup = await QuestionGroupModel.create({
          name: 'Pictorial Puzzles',
          description: 'Visual reasoning, pattern matching, and pictorial evaluation questions',
        });
        defaultGroup = newGroup;
        groupByName.set('pictorial puzzles', newGroup);
      }

      const parsedQuestions: any[] = [];
      const warnings: string[] = [];
      let skippedCount = 0;

      for (let i = 0; i < rawRows.length; i++) {
        const row = rawRows[i];
        const rowNum = i + 2; // Row number in Excel (header is row 1)

        // Helper to find column case-insensitively
        const getCol = (...candidates: string[]) => {
          for (const cand of candidates) {
            const foundKey = Object.keys(row).find((k) => k.trim().toLowerCase() === cand.toLowerCase());
            if (foundKey && String(row[foundKey]).trim()) {
              return String(row[foundKey]).trim();
            }
          }
          return '';
        };

        const questionText = getCol('Question Text', 'Question', 'Content', 'Problem', 'Question Content', 'Text');
        if (!questionText) {
          warnings.push(`Row ${rowNum}: Skipped because Question Text is empty.`);
          skippedCount++;
          continue;
        }

        if (questionText.length > 5000) {
          warnings.push(`Row ${rowNum}: Skipped because Question Text exceeds maximum allowed length of 5000 characters.`);
          skippedCount++;
          continue;
        }

        // Difficulty
        let difficulty = getCol('Difficulty', 'Difficulty Level', 'Level');
        if (difficulty) {
          const lower = difficulty.toLowerCase();
          if (lower.includes('easy')) difficulty = 'Easy';
          else if (lower.includes('hard')) difficulty = 'Hard';
          else difficulty = 'Medium';
        } else {
          difficulty = 'Medium';
        }

        // Group
        const rowGroupName = getCol('Group', 'Question Group', 'Subject', 'Category');
        let selectedGroup = defaultGroup;
        if (rowGroupName) {
          const match = groupByName.get(rowGroupName.toLowerCase());
          if (match) {
            selectedGroup = match;
          } else if (!isDryRun) {
            const created = await QuestionGroupModel.create({
              name: rowGroupName,
              description: `Imported group from ${filename}`,
            });
            groupByName.set(rowGroupName.toLowerCase(), created);
            selectedGroup = created;
          }
        }

        // Options (A, B, C, D)
        const optA = getCol('Option A', 'A', 'Choice A');
        const optB = getCol('Option B', 'B', 'Choice B');
        const optC = getCol('Option C', 'C', 'Choice C');
        const optD = getCol('Option D', 'D', 'Choice D');
        const optionsListCol = getCol('Options', 'Choices');

        let options: string[] = [];
        if (optA || optB || optC || optD) {
          if (optA) options.push(optA);
          if (optB) options.push(optB);
          if (optC) options.push(optC);
          if (optD) options.push(optD);
        } else if (optionsListCol) {
          options = optionsListCol.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
        }
        options = options.map((opt) => String(opt).trim().slice(0, 1000)).filter(Boolean).slice(0, 10);

        // Correct Answer
        const rawCorrect = getCol('Correct Answer', 'Answer', 'Key', 'Correct', 'Correct Option');
        let correctAnswer: any = null;
        let correctAnswers: string[] = [];

        if (rawCorrect) {
          // Check if letter A, B, C, D matches options
          const upperLetter = rawCorrect.toUpperCase();
          if (/^[A-D]$/.test(upperLetter) && options.length > 0) {
            const idx = upperLetter.charCodeAt(0) - 65;
            if (options[idx]) {
              correctAnswer = options[idx];
              correctAnswers = [options[idx]];
            } else {
              correctAnswer = rawCorrect;
              correctAnswers = [rawCorrect];
            }
          } else {
            correctAnswer = rawCorrect;
            correctAnswers = [rawCorrect];
          }
        } else {
          warnings.push(`Row ${rowNum}: No explicit correct answer found. Imported for assessor review.`);
        }

        // Points & Time Limit
        const rawPoints = getCol('Points', 'Marks', 'Score');
        const parsedPoints = Number(rawPoints);
        const points = !isNaN(parsedPoints) && parsedPoints >= 0 && parsedPoints <= 1000 ? Math.round(parsedPoints) : 10;

        const rawTime = getCol('Time', 'Time Limit', 'Duration', 'Time Seconds');
        const parsedTime = Number(rawTime);
        const timeSeconds = !isNaN(parsedTime) && parsedTime > 0 && parsedTime <= 7200 ? Math.round(parsedTime) : 45;

        // Written Explanation
        const rawExplanation = getCol('Enable Written Explanation', 'Written Explanation', 'Explanation');
        const enableWrittenExplanation = rawExplanation
          ? ['true', 'yes', '1', 'y', 'enabled'].includes(rawExplanation.toLowerCase())
          : false;

        // Default Input (defaults to true if column omitted or empty)
        const rawDefaultInput = getCol('Default Input', 'Show Default Input');
        const defaultInput = rawDefaultInput
          ? !['false', 'no', '0', 'n', 'disabled'].includes(rawDefaultInput.toLowerCase())
          : true;

        // Image / Visual Prompts
        const rowImages: any[] = [];
        const processImageField = (val: string, label: string, order: number) => {
          if (!val) return;
          if (val.startsWith('http://') || val.startsWith('https://') || val.startsWith('/')) {
            rowImages.push({ id: `img_imp_${i}_${order}`, url: val, s3Key: '', label, order, role: 'question' });
          } else {
            const cleanKey = val.replace(/\\/g, '/').replace(/^\/+/, '');
            if (s3Service.isSafeKey(cleanKey)) {
              rowImages.push({
                id: `img_imp_${i}_${order}`,
                url: `/api/media/image/${encodeURIComponent(cleanKey)}`,
                s3Key: cleanKey,
                label,
                order,
                role: 'question',
              });
            } else {
              warnings.push(`Row ${rowNum}: Ignored unsafe image path traversal reference "${val}".`);
            }
          }
        };

        const mainImage = getCol('Image', 'Image Name', 'Main Image', 'Picture', 'Image URL');
        processImageField(mainImage, 'Main Image', 0);

        const picA = getCol('Picture A', 'Image A');
        const picB = getCol('Picture B', 'Image B');
        const picC = getCol('Picture C', 'Image C');
        const picD = getCol('Picture D', 'Image D');

        processImageField(picA, 'Picture A', 1);
        processImageField(picB, 'Picture B', 2);
        processImageField(picC, 'Picture C', 3);
        processImageField(picD, 'Picture D', 4);

        // Determine Layout
        let imageLayout: 'single_top' | 'comparison' | 'options_grid' | 'auto' = 'auto';
        if (picA && picB && !picC && !picD) {
          imageLayout = 'comparison';
        } else if (rowImages.length === 1) {
          imageLayout = 'single_top';
        }

        const questionPayload = {
          groupId: selectedGroup._id ? selectedGroup._id.toString() : selectedGroup.id,
          groupName: selectedGroup.name,
          difficulty,
          content: questionText,
          points,
          timeSeconds,
          options,
          answerType: 'single',
          correctAnswer,
          correctAnswers,
          enableWrittenExplanation,
          defaultInput,
          images: rowImages,
          imageLayout,
          metadata: {
            importedFrom: filename,
            importedAt: new Date().toISOString(),
            excelRow: rowNum,
          },
        };

        parsedQuestions.push(questionPayload);
      }

      if (parsedQuestions.length === 0) {
        return res.status(400).json({
          error: 'No valid questions could be extracted from the Excel sheet.',
          totalRows: rawRows.length,
          skippedCount,
          warnings,
        });
      }

      if (isDryRun) {
        return res.json({
          success: true,
          dryRun: true,
          totalRows: rawRows.length,
          validCount: parsedQuestions.length,
          skippedCount,
          warnings,
          sampleQuestions: parsedQuestions.slice(0, 5),
        });
      }

      // Perform MongoDB Insertion
      const createdDocs = await QuestionModel.insertMany(parsedQuestions);

      return res.status(201).json({
        success: true,
        dryRun: false,
        totalRows: rawRows.length,
        importedCount: createdDocs.length,
        skippedCount,
        warnings,
        importedQuestions: createdDocs.map(formatDoc),
      });
    } catch (err: any) {
      return next(internalHttpError('Failed to import Excel workbook', 'EXCEL_IMPORT_FAILED', err));
    }
  }
);
  return router;
}
