import type { ScorableQuestionLike } from '../types.ts';

export interface TargetableStudent {
  schoolId?: unknown;
  schoolName?: unknown;
  className?: unknown;
  section?: unknown;
  uniqueStudentId?: unknown;
  username?: unknown;
  studentId?: unknown;
  _id?: unknown;
  id?: unknown;
  [key: string]: unknown;
}

export interface TargetablePublishedTest {
  target?: {
    schoolId?: string;
    schoolIds?: string[];
    schoolName?: string;
    schoolNames?: string[];
    classes?: string[];
    className?: string;
    sections?: string[];
    studentIds?: string[];
    isAllSchools?: boolean;
    [key: string]: unknown;
  };
  targets?: Array<{
    schoolId?: string;
    schoolIds?: string[];
    schoolName?: string;
    schoolNames?: string[];
    classes?: string[];
    className?: string;
    sections?: string[];
    studentIds?: string[];
    isAllSchools?: boolean;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

// Helper to verify whether a student matches the targets of a published test
export function isStudentTargetedByPublishedTest(
  student: TargetableStudent | null | undefined,
  pubTest: TargetablePublishedTest | null | undefined,
  _totalSchoolsCount?: number
): boolean {
  if (!pubTest || !student) return false;

  const targetList = Array.isArray(pubTest.targets) && pubTest.targets.length > 0
    ? pubTest.targets
    : pubTest.target
    ? [pubTest.target]
    : [];

  if (targetList.length === 0) return false;

  const studentSchoolId = student.schoolId ? String(student.schoolId).trim() : '';
  const studentSchoolName = student.schoolName ? String(student.schoolName).trim().toLowerCase() : '';
  const studentClass = student.className ? String(student.className).trim().toLowerCase() : '';
  const studentSection = student.section ? String(student.section).trim().toUpperCase() : '';
  const studentKeys = [
    student.uniqueStudentId ? String(student.uniqueStudentId).trim() : '',
    student.username ? String(student.username).trim() : '',
    student._id ? String(student._id).trim() : '',
    student.id ? String(student.id).trim() : '',
  ].filter(Boolean);

  for (const t of targetList) {
    if (!t) continue;

    // 1. School check
    const sIds: string[] = [];
    if (Array.isArray(t.schoolIds)) {
      sIds.push(...t.schoolIds.map((s: unknown) => String(s).trim()).filter(Boolean));
    } else if (t.schoolId) {
      sIds.push(...(Array.isArray(t.schoolId) ? t.schoolId.map((s: unknown) => String(s).trim()) : [String(t.schoolId).trim()]).filter(Boolean));
    }

    const sNames: string[] = [];
    if (Array.isArray(t.schoolNames)) {
      sNames.push(...t.schoolNames.map((s: unknown) => String(s).trim().toLowerCase()).filter(Boolean));
    } else if (t.schoolName) {
      sNames.push(...String(t.schoolName).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    }

    const isAllSchools =
      t.isAllSchools === true ||
      sIds.some((s) => s.toUpperCase() === 'ALL' || s.toUpperCase() === 'ALL_SCHOOLS') ||
      sNames.some((n) => n === 'all' || n === 'all schools');

    const matchSchool =
      isAllSchools ||
      (studentSchoolId && sIds.includes(studentSchoolId)) ||
      (studentSchoolName && sNames.includes(studentSchoolName));

    if (!matchSchool) continue;

    // 2. Class check
    const cList: string[] = [];
    if (Array.isArray(t.classes)) {
      cList.push(...t.classes.map((c: unknown) => String(c).trim().toLowerCase()).filter(Boolean));
    } else if (t.className) {
      cList.push(...String(t.className).split(',').map((c) => c.trim().toLowerCase()).filter(Boolean));
    }

    const isAllClasses =
      cList.length === 0 ||
      cList.some((c) => c === 'all' || c === 'all classes');

    const matchClass =
      isAllClasses ||
      (studentClass && cList.includes(studentClass));

    if (!matchClass) continue;

    // 3. Section check
    const secList: string[] = [];
    if (Array.isArray(t.sections)) {
      secList.push(...t.sections.map((s: unknown) => String(s).trim().toUpperCase()).filter(Boolean));
    } else if (t.section) {
      secList.push(...String(t.section).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
    }

    const isAllSections =
      secList.length === 0 ||
      secList.some((s) => s === 'ALL' || s === 'ALL SECTIONS');

    const matchSection =
      isAllSections ||
      (studentSection && secList.includes(studentSection));

    if (!matchSection) continue;

    // 4. Student check
    const stuList: string[] = [];
    if (Array.isArray(t.studentIds)) {
      stuList.push(...t.studentIds.map((s: unknown) => String(s).trim()).filter(Boolean));
    }

    const isAllStudents =
      stuList.length === 0 ||
      stuList.some((s) => s.toUpperCase() === 'ALL' || s.toUpperCase() === 'ALL_STUDENTS' || s.toLowerCase() === 'all students');

    const matchStudent =
      isAllStudents ||
      stuList.some((sId) => studentKeys.includes(sId));

    if (!matchStudent) continue;

    // All criteria matched for this target!
    return true;
  }

  return false;
}

// Target Configuration Validation Endpoint
