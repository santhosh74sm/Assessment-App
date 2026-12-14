import express from 'express';
import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import {
  UserModel,
  SchoolModel,
  QuestionGroupModel,
  QuestionModel,
  PublishedTestModel,
  StudentTestAssignmentModel,
  PublishHistoryModel,
} from '../../database/models.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import {
  computeStudentInsights,
  selectRandomQuestionsForRuleEngine,
} from '../services/randomEngine.ts';
import { to12Hour, to24Hour, toISODate } from '../../shared/date-time/format.ts';
import { istScheduleToUtc } from '../../shared/date-time/schedule.ts';
import type { Question, QuestionAttemptLog } from '../types.ts';

export interface RawTargetInput {
  schoolId?: unknown;
  schoolIds?: unknown;
  schoolName?: unknown;
  schoolNames?: unknown;
  classes?: unknown;
  className?: unknown;
  sections?: unknown;
  studentIds?: unknown;
  isAllSchools?: boolean;
  [key: string]: unknown;
}

export interface TargetStudentLean {
  _id: unknown;
  uniqueStudentId?: string;
  studentName?: string;
  schoolId?: string;
  schoolName?: string;
  className?: string;
  section?: string;
  username?: string;
}

interface PublishingRouteHelpers {
  parseJson2MiB: express.RequestHandler;
  parseJson5MiB: express.RequestHandler;
  parseStudentListPagination: (
    rawPage: unknown,
    rawPageSize: unknown,
    res: express.Response,
  ) => { page: number; pageSize: number; offset: number } | null;
  escapeRegExp: (value: string) => string;
  formatDoc: <T = any>(doc: unknown) => T;
  formatDocs: <T = any>(docs: unknown) => T[];
  canonicalizeRequestValue: (value: unknown) => unknown;
}

export function createPublishingRouter({
  parseJson2MiB,
  parseJson5MiB,
  parseStudentListPagination,
  escapeRegExp,
  formatDoc,
  formatDocs,
  canonicalizeRequestValue,
}: PublishingRouteHelpers) {
  const router = express.Router();
// ==========================================
// 5. PUBLISH ASSESSMENT & TARGET METADATA
// ==========================================

type NormalizedPublishTarget = {
  targetIndex: number;
  schoolIds: string[];
  classes: string[];
  className: string;
  sections: string[];
  studentIds: string[];
};

type PublishTargetValidationResult =
  | { valid: false; error: string }
  | {
      valid: true;
      normalizedTargets: NormalizedPublishTarget[];
      targetStudentsMap?: TargetStudentLean[][];
    };

// Helper to validate target configurations and detect duplicates/overlaps
async function validatePublishTargets(
  rawTargets: RawTargetInput[] | unknown[],
  options: { collectStudents?: boolean; session?: mongoose.ClientSession } = {}
): Promise<PublishTargetValidationResult> {
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
    return { valid: false, error: 'At least one target configuration is required.' };
  }

  const normalizedTargets: NormalizedPublishTarget[] = [];

  for (let i = 0; i < rawTargets.length; i++) {
    const t = (rawTargets[i] && typeof rawTargets[i] === 'object' ? rawTargets[i] : {}) as RawTargetInput;
    let sIds: string[] = [];
    if (Array.isArray(t.schoolIds) && t.schoolIds.length > 0) {
      sIds = t.schoolIds.map((s: unknown) => String(s).trim()).filter(Boolean);
    } else if (t.schoolId) {
      sIds = Array.isArray(t.schoolId)
        ? t.schoolId.map((s: unknown) => String(s).trim()).filter(Boolean)
        : [String(t.schoolId).trim()].filter(Boolean);
    }

    if (sIds.length === 0) {
      return { valid: false, error: `Target ${i + 1}: Please select at least one target school workspace.` };
    }

    if (sIds.some((s) => s.toUpperCase() === 'ALL' || s.toUpperCase() === 'ALL_SCHOOLS')) {
      const allSchoolsQuery = SchoolModel.find({}, { _id: 1 });
      if (options.session) allSchoolsQuery.session(options.session);
      const allSchools = await allSchoolsQuery;
      sIds = allSchools.map((s) => s._id.toString());
    }

    let classList: string[] = [];
    if (Array.isArray(t.classes)) {
      classList = t.classes.map((c: unknown) => String(c).trim()).filter(Boolean);
    } else if (typeof t.className === 'string') {
      classList = t.className
        .split(',')
        .map((c: string) => c.trim())
        .filter(Boolean);
    }

    // Filter out 'ALL' and 'All Classes'
    classList = classList.filter(
      (c) => c.toUpperCase() !== 'ALL' && c.toLowerCase() !== 'all classes'
    );

    let secList: string[] = [];
    if (Array.isArray(t.sections)) {
      secList = Array.from(new Set(t.sections.map((s: unknown) => String(s).trim().toUpperCase()).filter(Boolean)));
    }

    let studentIdList: string[] = [];
    if (Array.isArray(t.studentIds)) {
      studentIdList = Array.from(
        new Set(
          t.studentIds
            .map((s: unknown) => String(s).trim())
            .filter((s: string) => s && s.toUpperCase() !== 'ALL')
        )
      );
    }

    normalizedTargets.push({
      targetIndex: i + 1,
      schoolIds: sIds,
      classes: classList,
      className: classList.length === 1 ? classList[0] : classList.join(', '),
      sections: secList,
      studentIds: studentIdList,
    });
  }

  // 1. Check for Exact Duplicate Targets
  for (let i = 0; i < normalizedTargets.length; i++) {
    for (let j = i + 1; j < normalizedTargets.length; j++) {
      const t1 = normalizedTargets[i];
      const t2 = normalizedTargets[j];

      const s1 = [...t1.schoolIds].sort().join(',');
      const s2 = [...t2.schoolIds].sort().join(',');
      const c1 = [...t1.classes].map((c) => c.toLowerCase()).sort().join(',');
      const c2 = [...t2.classes].map((c) => c.toLowerCase()).sort().join(',');
      const sec1 = [...t1.sections].sort().join(',');
      const sec2 = [...t2.sections].sort().join(',');
      const stu1 = [...(t1.studentIds || [])].sort().join(',');
      const stu2 = [...(t2.studentIds || [])].sort().join(',');

      if (s1 === s2 && c1 === c2 && sec1 === sec2 && stu1 === stu2) {
        return {
          valid: false,
          error: `Duplicate Target Detected: Target ${t1.targetIndex} and Target ${t2.targetIndex} are exact duplicates with identical School(s), Class(es), Section(s), and Student(s). Please remove or edit one of the duplicate targets.`,
        };
      }
    }
  }

  // 2. Query actual students from MongoDB Atlas for each target
  const collectStudents = options.collectStudents !== false;
  const targetStudentsMap: TargetStudentLean[][] | undefined = collectStudents ? [] : undefined;
  const studentTargetMap = new Map<string, {
    targetIndices: number[];
    sample: Pick<TargetStudentLean, 'studentName' | 'uniqueStudentId' | 'className' | 'section'>;
  }>();
  const conflictingPairs = new Map<string, {
    tA: number;
    tB: number;
    count: number;
    samples: string[];
  }>();

  for (let i = 0; i < normalizedTargets.length; i++) {
    const t = normalizedTargets[i];
    const q: Record<string, unknown> = {
      role: 'student',
      schoolId: { $in: t.schoolIds },
    };
    if (t.classes.length === 1) {
      q.className = { $regex: new RegExp(`^${escapeRegExp(t.classes[0])}$`, 'i') };
    } else if (t.classes.length > 1) {
      q.className = { $in: t.classes.map((c) => new RegExp(`^${escapeRegExp(c)}$`, 'i')) };
    }
    if (t.sections.length > 0) {
      q.section = { $in: t.sections };
    }
    if (t.studentIds && t.studentIds.length > 0) {
      const validObjIds = t.studentIds.filter((id: string) => mongoose.Types.ObjectId.isValid(id));
      q.$or = [
        { uniqueStudentId: { $in: t.studentIds } },
        { _id: { $in: validObjIds } },
        { username: { $in: t.studentIds } },
      ];
    }
    const targetStudents: TargetStudentLean[] | undefined = collectStudents ? [] : undefined;
    let lastId: mongoose.Types.ObjectId | undefined;
    while (true) {
      const batchQuery = lastId ? { $and: [q, { _id: { $gt: lastId } }] } : q;
      const studentQuery = UserModel.find(batchQuery, {
        _id: 1, uniqueStudentId: 1, studentName: 1, schoolId: 1, schoolName: 1, className: 1, section: 1,
      }).sort({ _id: 1 }).limit(500);
      if (options.session) studentQuery.session(options.session);
      const batch = await studentQuery.lean() as TargetStudentLean[];
      if (batch.length === 0) break;

      if (targetStudents) targetStudents.push(...batch);
      for (const student of batch) {
        const studentKey = String(student.uniqueStudentId || student._id).trim();
        let entry = studentTargetMap.get(studentKey);
        if (!entry) {
          entry = {
            targetIndices: [],
            sample: {
              studentName: student.studentName,
              uniqueStudentId: student.uniqueStudentId,
              className: student.className,
              section: student.section,
            },
          };
          studentTargetMap.set(studentKey, entry);
        }

        entry.targetIndices.push(t.targetIndex);
      }

      lastId = batch[batch.length - 1]._id as mongoose.Types.ObjectId;
      if (batch.length < 500) break;
    }
    if (targetStudents && targetStudentsMap) targetStudentsMap.push(targetStudents);
  }

  // 3. Detect Student-Level Overlaps using compact identity memberships.
  for (const entry of studentTargetMap.values()) {
    for (let a = 0; a < entry.targetIndices.length; a++) {
      for (let b = a + 1; b < entry.targetIndices.length; b++) {
        const tA = entry.targetIndices[a];
        const tB = entry.targetIndices[b];
        const pairKey = `${tA}-${tB}`;
        if (!conflictingPairs.has(pairKey)) {
          conflictingPairs.set(pairKey, { tA, tB, count: 0, samples: [] });
        }
        const pair = conflictingPairs.get(pairKey)!;
        pair.count += 1;
        if (pair.samples.length < 3) {
          const sample = entry.sample;
          pair.samples.push(
            `${sample.studentName || sample.uniqueStudentId} (${sample.className || 'Class'} Sec ${sample.section || 'All'})`
          );
        }
      }
    }
  }

  if (conflictingPairs.size > 0) {
    const conflictMsgs: string[] = [];
    for (const [_, info] of conflictingPairs.entries()) {
      const sampleNames = info.samples.join(', ');
      conflictMsgs.push(
        `Target ${info.tA} and Target ${info.tB} overlap: ${info.count} student(s) would be assigned more than once (e.g. ${sampleNames}).`
      );
    }
    return {
      valid: false,
      error: `Overlapping Targets Detected: ${conflictMsgs.join(' ')} Please adjust your target configurations to avoid assigning the same students multiple times.`,
    };
  }

  // 4. Also check Logical Overlap (e.g. in case schools currently have no registered students yet)
  for (let i = 0; i < normalizedTargets.length; i++) {
    for (let j = i + 1; j < normalizedTargets.length; j++) {
      const t1 = normalizedTargets[i];
      const t2 = normalizedTargets[j];

      const sharedSchools = t1.schoolIds.filter((id) => t2.schoolIds.includes(id));
      if (sharedSchools.length > 0) {
        const classOverlap =
          t1.classes.length === 0 ||
          t2.classes.length === 0 ||
          t1.classes.some((c) => t2.classes.map((x) => x.toLowerCase()).includes(c.toLowerCase()));
        const sectionOverlap =
          t1.sections.length === 0 ||
          t2.sections.length === 0 ||
          t1.sections.some((sec) => t2.sections.includes(sec));

        const studentOverlap =
          !t1.studentIds?.length ||
          !t2.studentIds?.length ||
          t1.studentIds.includes('ALL') ||
          t2.studentIds.includes('ALL') ||
          t1.studentIds.some((id: string) => t2.studentIds!.includes(id));

        if (classOverlap && sectionOverlap && studentOverlap) {
          const c1Desc = t1.classes.length > 0 ? t1.classes.join(' + ') : 'All Classes';
          const c2Desc = t2.classes.length > 0 ? t2.classes.join(' + ') : 'All Classes';
          return {
            valid: false,
            error: `Target Conflict Detected: Target ${t1.targetIndex} and Target ${t2.targetIndex} have overlapping criteria on common school(s), class (${c1Desc} vs ${c2Desc}), sections, and students. Please refine them to be mutually exclusive.`,
          };
        }
      }
    }
  }

  return {
    valid: true,
    normalizedTargets,
    ...(targetStudentsMap ? { targetStudentsMap } : {}),
  };
}

router.post('/publish/validate-targets', authenticate, requireRole('super_admin'), parseJson2MiB, async (req: Request, res: Response) => {
  try {
    const { targets } = req.body;
    const result = await validatePublishTargets(targets, { collectStudents: false });
    if (!result.valid) {
      return res.status(400).json({ valid: false, error: result.error });
    }
    return res.json({ valid: true, message: 'All target configurations are valid and conflict-free.' });
  } catch (err: any) {
    return res.status(500).json({ valid: false, error: 'Failed to validate targets' });
  }
});

// Dynamic Class List for Target Configuration
// Fetches unique classes from actual students in MongoDB Atlas matching selected school(s)
router.get('/target-classes', authenticate, async (req: Request, res: Response) => {
  try {
    const { schoolIds } = req.query as { schoolIds?: string };

    let schoolIdList: string[] = [];
    if (schoolIds) {
      schoolIdList = schoolIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }

    if (schoolIdList.some((s) => s.toUpperCase() === 'ALL' || s.toUpperCase() === 'ALL_SCHOOLS')) {
      const allSchools = await SchoolModel.find({}, { _id: 1 });
      schoolIdList = allSchools.map((s: any) => s._id.toString());
    }

    // Role-based restrictions if not super_admin
    if (req.user!.role === 'school_admin' || req.user!.role === 'student') {
      if (req.user!.schoolId) {
        schoolIdList = [req.user!.schoolId];
      }
    }

    if (schoolIdList.length === 0) {
      return res.json({ classes: [] });
    }

    const query: any = {
      role: 'student',
      schoolId: { $in: schoolIdList },
    };

    const rawClasses = await UserModel.distinct('className', query);

    const cleanClasses = Array.from(
      new Set(
        rawClasses
          .filter((c: any) => typeof c === 'string' && c.trim().length > 0)
          .map((c: string) => c.trim())
      )
    ).sort((a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

    return res.json({ classes: cleanClasses });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to fetch dynamic classes' });
  }
});

// Dynamic Section List for Target Configuration
// Fetches unique sections from actual students in MongoDB Atlas matching selected school(s) and optional class(es)
router.get('/target-sections', authenticate, async (req: Request, res: Response) => {
  try {
    const { schoolIds, className, classes } = req.query as {
      schoolIds?: string;
      className?: string;
      classes?: string;
    };

    let schoolIdList: string[] = [];
    if (schoolIds) {
      schoolIdList = schoolIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }

    if (schoolIdList.some((s) => s.toUpperCase() === 'ALL' || s.toUpperCase() === 'ALL_SCHOOLS')) {
      const allSchools = await SchoolModel.find({}, { _id: 1 });
      schoolIdList = allSchools.map((s: any) => s._id.toString());
    }

    // Role-based restrictions if not super_admin
    if (req.user!.role === 'school_admin' || req.user!.role === 'student') {
      if (req.user!.schoolId) {
        schoolIdList = [req.user!.schoolId];
      }
    }

    if (schoolIdList.length === 0) {
      return res.json({ sections: [] });
    }

    const query: any = {
      role: 'student',
      schoolId: { $in: schoolIdList },
    };

    let classList: string[] = [];
    if (classes) {
      classList = classes
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
    } else if (className) {
      classList = [className.trim()].filter(Boolean);
    }

    classList = classList.filter(
      (c) => c.toUpperCase() !== 'ALL' && c.toLowerCase() !== 'all classes'
    );

    if (classList.length === 1) {
      query.className = { $regex: new RegExp(`^${escapeRegExp(classList[0])}$`, 'i') };
    } else if (classList.length > 1) {
      query.className = {
        $in: classList.map((c) => new RegExp(`^${escapeRegExp(c)}$`, 'i')),
      };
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
    return res.status(500).json({ error: 'Failed to fetch dynamic sections' });
  }
});

// Dynamic Student List for Target Configuration
// Fetches students from MongoDB Atlas matching selected school(s), class(es), and section(s)
// SEC-HIGH-01: Block student role from accessing student enumeration endpoints
router.get('/target-students', authenticate, async (req: Request, res: Response) => {
  try {
    if (req.user!.role === 'student') {
      return res.status(403).json({ error: 'Access forbidden: Insufficient permissions' });
    }

    const pagination = parseStudentListPagination(req.query.page, req.query.pageSize, res);
    if (!pagination) return;
    const { page, pageSize, offset } = pagination;

    const { schoolIds, classes, sections, search, selectedIds } = req.query as {
      schoolIds?: string;
      classes?: string;
      sections?: string;
      search?: string;
      selectedIds?: string;
    };
    let schoolIdList: string[] = [];
    if (req.user!.role === 'school_admin') {
      const authenticatedSchoolId = req.user!.schoolId?.trim();
      if (
        !authenticatedSchoolId ||
        !mongoose.Types.ObjectId.isValid(authenticatedSchoolId) ||
        !(await SchoolModel.exists({ _id: authenticatedSchoolId }))
      ) {
        return res.status(403).json({ error: 'Access forbidden: Insufficient permissions' });
      }
      schoolIdList = [authenticatedSchoolId];
    } else {
      if (schoolIds) {
        schoolIdList = schoolIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }

      if (schoolIdList.some((s) => s.toUpperCase() === 'ALL' || s.toUpperCase() === 'ALL_SCHOOLS')) {
        const allSchools = await SchoolModel.find({}, { _id: 1 });
        schoolIdList = allSchools.map((s: any) => s._id.toString());
      }
    }

    if (schoolIdList.length === 0) {
      return res.json({ students: [], pagination: { page, pageSize, total: 0, totalPages: 0 } });
    }

    const query: any = {
      role: 'student',
      schoolId: { $in: schoolIdList },
    };

    let classList: string[] = [];
    if (classes) {
      classList = classes
        .split(',')
        .map((c) => c.trim())
        .filter((c) => c && c.toUpperCase() !== 'ALL' && c.toLowerCase() !== 'all classes');
    }

    if (classList.length === 1) {
      query.className = { $regex: new RegExp(`^${escapeRegExp(classList[0])}$`, 'i') };
    } else if (classList.length > 1) {
      query.className = {
        $in: classList.map((c) => new RegExp(`^${escapeRegExp(c)}$`, 'i')),
      };
    }

    let sectionList: string[] = [];
    if (sections) {
      sectionList = sections
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s && s !== 'ALL' && s !== 'ALL SECTIONS');
    }

    if (sectionList.length === 1) {
      query.section = { $regex: new RegExp(`^${escapeRegExp(sectionList[0])}$`, 'i') };
    } else if (sectionList.length > 1) {
      query.section = {
        $in: sectionList.map((s) => new RegExp(`^${escapeRegExp(s)}$`, 'i')),
      };
    }

    const criteriaQuery = { ...query };
    const requestedSelectedIds = selectedIds
      ? selectedIds.split(',').map((id) => id.trim()).filter(Boolean)
      : [];

    if (search?.trim()) {
      const q = escapeRegExp(search.trim());
      query.$or = [
        { studentName: { $regex: q, $options: 'i' } },
        { schoolAdmissionNumber: { $regex: q, $options: 'i' } },
        { uniqueStudentId: { $regex: q, $options: 'i' } },
        { username: { $regex: q, $options: 'i' } },
        { className: { $regex: q, $options: 'i' } },
        { section: { $regex: q, $options: 'i' } },
      ];
    }

    const validSelectedObjectIds = requestedSelectedIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    const selectionQuery = requestedSelectedIds.length > 0
      ? {
          $and: [
            criteriaQuery,
            {
              $or: [
                { uniqueStudentId: { $in: requestedSelectedIds } },
                { username: { $in: requestedSelectedIds } },
                { _id: { $in: validSelectedObjectIds } },
              ],
            },
          ],
        }
      : null;
    const [rawStudents, total, selectionTotal, matchingSelectedStudents] = await Promise.all([UserModel.find(query, {
      _id: 1,
      uniqueStudentId: 1,
      studentName: 1,
      schoolAdmissionNumber: 1,
      username: 1,
      className: 1,
      section: 1,
      schoolId: 1,
      schoolName: 1,
    }).sort({ studentName: 1, _id: 1 }).skip(offset).limit(pageSize),
    UserModel.countDocuments(query),
    search?.trim() ? UserModel.countDocuments(criteriaQuery) : UserModel.countDocuments(query),
    selectionQuery ? UserModel.find(selectionQuery, { _id: 1, uniqueStudentId: 1 }).lean() : Promise.resolve([]),
    ]);

    const formatted = formatDocs(rawStudents);
    const matchingIds = (matchingSelectedStudents as Array<{ _id: unknown; uniqueStudentId?: string }>).map((student) =>
      String(student.uniqueStudentId || student._id)
    );
    return res.json({
      students: formatted,
      pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      selectionTotal,
      matchingSelectedIds: matchingIds,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to fetch target students' });
  }
});

router.post('/publish', authenticate, requireRole('super_admin'), parseJson5MiB, async (req: Request, res: Response) => {
  try {
    const {
      publishName,
      publishMode,
      target,
      targets,
      startDate,
      startTime,
      endDate,
      endTime,
      selectedQuestionIds,
      randomCount,
      shuffle,
    } = req.body;

    const idempotencyKey = String(req.get('Idempotency-Key') || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return res.status(400).json({ error: 'A valid Idempotency-Key header is required to publish safely.' });
    }
    const requestFingerprint = crypto.createHash('sha256').update(JSON.stringify(canonicalizeRequestValue({
      publishName, publishMode, target, targets, startDate, startTime, endDate, endTime,
      selectedQuestionIds, randomCount, shuffle,
    }))).digest('hex');
    const previousRequest = await PublishedTestModel.findOne({ idempotencyKey });
    if (previousRequest) {
      if (previousRequest.requestFingerprint === requestFingerprint && previousRequest.publishState === 'FAILED') {
        // Repair a prior failed attempt by removing only records tied to this request before retrying.
        try {
          await StudentTestAssignmentModel.deleteMany({ publishedTestId: String(previousRequest._id) });
          await PublishHistoryModel.deleteOne({ publishId: String(previousRequest._id) });
          await PublishedTestModel.deleteOne({ _id: previousRequest._id, publishState: 'FAILED' });
          console.log(`[Publish Repair] Cleaned up prior failed attempt ${previousRequest._id} for safe retry.`);
        } catch (repairErr: any) {
          console.error(`[Publish Repair Error] Failed to clean up prior failed publish attempt for ${previousRequest._id}: ${repairErr?.message || repairErr}`);
          return res.status(500).json({ error: 'Failed to recover prior incomplete publishing attempt. Please retry shortly.' });
        }
      } else {
        if (previousRequest.requestFingerprint !== requestFingerprint) {
          return res.status(409).json({ error: 'This Idempotency-Key was already used for a different publication request.' });
        }
        if (previousRequest.publishState === 'COMPLETE') {
          const history = await PublishHistoryModel.findOne({ publishId: String(previousRequest._id) });
          const assignmentCount = await StudentTestAssignmentModel.countDocuments({ publishedTestId: String(previousRequest._id) });
          return res.status(200).json({
            message: `Assessment '${previousRequest.publishName}' was already published for this request.`,
            publishedTest: formatDoc(previousRequest),
            assignedStudentCount: assignmentCount,
            totalAssignedStudents: assignmentCount,
            historyRecordId: history?._id?.toString(),
            idempotentReplay: true,
          });
        }
        return res.status(409).json({ error: 'This publication request is still in progress. Retry with the same key shortly.' });
      }
    }

    const targetList = Array.isArray(targets) && targets.length > 0 ? targets : target ? [target] : [];

    if (!publishName || !publishMode || targetList.length === 0 || !startDate || !endDate) {
      return res.status(400).json({ error: 'Publish Name, Mode, at least one Target Configuration, and Dates are mandatory.' });
    }

    if (startDate && endDate && startDate !== 'Today' && endDate !== 'Open') {
      const startISO = `${toISODate(startDate)}T${to24Hour(startTime || '00:00')}`;
      const endISO = `${toISODate(endDate)}T${to24Hour(endTime || '23:59')}`;
      if (endISO <= startISO) {
        return res.status(400).json({ error: 'End Date & Time must be after Start Date & Time.' });
      }
    }

    if (publishMode === 'Selected Questions' && (!selectedQuestionIds || selectedQuestionIds.length === 0)) {
      return res.status(400).json({ error: 'Please select at least 1 question for Selected Questions mode.' });
    }

    if (publishMode === 'Random Questions') {
      const eligibleQDocs = await QuestionModel.find({ _id: { $in: selectedQuestionIds || [] } });
      const eligiblePool: Question[] = formatDocs(eligibleQDocs);
      if (eligiblePool.length === 0) {
        return res.status(400).json({ error: '0 eligible questions are available. Select at least one Group and Difficulty.' });
      }
      const count = Number(randomCount) || 0;
      if (count <= 0) {
        return res.status(400).json({ error: 'Please specify a valid number of questions per student.' });
      }
      if (count > eligiblePool.length) {
        return res.status(400).json({ error: `Only ${eligiblePool.length} eligible questions are available. You cannot assign ${count} questions per student.` });
      }
    }

    // Validate duplicate & overlapping targets across the assessment
    const validation = await validatePublishTargets(targetList);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    const allTargetSchoolIds = Array.from(
      new Set(validation.normalizedTargets!.flatMap((t) => t.schoolIds))
    );

    const schools = await SchoolModel.find({ _id: { $in: allTargetSchoolIds } });
    if (schools.length === 0) {
      return res.status(404).json({ error: 'Selected target school(s) not found.' });
    }

    const schoolMap = new Map<string, any>(schools.map((s: any) => [s._id.toString(), s]));

    // Deduplicate candidate students across all targets using uniqueStudentId / _id
    const uniqueStudentsMap = new Map<string, any>();
    for (const studentList of validation.targetStudentsMap!) {
      for (const student of studentList) {
        const key = String(student.uniqueStudentId || student._id).trim();
        if (!uniqueStudentsMap.has(key)) {
          uniqueStudentsMap.set(key, student);
        }
      }
    }

    const candidateStudents = Array.from(uniqueStudentsMap.values());
    if (candidateStudents.length === 0) {
      return res.status(400).json({ error: 'No students found matching the selected target criteria across all targets.' });
    }

    const allTargetSchoolNames = allTargetSchoolIds.map((id) => schoolMap.get(id)?.name || id);
    const combinedSchoolNames = allTargetSchoolNames.join(', ');
    const allTargetClasses = Array.from(
      new Set(
        validation.normalizedTargets!.flatMap((t) =>
          t.classes.length > 0 ? t.classes : ['All Classes']
        )
      )
    );
    const allTargetSections = Array.from(new Set(validation.normalizedTargets!.flatMap((t) => t.sections)));

    const targetsRecord = validation.normalizedTargets!.map((nt) => {
      const sNames = nt.schoolIds.map((id) => schoolMap.get(id)?.name || id);
      return {
        schoolIds: nt.schoolIds,
        schoolNames: sNames,
        classes: nt.classes.length > 0 ? nt.classes : ['All Classes'],
        sections: nt.sections,
        studentIds: nt.studentIds || [],
      };
    });

    const allQuestionsDocs = await QuestionModel.find({ _id: { $in: selectedQuestionIds || [] } });
    const allQuestions: Question[] = formatDocs(allQuestionsDocs);

    const eligibleQuestionsSnapshot = allQuestions
      .filter((q) => (selectedQuestionIds || []).includes(q.id))
      .map((q) => ({
        id: q.id,
        questionId: q.id,
        groupId: q.groupId,
        groupName: (q.groupName || 'General').trim(),
        difficulty: (q.difficulty || 'Medium').trim(),
        content: q.content,
        points: q.points != null ? Number(q.points) : null,
        timeAllowedSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
        timeSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
        options: q.options || [],
        answerType: q.answerType || 'single',
        isRanking: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
        isRankingQuestion: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
        questionType: q.questionType || (q.isRanking ? 'Ranking' : undefined),
        correctAnswer: q.correctAnswer ?? null,
        correctAnswers: Array.isArray(q.correctAnswers)
          ? q.correctAnswers
          : (Array.isArray(q.correctAnswer) ? q.correctAnswer : (q.correctAnswer ? [String(q.correctAnswer)] : [])),
        enableWrittenExplanation: Boolean(q.enableWrittenExplanation),
        defaultInput: q.defaultInput !== undefined ? Boolean(q.defaultInput) : true,
        scoringGuide: q.scoringGuide || q.metadata?.scoringGuide,
        expectedResponse: q.expectedResponse || q.metadata?.expectedResponse,
        metadata: q.metadata || {},
        pairs: q.metadata?.pairs || [],
        images: q.images || [],
        imageLayout: q.imageLayout || 'auto',
      }));

    const allTargetStudentIds = Array.from(
      new Set(validation.normalizedTargets!.flatMap((t) => t.studentIds || []))
    );

    // Pre-allocate target Published Test ID so in-memory assignment preparation can reference it before any database writes
    const newPublishId = new mongoose.Types.ObjectId();
    const publishedTestId = newPublishId.toString();

    // Pre-fetch past assignments only for candidate students if in Random mode
    const candidateStudentIds = candidateStudents.map((s) => s.uniqueStudentId).filter(Boolean);
    const pastAssignmentsDocs = publishMode === 'Random Questions' && candidateStudentIds.length > 0
      ? await StudentTestAssignmentModel.find(
          { studentId: { $in: candidateStudentIds } },
          { studentId: 1, questions: 1, status: 1, scoreOutOf100: 1, startedAt: 1, completedAt: 1 }
        )
      : [];
    const pastAssignments = formatDocs(pastAssignmentsDocs);

    // Prepare each student's ordered question selection once so transaction retries
    // reuse the exact same random selection and shuffle order.
    const questionSelectionPlans: string[][] = [];
    const questionMap = new Map(allQuestions.map((q) => [q.id, q]));
    for (const student of candidateStudents) {
      let studentQuestionList: Question[] = [];

      if (publishMode === 'Selected Questions') {
        const orderedQuestions = (selectedQuestionIds || [])
          .map((id: string) => questionMap.get(id))
          .filter(Boolean) as Question[];

        if (shuffle) {
          studentQuestionList = [...orderedQuestions];
          for (let i = studentQuestionList.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [studentQuestionList[i], studentQuestionList[j]] = [studentQuestionList[j], studentQuestionList[i]];
          }
        } else {
          studentQuestionList = [...orderedQuestions];
        }
      } else {
        const insights = computeStudentInsights(student.uniqueStudentId!, pastAssignments);
        const candidatePool = allQuestions.filter((q) => (selectedQuestionIds || []).includes(q.id));
        studentQuestionList = selectRandomQuestionsForRuleEngine(
          Number(randomCount) || 5,
          candidatePool.length > 0 ? candidatePool : allQuestions,
          insights
        );
      }

      questionSelectionPlans.push(studentQuestionList.map((q) => q.id));
    }

    // Build full assignment documents only for the active insertion batch.
    const ASSIGNMENT_BATCH_SIZE = 100;
    const buildAssignmentBatch = (startIndex: number) => {
      const assignments: any[] = [];
      const endIndex = Math.min(startIndex + ASSIGNMENT_BATCH_SIZE, candidateStudents.length);
      for (let i = startIndex; i < endIndex; i++) {
        const student = candidateStudents[i];
        const studentQuestionList = questionSelectionPlans[i]
          .map((questionId) => questionMap.get(questionId))
          .filter(Boolean) as Question[];
        const questionLogs: QuestionAttemptLog[] = studentQuestionList.map((q: any) => ({
          questionId: q.id,
          groupName: q.groupName,
          difficulty: q.difficulty,
          questionType: q.questionType || (q.isRanking || q.isRankingQuestion ? 'Ranking' : undefined),
          answerType: q.answerType || 'single',
          isRanking: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
          isRankingQuestion: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
          content: q.content,
          points: q.points != null ? Number(q.points) : null,
          studentAnswer: null,
          writtenExplanation: '',
          enableWrittenExplanation: Boolean(q.enableWrittenExplanation),
          defaultInput: q.defaultInput !== undefined ? Boolean(q.defaultInput) : true,
          correctAnswer: q.correctAnswer ?? null,
          correctAnswers: Array.isArray(q.correctAnswers)
            ? q.correctAnswers
            : (Array.isArray(q.correctAnswer) ? q.correctAnswer : (q.correctAnswer ? [String(q.correctAnswer)] : [])),
          isCorrect: false,
          timeAllowedSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
          timeSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
          timeTakenSeconds: 0,
          earnedPoints: 0,
          scoringGuide: q.scoringGuide || q.metadata?.scoringGuide,
          expectedResponse: q.expectedResponse || q.metadata?.expectedResponse,
          options: q.options || [],
          metadata: q.metadata || {},
          images: q.images || [],
          imageLayout: q.imageLayout || 'auto',
        }));
        const stSchool = schoolMap.get(student.schoolId);

        assignments.push({
          publishedTestId,
          publishName: publishName.trim(),
          studentId: student.uniqueStudentId!,
          studentName: student.studentName || '',
          schoolAdmissionNumber: student.schoolAdmissionNumber || '',
          schoolId: student.schoolId,
          schoolName: stSchool ? stSchool.name : (student.schoolName || ''),
          className: student.className || '',
          section: student.section || '',
          status: 'NOT_STARTED',
          totalQuestions: questionLogs.length,
          correctCount: 0,
          wrongCount: 0,
          totalPointsEarned: 0,
          scoreOutOf100: 0,
          totalTimeTakenSeconds: 0,
          questions: questionLogs,
        });
      }
      return assignments;
    };

    // Multi-Document Transaction Execution & Fallback Strategy:
    // When supported by MongoDB deployment (ReplicaSet / Atlas), groups PublishedTest,
    // StudentTestAssignment, and PublishHistory writes atomically.
    // If transactions are unsupported or disabled, falls back to resilient non-transactional
    // writes with logged compensatory cleanup and recoverable failure state.
    const isTxDisabled =
      process.env.DISABLE_MONGO_TRANSACTIONS === 'true' ||
      ((process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test') &&
        req.get('X-Test-Disable-Transactions') === 'true');

    let useTransaction = !isTxDisabled;
    let session: mongoose.ClientSession | null = null;

    if (useTransaction) {
      try {
        session = await mongoose.startSession();
      } catch (sessErr: any) {
        console.warn(`[Publish] Unable to start MongoDB session (${sessErr?.message || sessErr}). Falling back to non-transactional writes.`);
        session = null;
        useTransaction = false;
      }
    }

    const executePublishWrites = async (activeSession: mongoose.ClientSession | null) => {
      const sessionOptions = activeSession ? { session: activeSession } : undefined;

      // 1. Create Published Test Record with targets array (fresh instance per attempt)
      const pubDoc = new PublishedTestModel({
        _id: newPublishId,
        idempotencyKey,
        requestFingerprint,
        publishState: 'PUBLISHING',
        publishName: publishName.trim(),
        publishMode,
        target: {
          schoolId: allTargetSchoolIds[0] || '',
          schoolIds: allTargetSchoolIds,
          schoolName: combinedSchoolNames,
          schoolNames: allTargetSchoolNames,
          classes: allTargetClasses,
          sections: allTargetSections,
          studentIds: allTargetStudentIds,
        },
        targets: targetsRecord,
        startDate,
        startTime: to12Hour(startTime || '12:00 AM'),
        endDate,
        endTime: to12Hour(endTime || '11:59 PM'),
        startAtUtc: istScheduleToUtc(startDate, to12Hour(startTime || '12:00 AM')),
        endAtUtc: istScheduleToUtc(endDate, to12Hour(endTime || '11:59 PM')),
        questionIds: selectedQuestionIds || [],
        questionsSnapshot: eligibleQuestionsSnapshot,
        randomCount: randomCount ? Number(randomCount) : undefined,
        shuffle: Boolean(shuffle),
        createdBy: req.user!.username,
        status: 'ACTIVE',
        isPaused: false,
        publishedAt: new Date(),
      });
      await pubDoc.save(sessionOptions);

      // Controlled failure injection for testing (active strictly in test environment)
      if (process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test') {
        const failAt = req.get('X-Test-Fail-At');
        if (failAt === 'assignments' || failAt === 'abort' || failAt === 'cleanup_assignments') {
          throw new Error(`[Test Injection] Controlled failure during student assignment insertion (mode: ${failAt})`);
        }
      }

      // 2. Insert student assignments into MongoDB
      for (let startIndex = 0; startIndex < candidateStudents.length; startIndex += ASSIGNMENT_BATCH_SIZE) {
        // Each retry builds fresh documents from the stable question plan, so retain only this batch.
        const assignmentsToInsert = buildAssignmentBatch(startIndex);
        if (activeSession) {
          await StudentTestAssignmentModel.insertMany(assignmentsToInsert, { session: activeSession, ordered: true });
        } else {
          await StudentTestAssignmentModel.insertMany(assignmentsToInsert, { ordered: true });
        }
      }

      // Controlled failure injection for history (active strictly in test environment)
      if (process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test') {
        const failAt = req.get('X-Test-Fail-At');
        if (failAt === 'history') {
          throw new Error('[Test Injection] Controlled failure during PublishHistory creation');
        }
      }

      // 3. Create permanent history record in MongoDB
      const histDoc = new PublishHistoryModel({
        publishId: publishedTestId,
        publishName: publishName.trim(),
        date: startDate,
        time: to12Hour(startTime || new Date().toLocaleTimeString()),
        startDate,
        startTime: to12Hour(startTime || '12:00 AM'),
        endDate,
        endTime: to12Hour(endTime || '11:59 PM'),
        schoolId: allTargetSchoolIds[0] || '',
        schoolName: combinedSchoolNames,
        schoolIds: allTargetSchoolIds,
        schoolNames: allTargetSchoolNames,
        classes: allTargetClasses.length > 0 ? allTargetClasses : ['All Classes'],
        sections: allTargetSections.length > 0 ? allTargetSections : ['All Sections'],
        totalRecipients: candidateStudents.length,
        targets: targetsRecord,
        publishMode,
        assignedQuestionsCount: publishMode === 'Selected Questions' ? (selectedQuestionIds?.length || 0) : (randomCount ? Number(randomCount) : 0),
        questionIds: selectedQuestionIds || [],
        questionsSnapshot: eligibleQuestionsSnapshot,
        randomCount: randomCount ? Number(randomCount) : undefined,
        completedCount: 0,
        incompleteCount: 0,
        status: 'ACTIVE',
        isPaused: false,
        publishedAt: new Date(),
        studentsStatus: candidateStudents.map((s) => ({
          studentId: s.uniqueStudentId!,
          uniqueStudentId: s.uniqueStudentId!,
          studentName: s.studentName!,
          schoolAdmissionNumber: s.schoolAdmissionNumber || '',
          schoolId: s.schoolId || '',
          schoolName: (schoolMap.get(s.schoolId)?.name) || s.schoolName || '',
          className: s.className!,
          section: s.section!,
          status: 'NOT_STARTED',
        })),
      });
      await histDoc.save(sessionOptions);

      // 4. Mark publication completion state atomically before commit
      pubDoc.publishState = 'COMPLETE';
      await pubDoc.save(sessionOptions);

      return { pubDoc, histDoc };
    };

    let newPublish: any = null;
    let historyRecord: any = null;
    const MAX_TX_RETRIES = 3;
    let attempt = 0;
    let txSuccess = false;

    try {
      if (useTransaction && session) {
        while (attempt < MAX_TX_RETRIES && !txSuccess) {
          attempt++;
          try {
            session.startTransaction({
              readConcern: { level: 'local' },
              writeConcern: { w: 'majority' },
            });

            const result = await executePublishWrites(session);
            await session.commitTransaction();

            newPublish = result.pubDoc;
            historyRecord = result.histDoc;
            txSuccess = true;
          } catch (txErr: any) {
            // Abort the transaction cleanly
            try {
              if (session.inTransaction()) {
                // Test injection for abort failure if requested
                if ((process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test') && req.get('X-Test-Fail-At') === 'abort') {
                  throw new Error('[Test Injection] Controlled transaction abort failure');
                }
                await session.abortTransaction();
                console.warn(`[Publish] Transaction aborted cleanly for publishedTestId: ${publishedTestId} (Attempt ${attempt}/${MAX_TX_RETRIES}). Reason: ${txErr?.message || txErr}`);
              }
            } catch (abortErr: any) {
              console.error(`[Publish Transaction Abort Error] Failed to abort transaction for publishedTestId: ${publishedTestId}: ${abortErr?.message || abortErr}`);
            }

            // Check if error is due to MongoDB topology not supporting transactions (standalone mongod without replica set)
            const isTxUnsupported =
              txErr?.code === 20 ||
              txErr?.codeName === 'IllegalOperation' ||
              (typeof txErr?.message === 'string' &&
                txErr.message.includes('Transaction numbers are only allowed on a replica set member or mongos'));

            if (isTxUnsupported) {
              console.warn('[Publish] Multi-document transactions unsupported by current MongoDB deployment topology. Falling back to non-transactional mode with compensatory cleanup.');
              useTransaction = false;
              break;
            }

            // Duplicate key conflict (code 11000): another request already committed or holds the key; do not retry blindly
            if (txErr?.code === 11000) {
              throw txErr;
            }

            // Check for transient transaction error that is safe to retry
            const isTransient =
              txErr?.hasErrorLabel?.('TransientTransactionError') ||
              txErr?.hasErrorLabel?.('UnknownTransactionCommitResult') ||
              txErr?.code === 112; // WriteConflict

            if (isTransient && attempt < MAX_TX_RETRIES) {
              console.warn(`[Publish] Transient error encountered (code: ${txErr.code || 'transient'}). Retrying attempt ${attempt + 1}/${MAX_TX_RETRIES} in ${attempt * 100}ms...`);
              await new Promise((resolve) => setTimeout(resolve, attempt * 100));
              continue;
            }

            // Non-transient error or retries exhausted
            throw txErr;
          }
        }
      }

      // Non-transactional fallback (when transactions are unsupported or disabled)
      if (!txSuccess) {
        try {
          const result = await executePublishWrites(null);
          newPublish = result.pubDoc;
          historyRecord = result.histDoc;
        } catch (directErr: any) {
          console.error(`[Publish Non-Tx Error] Publishing writes failed for publishedTestId: ${publishedTestId}: ${directErr?.message || directErr}`);

          let assignmentsDeleted = false;
          let historyDeleted = false;
          let pubTestCleaned = false;

          // 1. Compensatory cleanup: Delete partial assignments
          try {
            if ((process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test') && req.get('X-Test-Fail-At') === 'cleanup_assignments') {
              throw new Error('[Test Injection] Controlled compensatory cleanup failure');
            }
            const delRes = await StudentTestAssignmentModel.deleteMany({ publishedTestId });
            assignmentsDeleted = true;
            console.log(`[Publish Cleanup] Cleaned up ${delRes.deletedCount || 0} student assignments for ${publishedTestId}`);
          } catch (cleanAssignErr: any) {
            console.error(`[Publish Cleanup Error] Failed to delete partial assignments for publishedTestId: ${publishedTestId}: ${cleanAssignErr?.message || cleanAssignErr}`);
          }

          // 2. Compensatory cleanup: Delete partial history
          try {
            await PublishHistoryModel.deleteOne({ publishId: publishedTestId });
            historyDeleted = true;
          } catch (cleanHistErr: any) {
            console.error(`[Publish Cleanup Error] Failed to delete partial history for publishedTestId: ${publishedTestId}: ${cleanHistErr?.message || cleanHistErr}`);
          }

          // 3. Compensatory cleanup: Delete incomplete PublishedTest record only if safe
          if (assignmentsDeleted && historyDeleted) {
            try {
              await PublishedTestModel.deleteOne({ _id: newPublishId, publishState: { $ne: 'COMPLETE' } });
              pubTestCleaned = true;
              console.log(`[Publish Cleanup] Removed incomplete PublishedTest record ${publishedTestId}`);
            } catch (cleanPubErr: any) {
              console.error(`[Publish Cleanup Error] Failed to remove incomplete PublishedTest record ${publishedTestId}: ${cleanPubErr?.message || cleanPubErr}`);
            }
          }

          // If cleanup could not fully remove incomplete records, record FAILED state with failure details for recovery
          if (!pubTestCleaned) {
            try {
              await PublishedTestModel.updateOne(
                { _id: newPublishId, publishState: { $ne: 'COMPLETE' } },
                {
                  $set: {
                    publishState: 'FAILED',
                    failureReason: String(directErr?.message || 'Publishing failed before completion'),
                    failedAt: new Date(),
                  },
                }
              );
              console.warn(`[Publish Recovery] Marked publishedTestId ${publishedTestId} as 'FAILED' with failureReason for future repair.`);
            } catch (markFailedErr: any) {
              console.error(`[Publish Recovery Error] Failed to mark PublishedTest as FAILED for ${publishedTestId}: ${markFailedErr?.message || markFailedErr}`);
            }
          }

          throw directErr;
        }
      }
    } catch (writeError: any) {
      const isDupKey = writeError?.code === 11000;
      const isConflict = writeError?.code === 112 || writeError?.hasErrorLabel?.('TransientTransactionError');

      if (isDupKey || isConflict) {
        // Poll briefly in case a concurrent request is actively committing the transaction
        let racedRequest = await PublishedTestModel.findOne({ idempotencyKey });
        if (!racedRequest || racedRequest.publishState === 'PUBLISHING') {
          for (let p = 0; p < 8; p++) {
            await new Promise((r) => setTimeout(r, 50));
            racedRequest = await PublishedTestModel.findOne({ idempotencyKey });
            if (racedRequest && (racedRequest.publishState === 'COMPLETE' || racedRequest.publishState === 'FAILED')) {
              break;
            }
          }
        }

        if (racedRequest) {
          if (racedRequest.requestFingerprint !== requestFingerprint) {
            return res.status(409).json({ error: 'This Idempotency-Key was already used for a different publication request.' });
          }
          if (racedRequest.publishState === 'COMPLETE') {
            const history = await PublishHistoryModel.findOne({ publishId: String(racedRequest._id) });
            const assignmentCount = await StudentTestAssignmentModel.countDocuments({ publishedTestId: String(racedRequest._id) });
            return res.status(200).json({
              message: `Assessment '${racedRequest.publishName}' was already published for this request.`,
              publishedTest: formatDoc(racedRequest),
              assignedStudentCount: assignmentCount,
              totalAssignedStudents: assignmentCount,
              historyRecordId: history?._id?.toString(),
              idempotentReplay: true,
            });
          }
          if (racedRequest.publishState === 'PUBLISHING') {
            return res.status(409).json({ error: 'This publication request is already being processed.' });
          }
          if (racedRequest.publishState === 'FAILED') {
            return res.status(409).json({ error: 'A previous publication attempt with this key failed. Please retry to repair.' });
          }
        }
      }

      console.error('[Publish Write Error]:', writeError?.message || writeError);
      return res.status(500).json({ error: 'Failed to publish assessment' });
    } finally {
      if (session) {
        try {
          await session.endSession();
        } catch (endErr: any) {
          console.error(`[Publish Session Error] Failed to end session: ${endErr?.message || endErr}`);
        }
      }
    }

    return res.status(201).json({
      message: `Assessment '${publishName}' published successfully to ${candidateStudents.length} students across ${schools.length} school(s).`,
      publishedTest: formatDoc(newPublish),
      assignedStudentCount: candidateStudents.length,
      totalAssignedStudents: candidateStudents.length,
      historyRecordId: historyRecord?._id?.toString(),
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to publish assessment' });
  }
});

// List All Published Tests
router.get('/published-tests', authenticate, requireRole('super_admin'), async (_req: Request, res: Response) => {
  try {
    const list = await PublishedTestModel.find().sort({ createdAt: -1 });
    return res.json(formatDocs(list));
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to fetch published tests' });
  }
});

// Get a Specific Published Test for Edit Mode
router.get('/published-tests/:publishId', authenticate, requireRole('super_admin'), async (req: Request, res: Response) => {
  try {
    const { publishId } = req.params;
    const pubTest = await PublishedTestModel.findById(publishId);
    if (!pubTest) {
      return res.status(404).json({ error: 'Published test not found' });
    }
    const history = await PublishHistoryModel.findOne({ publishId });
    const doc = formatDoc(pubTest);
    return res.json({
      ...doc,
      startTime: to12Hour(doc.startTime || '12:00 AM'),
      endTime: to12Hour(doc.endTime || '11:59 PM'),
      historyId: history?._id?.toString(),
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to fetch published test' });
  }
});

// Update / Edit an Existing Published Assessment
const handleUpdatePublishedAssessment = async (req: Request, res: Response) => {
  const actualResponse = res;
  let responseStatus = 200;
  let responseBody: unknown;
  res = new Proxy(res, {
    get(target, property, receiver) {
      if (property === 'status') return (status: number) => { responseStatus = status; return receiver; };
      if (property === 'json') return (body: unknown) => { responseBody = body; return receiver; };
      return Reflect.get(target, property, receiver);
    },
  });
  let session: mongoose.ClientSession | undefined;
  const abortTransactionSafely = async () => {
    if (!session?.inTransaction()) return;
    try {
      await session.abortTransaction();
    } catch {
      // Preserve the original response or update error; endSession still runs in finally.
    }
  };
  try {
    session = await mongoose.startSession();
    session.startTransaction();
    await (async () => {
    const { publishId } = req.params;
    const {
      publishName,
      publishMode,
      target,
      targets,
      startDate,
      startTime,
      endDate,
      endTime,
      selectedQuestionIds,
      randomCount,
      shuffle,
    } = req.body;

    const pubTest = await PublishedTestModel.findById(publishId).session(session!);
    if (!pubTest) {
      return res.status(404).json({ error: 'Assessment not found for update' });
    }

    const historyDoc = await PublishHistoryModel.findOne({ publishId }, {
      publishId: 1, publishedAt: 1, updatedAt: 1, publishName: 1, publishMode: 1,
      startDate: 1, startTime: 1, endDate: 1, endTime: 1, schoolId: 1, schoolName: 1,
      schoolIds: 1, schoolNames: 1, classes: 1, sections: 1, targets: 1, totalRecipients: 1,
      assignedQuestionsCount: 1, questionIds: 1, questionsSnapshot: 1, randomCount: 1,
      completedCount: 1, incompleteCount: 1, studentsStatus: 1,
    }).session(session!);

    const targetList = Array.isArray(targets) && targets.length > 0 ? targets : target ? [target] : [];

    if (!publishName || !publishMode || targetList.length === 0 || !startDate || !endDate) {
      return res.status(400).json({ error: 'Publish Name, Mode, at least one Target Configuration, and Dates are mandatory.' });
    }

    if (startDate && endDate && startDate !== 'Today' && endDate !== 'Open') {
      const startISO = `${toISODate(startDate)}T${to24Hour(startTime || '00:00')}`;
      const endISO = `${toISODate(endDate)}T${to24Hour(endTime || '23:59')}`;
      if (endISO <= startISO) {
        return res.status(400).json({ error: 'End Date & Time must be after Start Date & Time.' });
      }
    }

    if (publishMode === 'Selected Questions' && (!selectedQuestionIds || selectedQuestionIds.length === 0)) {
      return res.status(400).json({ error: 'Please select at least 1 question for Selected Questions mode.' });
    }

    if (publishMode === 'Random Questions') {
      const eligibleQDocs = await QuestionModel.find({ _id: { $in: selectedQuestionIds || [] } }).session(session!);
      const eligiblePool: Question[] = formatDocs(eligibleQDocs);
      if (eligiblePool.length === 0) {
        return res.status(400).json({ error: '0 eligible questions are available. Select at least one Group and Difficulty.' });
      }
      const count = Number(randomCount) || 0;
      if (count <= 0) {
        return res.status(400).json({ error: 'Please specify a valid number of questions per student.' });
      }
      if (count > eligiblePool.length) {
        return res.status(400).json({ error: `Only ${eligiblePool.length} eligible questions are available. You cannot assign ${count} questions per student.` });
      }
    }

    // Validate duplicate & overlapping targets across the assessment
    const validation = await validatePublishTargets(targetList, { session });
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    const allTargetSchoolIds = Array.from(
      new Set(validation.normalizedTargets!.flatMap((t) => t.schoolIds))
    );
    const schools = await SchoolModel.find({ _id: { $in: allTargetSchoolIds } }).session(session!);
    const schoolMap = new Map<string, any>(schools.map((s: any) => [s._id.toString(), s]));

    // Deduplicate candidate students across all targets
    const uniqueStudentsMap = new Map<string, any>();
    for (const studentList of validation.targetStudentsMap!) {
      for (const student of studentList) {
        const key = String(student.uniqueStudentId || student._id).trim();
        if (!uniqueStudentsMap.has(key)) {
          uniqueStudentsMap.set(key, student);
        }
      }
    }

    const candidateStudents = Array.from(uniqueStudentsMap.values());
    uniqueStudentsMap.clear();
    for (const studentList of validation.targetStudentsMap || []) studentList.length = 0;
    if (validation.targetStudentsMap) validation.targetStudentsMap.length = 0;
    if (candidateStudents.length === 0) {
      return res.status(400).json({ error: 'No students found matching the selected target criteria.' });
    }

    const allTargetSchoolNames = allTargetSchoolIds.map((id) => schoolMap.get(id)?.name || id);
    const combinedSchoolNames = allTargetSchoolNames.join(', ');
    const allTargetClasses = Array.from(
      new Set(
        validation.normalizedTargets!.flatMap((t) =>
          t.classes.length > 0 ? t.classes : ['All Classes']
        )
      )
    );
    const allTargetSections = Array.from(new Set(validation.normalizedTargets!.flatMap((t) => t.sections)));
    const allTargetStudentIds = Array.from(
      new Set(validation.normalizedTargets!.flatMap((t) => t.studentIds || []))
    );

    const targetsRecord = validation.normalizedTargets!.map((nt) => {
      const sNames = nt.schoolIds.map((id) => schoolMap.get(id)?.name || id);
      return {
        schoolIds: nt.schoolIds,
        schoolNames: sNames,
        classes: nt.classes.length > 0 ? nt.classes : ['All Classes'],
        sections: nt.sections,
        studentIds: nt.studentIds || [],
      };
    });

    // Prepare questions snapshot
    const allQuestionsDocs = await QuestionModel.find({ _id: { $in: selectedQuestionIds || [] } }).session(session!);
    const allQuestions: Question[] = formatDocs(allQuestionsDocs);
    const selectedQuestionsDocs = allQuestions.filter((q) => (selectedQuestionIds || []).includes(q.id));
    const eligibleQuestionsSnapshot = selectedQuestionsDocs.map((q) => ({
      id: q.id,
      questionId: q.id,
      groupName: (q.groupName || 'General').trim(),
      difficulty: (q.difficulty || 'Medium').trim(),
      content: q.content,
      points: q.points != null ? Number(q.points) : null,
      timeAllowedSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
      timeSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
      options: q.options || [],
      isRanking: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
      isRankingQuestion: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
      questionType: q.questionType || (q.isRanking ? 'Ranking' : undefined),
      enableWrittenExplanation: Boolean(q.enableWrittenExplanation),
      defaultInput: q.defaultInput !== undefined ? Boolean(q.defaultInput) : true,
      scoringGuide: q.scoringGuide || q.metadata?.scoringGuide,
      expectedResponse: q.expectedResponse || q.metadata?.expectedResponse,
      metadata: q.metadata || {},
      pairs: q.metadata?.pairs || [],
      images: q.images || [],
      imageLayout: q.imageLayout || 'auto',
    }));

    // Update published test document with latest update timestamp
    const serverNow = new Date();
    pubTest.publishName = publishName.trim();
    pubTest.publishMode = publishMode;
    pubTest.target = {
      schoolId: allTargetSchoolIds[0] || '',
      schoolIds: allTargetSchoolIds,
      schoolName: combinedSchoolNames,
      schoolNames: allTargetSchoolNames,
      classes: allTargetClasses,
      sections: allTargetSections,
      studentIds: allTargetStudentIds,
    };
    pubTest.targets = targetsRecord;
    pubTest.startDate = startDate;
    pubTest.startTime = to12Hour(startTime || '12:00 AM');
    pubTest.endDate = endDate;
    pubTest.endTime = to12Hour(endTime || '11:59 PM');
    pubTest.startAtUtc = istScheduleToUtc(startDate, pubTest.startTime);
    pubTest.endAtUtc = istScheduleToUtc(endDate, pubTest.endTime);
    pubTest.questionIds = selectedQuestionIds || [];
    pubTest.questionsSnapshot = eligibleQuestionsSnapshot;
    pubTest.randomCount = randomCount ? Number(randomCount) : undefined;
    pubTest.shuffle = Boolean(shuffle);
    pubTest.publishedAt = serverNow;
    pubTest.updatedAt = serverNow;
    await pubTest.save({ session });

    // Update existing student assignments publishName
    await StudentTestAssignmentModel.updateMany(
      { publishedTestId: publishId },
      { $set: { publishName: publishName.trim() } },
      { session }
    );

    // Build lookup set of targeted students
    const targetStudentIdSet = new Set<string>();
    for (const student of candidateStudents) {
      if (student.uniqueStudentId) targetStudentIdSet.add(String(student.uniqueStudentId).trim());
      if (student.username) targetStudentIdSet.add(String(student.username).trim());
      if (student._id) targetStudentIdSet.add(String(student._id).trim());
      if (student.id) targetStudentIdSet.add(String(student.id).trim());
    }

    // Remove only stale, not-started assignments without loading every assignment document or ID.
    await StudentTestAssignmentModel.deleteMany({
      $and: [
        { $or: [{ publishedTestId: publishId }, { publishedTestId: pubTest._id ? pubTest._id.toString() : publishId }] },
        { status: 'NOT_STARTED' },
        { studentId: { $nin: Array.from(targetStudentIdSet) } },
      ],
    }, { session });
    targetStudentIdSet.clear();

    // Process candidate students and their relevant history in bounded batches.
    const ASSIGNMENT_BATCH_SIZE = 100;
    const candidatePool = allQuestions.filter((q) => (selectedQuestionIds || []).includes(q.id));
    for (let offset = 0; offset < candidateStudents.length; offset += ASSIGNMENT_BATCH_SIZE) {
      const studentBatch = candidateStudents.slice(offset, offset + ASSIGNMENT_BATCH_SIZE);
      const batchStudentIds = studentBatch.map((s) => String(s.uniqueStudentId || s.username || s._id?.toString()).trim());
      const currentBatchAssignments = await StudentTestAssignmentModel.find({
        $and: [
          { $or: [{ publishedTestId: publishId }, { publishedTestId: pubTest._id ? pubTest._id.toString() : publishId }] },
          { studentId: { $in: batchStudentIds } },
        ],
      }, {
        _id: 1, studentId: 1, status: 1, studentName: 1, schoolAdmissionNumber: 1,
        schoolId: 1, schoolName: 1, className: 1, section: 1,
      }).session(session!);
      const remainingAssignMap = new Map<string, any>();
      for (const assignment of currentBatchAssignments) remainingAssignMap.set(assignment.studentId, assignment);
      currentBatchAssignments.length = 0;

      const questionPlans = new Map<string, Question[]>();
      for (const student of studentBatch) {
        const studentId = String(student.uniqueStudentId || student.username || student._id?.toString()).trim();
        const existing = remainingAssignMap.get(studentId);
        if (existing && existing.status !== 'NOT_STARTED') continue;

        let plan = [...selectedQuestionsDocs];
        if (publishMode === 'Selected Questions') {
          if (shuffle) {
            for (let i = plan.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              [plan[i], plan[j]] = [plan[j], plan[i]];
            }
          }
        } else if (!existing || publishMode === 'Random Questions') {
          const pastAssignments = publishMode === 'Random Questions' && student.uniqueStudentId
            ? formatDocs(await StudentTestAssignmentModel.find(
                { studentId: student.uniqueStudentId },
                {
                  studentId: 1, status: 1, startedAt: 1, completedAt: 1,
                  'questions.questionId': 1, 'questions.difficulty': 1, 'questions.isCorrect': 1,
                  'questions.studentAnswer': 1, 'questions.timeTakenSeconds': 1,
                }
              ).session(session!))
            : [];
          const insights = computeStudentInsights(studentId, pastAssignments);
          plan = selectRandomQuestionsForRuleEngine(
            Number(randomCount) || 5,
            candidatePool.length > 0 ? candidatePool : allQuestions,
            insights
          );
        }
        questionPlans.set(studentId, plan);
      }

      const assignmentBatch: any[] = [];
      for (const student of studentBatch) {
      const sId = (student.uniqueStudentId || student.username || student._id?.toString()).trim();
      const stSchool = schoolMap.get(student.schoolId);

      if (!remainingAssignMap.has(sId)) {
        const studentQuestionList = questionPlans.get(sId) || [...selectedQuestionsDocs];

        const questionLogs: QuestionAttemptLog[] = studentQuestionList.map((q: any) => ({
          questionId: q.id,
          groupName: q.groupName,
          difficulty: q.difficulty,
          questionType: q.questionType || (q.isRanking || q.isRankingQuestion ? 'Ranking' : undefined),
          answerType: q.answerType || 'single',
          isRanking: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
          isRankingQuestion: Boolean(q.isRanking || q.isRankingQuestion || String(q.questionType || '').toLowerCase() === 'ranking'),
          content: q.content,
          points: q.points != null ? Number(q.points) : null,
          studentAnswer: null,
          writtenExplanation: '',
          enableWrittenExplanation: Boolean(q.enableWrittenExplanation),
          defaultInput: q.defaultInput !== undefined ? Boolean(q.defaultInput) : true,
          correctAnswer: q.correctAnswer ?? null,
          correctAnswers: Array.isArray(q.correctAnswers)
            ? q.correctAnswers
            : (Array.isArray(q.correctAnswer) ? q.correctAnswer : (q.correctAnswer ? [String(q.correctAnswer)] : [])),
          isCorrect: false,
          timeAllowedSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
          timeSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
          timeTakenSeconds: 0,
          earnedPoints: 0,
          scoringGuide: q.scoringGuide || q.metadata?.scoringGuide,
          expectedResponse: q.expectedResponse || q.metadata?.expectedResponse,
          options: q.options || [],
          metadata: q.metadata || {},
          images: q.images || [],
          imageLayout: q.imageLayout || 'auto',
        }));

        assignmentBatch.push({
          publishedTestId: publishId,
          publishName: publishName.trim(),
          studentId: sId,
          studentName: student.studentName || '',
          schoolAdmissionNumber: student.schoolAdmissionNumber || '',
          schoolId: student.schoolId,
          schoolName: stSchool ? stSchool.name : (student.schoolName || ''),
          className: student.className || '',
          section: student.section || '',
          status: 'NOT_STARTED',
          totalQuestions: questionLogs.length,
          correctCount: 0,
          wrongCount: 0,
          totalPointsEarned: 0,
          scoreOutOf100: 0,
          totalTimeTakenSeconds: 0,
          questions: questionLogs,
        });
      } else {
        // Student already exists: if status is NOT_STARTED, update school/class/section details & questions if needed
        const existing = remainingAssignMap.get(sId);
        if (existing.status === 'NOT_STARTED') {
          existing.studentName = student.studentName || existing.studentName;
          existing.schoolAdmissionNumber = student.schoolAdmissionNumber || existing.schoolAdmissionNumber;
          existing.schoolId = student.schoolId;
          existing.schoolName = stSchool ? stSchool.name : (student.schoolName || existing.schoolName);
          existing.className = student.className || existing.className;
          existing.section = student.section || existing.section;

          if (publishMode === 'Selected Questions') {
            const updatedList = questionPlans.get(sId) || [...selectedQuestionsDocs];
            const questionLogs: QuestionAttemptLog[] = updatedList.map((q) => ({
              questionId: q.id,
              groupName: q.groupName,
              difficulty: q.difficulty,
              content: q.content,
              points: q.points != null ? Number(q.points) : null,
              studentAnswer: null,
              writtenExplanation: '',
              enableWrittenExplanation: Boolean(q.enableWrittenExplanation),
              defaultInput: q.defaultInput !== undefined ? Boolean(q.defaultInput) : true,
              answerType: q.answerType || 'single',
              correctAnswer: q.correctAnswer ?? null,
              correctAnswers: Array.isArray(q.correctAnswers)
                ? q.correctAnswers
                : (Array.isArray(q.correctAnswer) ? q.correctAnswer : (q.correctAnswer ? [String(q.correctAnswer)] : [])),
              isCorrect: false,
              timeAllowedSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
              timeTakenSeconds: 0,
              earnedPoints: 0,
              options: q.options || [],
              metadata: q.metadata || {},
              images: q.images || [],
              imageLayout: q.imageLayout || 'auto',
            }));
            existing.questions = questionLogs;
            existing.totalQuestions = questionLogs.length;
          } else if (publishMode === 'Random Questions') {
            // Finding 6 Fix: Regenerate questions for unstarted students in Random Questions mode
            const updatedRandomList = questionPlans.get(sId) || [...selectedQuestionsDocs];
            const questionLogs: QuestionAttemptLog[] = updatedRandomList.map((q) => ({
              questionId: q.id,
              groupName: q.groupName,
              difficulty: q.difficulty,
              content: q.content,
              points: q.points != null ? Number(q.points) : null,
              studentAnswer: null,
              writtenExplanation: '',
              enableWrittenExplanation: Boolean(q.enableWrittenExplanation),
              defaultInput: q.defaultInput !== undefined ? Boolean(q.defaultInput) : true,
              answerType: q.answerType || 'single',
              correctAnswer: q.correctAnswer ?? null,
              correctAnswers: Array.isArray(q.correctAnswers)
                ? q.correctAnswers
                : (Array.isArray(q.correctAnswer) ? q.correctAnswer : (q.correctAnswer ? [String(q.correctAnswer)] : [])),
              isCorrect: false,
              timeAllowedSeconds: q.timeSeconds != null ? Number(q.timeSeconds) : null,
              timeTakenSeconds: 0,
              earnedPoints: 0,
              options: q.options || [],
              metadata: q.metadata || {},
              images: q.images || [],
              imageLayout: q.imageLayout || 'auto',
            }));
            existing.questions = questionLogs;
            existing.totalQuestions = questionLogs.length;
          }
          await existing.save({ session });
        }
      }
      }
      if (assignmentBatch.length > 0) {
        await StudentTestAssignmentModel.insertMany(assignmentBatch, { session, ordered: true });
      }
    }

    // Refresh the history view from a narrow, session-bound cursor.
    const assignmentHistoryCursor = StudentTestAssignmentModel.find({
      $or: [{ publishedTestId: publishId }, { publishedTestId: pubTest._id ? pubTest._id.toString() : publishId }],
    }, {
      studentId: 1, studentName: 1, schoolAdmissionNumber: 1, schoolId: 1, schoolName: 1,
      className: 1, section: 1, status: 1, scoreOutOf100: 1, exitType: 1,
    }).session(session!).lean().cursor({ batchSize: 100 });
    const prevStatusMap = new Map<string, any>(
      (historyDoc?.studentsStatus || []).map((s: any) => [s.studentId || s.uniqueStudentId, s])
    );
    if (historyDoc) historyDoc.studentsStatus = [];
    const updatedStudentsStatus: any[] = [];
    let totalAssignments = 0;
    let currentCompleted = 0;
    let currentIncomplete = 0;
    for await (const a of assignmentHistoryCursor) {
      totalAssignments++;
      if (a.status === 'COMPLETED') currentCompleted++;
      if (a.status === 'INCOMPLETE' || a.status === 'LOCKED_INCOMPLETE') currentIncomplete++;
      if (historyDoc) {
        const prev = prevStatusMap.get(a.studentId);
        prevStatusMap.delete(a.studentId);
        updatedStudentsStatus.push({
          studentId: a.studentId,
          uniqueStudentId: a.studentId,
          studentName: a.studentName || prev?.studentName || '',
          schoolAdmissionNumber: a.schoolAdmissionNumber || prev?.schoolAdmissionNumber || '',
          schoolId: a.schoolId || prev?.schoolId || '',
          schoolName: a.schoolName || prev?.schoolName || '',
          className: a.className || prev?.className || '',
          section: a.section || prev?.section || '',
          status: a.status,
          scoreOutOf100: a.scoreOutOf100 || 0,
          exitType: a.exitType || null,
          completionDate: prev?.completionDate,
          completionTime: prev?.completionTime,
        });
      }
    }

    // Update PublishHistory record with latest update timestamp and updated recipient list
    if (historyDoc) {
      historyDoc.publishedAt = serverNow;
      historyDoc.updatedAt = serverNow;
      historyDoc.publishName = publishName.trim();
      historyDoc.publishMode = publishMode;
      historyDoc.startDate = startDate;
      historyDoc.startTime = to12Hour(startTime || '12:00 AM');
      historyDoc.endDate = endDate;
      historyDoc.endTime = to12Hour(endTime || '11:59 PM');
      historyDoc.schoolId = allTargetSchoolIds[0] || '';
      historyDoc.schoolName = combinedSchoolNames;
      historyDoc.schoolIds = allTargetSchoolIds;
      historyDoc.schoolNames = allTargetSchoolNames;
      historyDoc.classes = allTargetClasses.length > 0 ? allTargetClasses : ['All Classes'];
      historyDoc.sections = allTargetSections.length > 0 ? allTargetSections : ['All Sections'];
      historyDoc.targets = targetsRecord;
      historyDoc.totalRecipients = totalAssignments;
      historyDoc.assignedQuestionsCount = publishMode === 'Selected Questions' ? (selectedQuestionIds?.length || 0) : (randomCount || 0);
      historyDoc.questionIds = selectedQuestionIds || [];
      historyDoc.questionsSnapshot = eligibleQuestionsSnapshot;
      historyDoc.randomCount = randomCount ? Number(randomCount) : undefined;
      historyDoc.completedCount = currentCompleted;
      historyDoc.incompleteCount = currentIncomplete;

      // Remaining entries represent historical attempts not present in current assignments.
      for (const [sId, prev] of prevStatusMap.entries()) {
        if (prev.status && prev.status !== 'NOT_STARTED') {
          updatedStudentsStatus.push(prev);
        }
      }

      historyDoc.studentsStatus = updatedStudentsStatus;
      await historyDoc.save({ session });
    }

    return res.json({
      success: true,
      message: `Assessment '${publishName}' updated successfully. Total assigned: ${totalAssignments} students.`,
      publishedTest: formatDoc(pubTest),
      totalAssignedStudents: totalAssignments,
      publishedAt: serverNow,
      updatedAt: serverNow,
    });
    })();
    if (responseStatus >= 400) {
      await abortTransactionSafely();
      return actualResponse.status(responseStatus).json(responseBody);
    }
    await session.commitTransaction();
    return actualResponse.status(responseStatus).json(responseBody);
  } catch (err: any) {
    await abortTransactionSafely();
    return actualResponse.status(500).json({ error: 'Failed to update assessment' });
  } finally {
    if (session) await session.endSession();
  }
};

router.put('/publish/:publishId', authenticate, requireRole('super_admin'), parseJson5MiB, handleUpdatePublishedAssessment);
router.put('/published-tests/:publishId', authenticate, requireRole('super_admin'), parseJson5MiB, handleUpdatePublishedAssessment);

  return router;
}
