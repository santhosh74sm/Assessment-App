import express from 'express';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import {
  UserModel,
  SchoolModel,
  QuestionGroupModel,
  QuestionModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
  PublishHistoryModel,
  PublishHistoryStudentsModel,
  type IPublishHistoryDocument,
} from '../../database/models.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import { internalHttpError } from '../errors/httpError.ts';
import { to12Hour } from '../../shared/date-time/format.ts';

interface PublishHistoryRouteHelpers {
  formatDoc: <T = any>(doc: unknown) => T;
  formatDocs: <T = any>(docs: unknown) => T[];
}

export function createPublishHistoryRouter({ formatDoc, formatDocs }: PublishHistoryRouteHelpers) {
  const router = express.Router();
// ==========================================
// 7. PUBLISH HISTORY & DRILL-DOWN
// ==========================================

// Live publication status controls student access. History is a fallback for archived records.
function publicationStatus(source?: { status?: string; isPaused?: boolean } | null) {
  const isPaused = source?.status === 'PAUSED' || source?.isPaused === true;
  return { status: isPaused ? 'PAUSED' as const : 'ACTIVE' as const, isPaused };
}

function normalizeHistoryImages(images: unknown): unknown {
  if (!Array.isArray(images)) return images;
  return images.map((image) => {
    if (!image || typeof image !== 'object' || Array.isArray(image)) return image;
    const normalized = { ...image } as Record<string, unknown>;
    if (normalized.caption === null) delete normalized.caption;
    if (normalized.optionIndex === null) delete normalized.optionIndex;
    return normalized;
  });
}

function normalizeSnapshotImages(snapshot: any) {
  if (!Array.isArray(snapshot.images)) return snapshot;
  return { ...snapshot, images: normalizeHistoryImages(snapshot.images) };
}

// Get All Publish History
router.get('/publish-history', authenticate, requireRole('super_admin'), async (_req: Request, res: Response, next: express.NextFunction) => {
  try {
    const history = await PublishHistoryModel.find({}, { questionsSnapshot: 0, studentsStatus: 0 }).sort({ updatedAt: -1, publishedAt: -1, createdAt: -1 });

    const publishIds = history.map((h) => h.publishId).filter(Boolean);
    const pubTests = await PublishedTestModel.find(
      { _id: { $in: publishIds } },
      { startDate: 1, startTime: 1, endDate: 1, endTime: 1, createdAt: 1, publishedAt: 1, updatedAt: 1, status: 1, isPaused: 1, shuffle: 1 }
    ).lean();
    const pubTestMap = new Map<string, any>(pubTests.map((pt: any) => [pt._id.toString(), pt]));

    // Aggregation of actual assigned student counts per school per publishedTestId (filtered to active published tests)
    const schoolCountsAgg = publishIds.length > 0 ? await StudentTestAssignmentModel.aggregate([
      {
        $match: { publishedTestId: { $in: publishIds } },
      },
      {
        $group: {
          _id: { publishedTestId: '$publishedTestId', schoolName: '$schoolName', schoolId: '$schoolId' },
          count: { $sum: 1 },
        },
      },
    ]) : [];

    const schoolCountsMap = new Map<string, Array<{ schoolName: string; schoolId?: string; count: number }>>();
    for (const item of schoolCountsAgg) {
      const pId = item._id.publishedTestId;
      const sName = item._id.schoolName || 'Unknown School';
      if (!schoolCountsMap.has(pId)) {
        schoolCountsMap.set(pId, []);
      }
      schoolCountsMap.get(pId)!.push({ schoolName: sName, schoolId: item._id.schoolId, count: item.count });
    }

    const formatted = formatDocs<IPublishHistoryDocument>(history).map((h) => {
      let schoolCounts = schoolCountsMap.get(h.publishId) || [];
      // Fallback if no live assignments exist (e.g. legacy publish records)
      if (schoolCounts.length === 0) {
        if (h.schoolNames && h.schoolNames.length > 0) {
          schoolCounts = h.schoolNames.map((name: string) => ({
            schoolName: name,
            count: Math.round((h.totalRecipients || 0) / (h.schoolNames?.length || 1)) || 1,
          }));
        } else if (h.schoolName) {
          schoolCounts = [{ schoolName: h.schoolName, count: h.totalRecipients || 0 }];
        }
      }

      const pub = pubTestMap.get(h.publishId);
      const effectivePublishTime = h.publishedAt || h.updatedAt || h.createdAt || pub?.publishedAt || pub?.updatedAt || pub?.createdAt;
      return {
        ...h,
        shuffle: Boolean(pub?.shuffle ?? h.shuffle),
        schoolCounts,
        startDate: h.startDate || pub?.startDate || h.date,
        startTime: to12Hour(h.startTime || pub?.startTime || h.time || '12:00 AM'),
        endDate: h.endDate || pub?.endDate || '',
        endTime: to12Hour(h.endTime || pub?.endTime || '11:59 PM'),
        publishedAt: effectivePublishTime,
        updatedAt: h.updatedAt || pub?.updatedAt || effectivePublishTime,
        createdAt: effectivePublishTime,
        ...publicationStatus(pub ?? h),
      };
    });

    return res.json(formatted);
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch publish history', 'PUBLISH_HISTORY_LIST_FAILED', err));
  }
});

// Get Specific Publish History Record with Who Completed & Who Did Not Complete
router.get('/publish-history/:publishId', authenticate, requireRole('super_admin'), async (req: Request, res: Response, next: express.NextFunction) => {
  try {
    const { publishId } = req.params;
    let historyDoc = await PublishHistoryModel.findOne({
      $or: [
        { publishId },
        ...(mongoose.Types.ObjectId.isValid(publishId) ? [{ _id: new mongoose.Types.ObjectId(publishId) }] : []),
      ],
    }, { studentsStatus: 0 });
    if (!historyDoc) return res.status(404).json({ error: 'Publish history record not found' });

    const resolvedPubId = historyDoc.publishId || publishId;
    let pubTest = await PublishedTestModel.findById(resolvedPubId).lean();
    if (!pubTest && mongoose.Types.ObjectId.isValid(publishId)) {
      pubTest = await PublishedTestModel.findById(publishId).lean();
    }

    // Fetch live assignments from MongoDB collection studenttestassignments
    const liveAssignments = await StudentTestAssignmentModel.find({
      $or: [
        { publishedTestId: resolvedPubId },
        { publishedTestId: publishId },
      ],
    });
    const assignMap = new Map<string, any>();
    for (const a of liveAssignments) {
      assignMap.set(a.studentId, a);
    }

    const statusRecords = await PublishHistoryStudentsModel.find({ publishId: resolvedPubId }).lean();
    const statusMap = new Map<string, any>();
    for (const status of statusRecords) {
      const key = String(status.studentId || status.uniqueStudentId || '');
      if (!key || statusMap.has(key)) {
        return res.status(409).json({ error: 'Publish History contains missing or duplicate student status records.' });
      }
      statusMap.set(key, status);
    }
    for (const assignment of liveAssignments) {
      if (!statusMap.has(String(assignment.studentId))) {
        return res.status(409).json({ error: 'Publish History student status is missing for an assigned student.' });
      }
    }
    for (const studentId of statusMap.keys()) {
      if (!assignMap.has(studentId)) {
        return res.status(409).json({ error: 'Publish History contains an orphan student status record.' });
      }
    }

    const history = formatDoc(historyDoc);

    // Resolve canonical student details from UserModel to guarantee latest Name & Admission Number
    const allStudentIds = [
      ...statusRecords.map((s: any) => s.studentId || s.uniqueStudentId),
      ...liveAssignments.map((a: any) => a.studentId),
    ].filter(Boolean);

    const userDocs = await UserModel.find(
      {
        $or: [
          { uniqueStudentId: { $in: allStudentIds } },
          { username: { $in: allStudentIds } },
        ],
      },
      { studentName: 1, schoolAdmissionNumber: 1, className: 1, section: 1, schoolId: 1, schoolName: 1, uniqueStudentId: 1, username: 1 }
    ).lean();

    const userMap = new Map<string, any>();
    for (const u of userDocs) {
      if (u.uniqueStudentId) userMap.set(u.uniqueStudentId, u);
      if (u.username) userMap.set(u.username, u);
      userMap.set(u._id.toString(), u);
    }

    const processedStudentIds = new Set<string>();
    const studentsStatus: any[] = statusRecords.map((s: any) => {
      const sId = String(s.studentId || s.uniqueStudentId);
      processedStudentIds.add(sId);
      const live = assignMap.get(sId);
      const userDoc = userMap.get(sId) || (live ? userMap.get(live.studentId) : null);
      const effectiveStatus = s.status;
      const effectiveExitType = (effectiveStatus === 'COMPLETED' || effectiveStatus === 'NOT_STARTED')
        ? null
        : (s.exitType === 'EXIT' || s.exitType === 'LOGOUT' ? s.exitType : null);
      const effectiveScore = s.scoreOutOf100;
      return {
        ...s,
        studentName: userDoc?.studentName || live?.studentName || s.studentName || 'Student',
        schoolAdmissionNumber: userDoc?.schoolAdmissionNumber || live?.schoolAdmissionNumber || s.schoolAdmissionNumber || '',
        schoolId: userDoc?.schoolId || live?.schoolId || s.schoolId || history.schoolId || '',
        schoolName: userDoc?.schoolName || live?.schoolName || s.schoolName || history.schoolName || '',
        className: live?.className || s.className || userDoc?.className || '',
        section: live?.section || s.section || userDoc?.section || '',
        assessmentName: history.publishName,
        status: effectiveStatus,
        exitType: effectiveExitType || null,
        scoreOutOf100: effectiveScore != null ? effectiveScore : 0,
      };
    });

    if (processedStudentIds.size !== assignMap.size) {
      return res.status(409).json({ error: 'Publish History student status records do not match its assignments.' });
    }

    // Resolve targets configuration: check historyDoc.targets, historyDoc.target, or PublishedTestModel.targets
    let rawTargets: any[] = [];
    if (Array.isArray(history.targets) && history.targets.length > 0) {
      rawTargets = history.targets;
    } else {
      if (pubTest && Array.isArray(pubTest.targets) && pubTest.targets.length > 0) {
        rawTargets = pubTest.targets;
      } else if (history.target) {
        rawTargets = [history.target];
      } else if (pubTest?.target) {
        rawTargets = [pubTest.target];
      } else {
        rawTargets = [
          {
            schoolNames: history.schoolNames || (history.schoolName ? [history.schoolName] : []),
            schoolIds: history.schoolIds || (history.schoolId ? [history.schoolId] : []),
            classes: history.classes || ['All Classes'],
            sections: history.sections || [],
          },
        ];
      }
    }

    // For each target, compute the exact assigned student count from studentsStatus
    const allSchoolsList = await SchoolModel.find({}, { _id: 1, name: 1 });
    const totalSchoolsCount = allSchoolsList.length;

    const resolvedTargets = rawTargets.map((t: any, idx: number) => {
      // Determine if target covers All Schools
      const isAllSchools =
        t.isAllSchools === true ||
        (Array.isArray(t.schoolIds) && (t.schoolIds.includes('ALL') || (totalSchoolsCount > 1 && t.schoolIds.length >= totalSchoolsCount))) ||
        (Array.isArray(t.schoolNames) && t.schoolNames.includes('All Schools'));

      // Count students matching this specific target configuration
      const matchingCount = studentsStatus.filter((st: any) => {
        const matchSchool =
          isAllSchools ||
          !t.schoolIds ||
          t.schoolIds.length === 0 ||
          t.schoolIds.includes(st.schoolId) ||
          (Array.isArray(t.schoolNames) && t.schoolNames.includes(st.schoolName));

        const matchClass =
          !t.classes ||
          t.classes.length === 0 ||
          t.classes.includes('ALL') ||
          t.classes.includes('All Classes') ||
          t.classes.some((c: string) => c.toLowerCase() === (st.className || '').toLowerCase());

        const matchSection =
          !t.sections ||
          t.sections.length === 0 ||
          t.sections.includes('ALL') ||
          t.sections.includes('All Sections') ||
          t.sections.some((sec: string) => sec.toUpperCase() === (st.section || '').toUpperCase());

        const matchStudent =
          !t.studentIds ||
          t.studentIds.length === 0 ||
          t.studentIds.includes('ALL') ||
          t.studentIds.includes(st.studentId) ||
          t.studentIds.includes(st.uniqueStudentId);

        return matchSchool && matchClass && matchSection && matchStudent;
      }).length;

      return {
        ...t,
        targetNumber: idx + 1,
        isAllSchools,
        assignedCount: matchingCount > 0 ? matchingCount : (t.assignedCount != null ? t.assignedCount : 0),
      };
    });

    const completedStudents = studentsStatus.filter((s: any) => s.status === 'COMPLETED');
    const notCompletedStudents = studentsStatus.filter((s: any) => s.status !== 'COMPLETED');

    // Extract historical questions snapshot from historyDoc / pubTest questionsSnapshot (preserves full eligible pool)
    const storedSnapshot =
      Array.isArray(history.questionsSnapshot) && history.questionsSnapshot.length > 0
        ? history.questionsSnapshot
        : Array.isArray(pubTest?.questionsSnapshot) && pubTest.questionsSnapshot.length > 0
        ? pubTest.questionsSnapshot
        : [];

    const targetQIds =
      Array.isArray(history.questionIds) && history.questionIds.length > 0
        ? history.questionIds
        : Array.isArray(pubTest?.questionIds) && pubTest.questionIds.length > 0
        ? pubTest.questionIds
        : [];

    // Candidate base pool: storedSnapshot, or fallback to targetQIds or liveAssignments
    let rawCandidates: any[] = [];
    if (storedSnapshot.length > 0) {
      rawCandidates = storedSnapshot;
    } else if (targetQIds.length > 0) {
      rawCandidates = targetQIds.map((id: any) => ({ questionId: String(id), id: String(id) }));
    } else {
      for (const a of liveAssignments) {
        if (Array.isArray(a.questions)) {
          for (const q of a.questions) {
            rawCandidates.push(q);
          }
        }
      }
    }

    // Deduplicate candidate questions by questionId
    const candidateMap = new Map<string, any>();
    for (const q of rawCandidates) {
      const qId = String(q.questionId || q.id || q._id || '');
      if (qId && !candidateMap.has(qId)) {
        candidateMap.set(qId, q);
      }
    }

    // Query live questions and groups to synchronize updates, deletions, and renames
    const allQIds = Array.from(candidateMap.keys());
    const validObjectIds = allQIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    const objectIdList = validObjectIds.map((id) => new mongoose.Types.ObjectId(id));
    const liveQuestionDocs = await QuestionModel.find({
      $or: [
        { _id: { $in: objectIdList } },
        { _id: { $in: validObjectIds } },
      ],
    }).lean();

    const liveQuestionMap = new Map<string, any>();
    for (const lq of liveQuestionDocs) {
      liveQuestionMap.set(lq._id.toString(), lq);
      if (lq.id) liveQuestionMap.set(String(lq.id), lq);
    }

    const liveGroupDocs = await QuestionGroupModel.find({}).lean();
    const liveGroupMap = new Map<string, any>();
    for (const lg of liveGroupDocs) {
      liveGroupMap.set(lg._id.toString(), lg);
      if (lg.id) liveGroupMap.set(String(lg.id), lg);
    }

    const questionMap = new Map<string, any>();
    for (const [qId, snap] of candidateMap.entries()) {
      const liveQ = liveQuestionMap.get(qId);
      const isQuestionDeleted = !liveQ;

      // Group resolution: live group name if active, or snapshot group name if deleted
      const targetGroupId = String(liveQ?.groupId || snap.groupId || '');
      let groupName = (liveQ?.groupName || snap.groupName || 'General').trim();
      let isGroupDeleted = false;

      if (targetGroupId) {
        if (liveGroupMap.has(targetGroupId)) {
          groupName = liveGroupMap.get(targetGroupId).name.trim();
          isGroupDeleted = false;
        } else {
          isGroupDeleted = true;
        }
      } else {
        const found = liveGroupDocs.some((g) => g.name.toLowerCase() === groupName.toLowerCase());
        isGroupDeleted = !found;
      }

      const qType = liveQ
        ? (liveQ.answerType === 'multiple' ? 'Multiple Selection' : (liveQ.answerType === 'type' ? 'Type' : 'Single Selection'))
        : (snap.questionType || (snap.answerType === 'multiple' ? 'Multiple Selection' : (snap.answerType === 'type' ? 'Type' : 'Single Selection')));

      const rawAnsType = liveQ
        ? (liveQ.answerType || 'single')
        : (snap.answerType || (qType === 'Multiple Selection' ? 'multiple' : (qType === 'Type' ? 'type' : 'single')));

      const correctAns = liveQ ? (liveQ.correctAnswer ?? null) : (snap.correctAnswer ?? null);
      const correctAnsList = liveQ
        ? (Array.isArray(liveQ.correctAnswers) && liveQ.correctAnswers.length > 0
            ? liveQ.correctAnswers
            : (liveQ.correctAnswer ? [String(liveQ.correctAnswer)] : []))
        : (Array.isArray(snap.correctAnswers) && snap.correctAnswers.length > 0
            ? snap.correctAnswers
            : (snap.correctAnswer ? [String(snap.correctAnswer)] : []));

        const isRanking = Boolean(
          liveQ
            ? (liveQ.isRanking || liveQ.isRankingQuestion || String(liveQ.questionType || '').toLowerCase() === 'ranking')
            : (snap.isRanking || snap.isRankingQuestion || String(snap.questionType || '').toLowerCase() === 'ranking')
        );

        questionMap.set(qId, {
          id: qId,
          questionId: qId,
          groupId: targetGroupId,
          groupName,
          isGroupDeleted,
          isQuestionDeleted,
          difficulty: (liveQ ? liveQ.difficulty : snap.difficulty) || 'Medium',
          content: (liveQ ? liveQ.content : snap.content) || 'Question',
          points: liveQ ? (liveQ.points != null ? Number(liveQ.points) : null) : (snap.points != null ? Number(snap.points) : null),
          timeAllowedSeconds: liveQ
            ? (liveQ.timeSeconds != null ? Number(liveQ.timeSeconds) : null)
            : (snap.timeAllowedSeconds != null ? Number(snap.timeAllowedSeconds) : (snap.timeSeconds != null ? Number(snap.timeSeconds) : null)),
          timeSeconds: liveQ
            ? (liveQ.timeSeconds != null ? Number(liveQ.timeSeconds) : null)
            : (snap.timeSeconds != null ? Number(snap.timeSeconds) : (snap.timeAllowedSeconds != null ? Number(snap.timeAllowedSeconds) : null)),
          options: liveQ ? (liveQ.options || []) : (snap.options || []),
          answerType: rawAnsType,
          isRanking,
          isRankingQuestion: isRanking,
          questionType: isRanking ? 'Ranking' : qType,
          correctAnswer: correctAns,
          correctAnswers: correctAnsList,
          scoringGuide: liveQ?.scoringGuide || snap.scoringGuide || snap.metadata?.scoringGuide,
          expectedResponse: liveQ?.expectedResponse || snap.expectedResponse || snap.metadata?.expectedResponse,
          enableWrittenExplanation: liveQ
            ? Boolean(liveQ.enableWrittenExplanation !== undefined ? liveQ.enableWrittenExplanation : (liveQ.metadata?.enableWrittenExplanation ?? snap.enableWrittenExplanation))
            : Boolean(snap.enableWrittenExplanation !== undefined ? snap.enableWrittenExplanation : snap.metadata?.enableWrittenExplanation),
          defaultInput: liveQ?.defaultInput !== undefined
            ? Boolean(liveQ.defaultInput)
            : (snap.defaultInput !== undefined ? Boolean(snap.defaultInput) : true),
          metadata: (liveQ ? liveQ.metadata : snap.metadata) || {},
          images: normalizeHistoryImages(
            Array.isArray(snap.images) && snap.images.length > 0
              ? snap.images
              : Array.isArray(liveQ?.images) && liveQ.images.length > 0
              ? liveQ.images
              : []),
          imageLayout:
            snap.imageLayout && snap.imageLayout !== 'auto'
              ? snap.imageLayout
              : liveQ?.imageLayout || 'auto',
        });
    }

    // Filter out deleted questions so only remaining valid questions appear in history & preview
    const historicalQuestions = Array.from(questionMap.values()).filter((q) => !q.isQuestionDeleted);

    // Build question summary breakdown: Group -> Difficulty -> count
    const questionSummaryMap = new Map<string, { diffMap: Map<string, number>; isGroupDeleted: boolean }>();
    for (const q of historicalQuestions) {
      const g = q.groupName || 'General';
      const d = q.difficulty || 'Medium';
      if (!questionSummaryMap.has(g)) {
        questionSummaryMap.set(g, { diffMap: new Map(), isGroupDeleted: false });
      }
      const entry = questionSummaryMap.get(g)!;
      if (q.isGroupDeleted) {
        entry.isGroupDeleted = true;
      }
      entry.diffMap.set(d, (entry.diffMap.get(d) || 0) + 1);
    }

    const questionSummary: Array<{
      groupName: string;
      isGroupDeleted?: boolean;
      difficulties: Array<{ difficulty: string; count: number }>;
    }> = [];

    for (const [g, entry] of questionSummaryMap.entries()) {
      const standardOrder = ['Easy', 'Medium', 'Hard'];
      const diffKeys = Array.from(entry.diffMap.keys());
      const sortedKeys = [
        ...standardOrder.filter((d) => diffKeys.includes(d)),
        ...diffKeys.filter((d) => !standardOrder.includes(d)),
      ];
      questionSummary.push({
        groupName: g,
        isGroupDeleted: entry.isGroupDeleted,
        difficulties: sortedKeys.map((d) => ({
          difficulty: d,
          count: entry.diffMap.get(d) || 0,
        })),
      });
    }

    // School counts summary
    const schoolCountsMap = new Map<string, number>();
    for (const st of studentsStatus) {
      const sName = st.schoolName || history.schoolName || 'School';
      schoolCountsMap.set(sName, (schoolCountsMap.get(sName) || 0) + 1);
    }
    const schoolCounts = Array.from(schoolCountsMap.entries()).map(([schoolName, count]) => ({ schoolName, count }));

    const effectivePublishTime = history.publishedAt || history.updatedAt || history.createdAt || pubTest?.publishedAt || pubTest?.updatedAt || pubTest?.createdAt;
    return res.json({
      ...history,
      shuffle: Boolean(pubTest?.shuffle ?? history.shuffle),
      startDate: history.startDate || pubTest?.startDate || history.date,
      startTime: to12Hour(history.startTime || pubTest?.startTime || history.time || '12:00 AM'),
      endDate: history.endDate || pubTest?.endDate || '',
      endTime: to12Hour(history.endTime || pubTest?.endTime || '11:59 PM'),
      publishedAt: effectivePublishTime,
      updatedAt: history.updatedAt || pubTest?.updatedAt || effectivePublishTime,
      createdAt: effectivePublishTime,
      ...publicationStatus(pubTest ?? history),
      targets: resolvedTargets,
      schoolCounts,
      studentsStatus,
      completedStudents,
      notCompletedStudents,
      questionsSnapshot: storedSnapshot.map(normalizeSnapshotImages),
      questions: historicalQuestions,
      questionSummary,
      totalQuestionsCount: historicalQuestions.length,
    });
  } catch (err: any) {
    return next(internalHttpError('Failed to fetch publish history detail', 'PUBLISH_HISTORY_DETAIL_FAILED', err));
  }
});

// Write only the document that owns the effective status, including on standalone MongoDB.
const changePublicationStatus = (isPaused: boolean) => async (req: Request, res: Response, next: express.NextFunction) => {
  const { publishId } = req.params;
  const status = publicationStatus({ isPaused });
  try {
    const update = { $set: status };
    const publication = await PublishedTestModel.findByIdAndUpdate(publishId, update, { new: true });
    const record = publication ?? await PublishHistoryModel.findOneAndUpdate({ publishId }, update, { new: true });
    if (!record) return res.status(404).json({ error: 'Assessment not found' });

    const name = record.publishName || publishId;
    return res.json({
      success: true,
      ...status,
      message: isPaused ? 'Assessment ' + name + ' is now temporarily paused.' : 'Assessment ' + name + ' has been resumed.',
    });
  } catch (err) {
    return next(isPaused
      ? internalHttpError('Failed to pause assessment', 'ASSESSMENT_PAUSE_FAILED', err)
      : internalHttpError('Failed to resume assessment', 'ASSESSMENT_RESUME_FAILED', err));
  }
};

router.post('/publish-history/:publishId/pause', authenticate, requireRole('super_admin'), changePublicationStatus(true));
router.post('/publish-history/:publishId/resume', authenticate, requireRole('super_admin'), changePublicationStatus(false));

// Delete an Assessment (Super Admin Only)
const handleDeletePublishedAssessment = async (req: Request, res: Response, next: express.NextFunction) => {
  let session: mongoose.ClientSession | undefined;
  try {
    const { publishId } = req.params;
    session = await mongoose.startSession();
    let assessmentName = publishId;
    let deletedAssignmentsCount = 0;
    await session.withTransaction(async () => {
    const pubTest = await PublishedTestModel.findById(publishId).session(session!);
    const history = await PublishHistoryModel.findOne({ publishId }, { studentsStatus: 0 }).session(session!);

    if (!pubTest && !history) {
      throw Object.assign(new Error('Published assessment not found for deletion'), { statusCode: 404 });
    }

    assessmentName = history?.publishName || pubTest?.publishName || publishId;

    await PublishHistoryStudentsModel.deleteMany({ publishId }, { session });
    const deletedAssignments = await StudentTestAssignmentModel.deleteMany({ publishedTestId: publishId }, { session });
    deletedAssignmentsCount = deletedAssignments.deletedCount || 0;

    const deletedHistory = await PublishHistoryModel.deleteOne({ publishId }, { session });
    const deletedPublication = await PublishedTestModel.deleteOne({ _id: publishId }, { session });
    if ((history && deletedHistory.deletedCount !== 1) || (pubTest && deletedPublication.deletedCount !== 1)) {
      throw new Error('Published assessment records changed during deletion.');
    }
    });

    return res.json({
      success: true,
      message: `Assessment '${assessmentName}' and all associated student assignments deleted successfully.`,
      deletedAssignmentsCount,
    });
  } catch (err: any) {
    if (err?.statusCode === 404) return res.status(404).json({ error: err.message });
    return next(internalHttpError('Failed to delete assessment', 'ASSESSMENT_DELETE_FAILED', err));
  } finally {
    if (session) {
      try {
        await session.endSession();
      } catch {
        console.error(JSON.stringify({ timestamp: new Date().toISOString(), event: 'assessment_delete_session_end_failed', requestId: (req as Request & { requestId?: string }).requestId }));
      }
    }
  }
};

router.delete('/publish-history/:publishId', authenticate, requireRole('super_admin'), handleDeletePublishedAssessment);
router.delete('/published-tests/:publishId', authenticate, requireRole('super_admin'), handleDeletePublishedAssessment);
  return router;
}
