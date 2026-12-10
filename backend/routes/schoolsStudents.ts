import express from 'express';
import type { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { UserModel, SchoolModel, StudentTestAssignmentModel, PublishHistoryModel } from '../../database/models.ts';
import { authenticate, requireRole } from '../middleware/auth.ts';
import type { School, User } from '../types.ts';

interface SchoolsStudentsRouteHelpers {
  parseJson1MiB: express.RequestHandler;
  parseStudentListPagination: (
    rawPage: unknown,
    rawPageSize: unknown,
    res: express.Response,
  ) => { page: number; pageSize: number; offset: number } | null;
  escapeRegExp: (value: string) => string;
  formatDoc: <T = any>(doc: unknown) => T;
  formatDocs: <T = any>(docs: unknown) => T[];
  rejectStudentRole: (message: string) => express.RequestHandler;
  generateSecureTemporaryPassword: (length?: number) => string;
}

export function createSchoolsStudentsRouter({
  parseJson1MiB,
  parseStudentListPagination,
  escapeRegExp,
  formatDoc,
  formatDocs,
  rejectStudentRole,
  generateSecureTemporaryPassword,
}: SchoolsStudentsRouteHelpers) {
  const router = express.Router();
// ==========================================
// 2. SUPER ADMIN: SCHOOL WORKSPACE MANAGEMENT
// ==========================================

// Create School
router.post('/schools', authenticate, requireRole('super_admin'), parseJson1MiB, async (req: Request, res: Response) => {
  try {
    const { name, code } = req.body;
    if (!name || !code) {
      return res.status(400).json({ error: 'School name and code are required' });
    }

    const cleanCode = code.trim().toUpperCase();
    const existingSchool = await SchoolModel.findOne({ code: cleanCode });
    if (existingSchool) {
      return res.status(400).json({ error: `School code '${cleanCode}' is already registered.` });
    }

    const newSchool = await SchoolModel.create({
      name: name.trim(),
      code: cleanCode,
    });

    return res.status(201).json(formatDoc(newSchool));
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to create school' });
  }
});

// List Schools
router.get('/schools', authenticate, async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    if (user.role === 'super_admin') {
      const schools = await SchoolModel.find();
      const sorted = formatDocs<School>(schools).sort((a, b) =>
        (a.name || '').localeCompare(b.name || '', undefined, { numeric: true, sensitivity: 'base' })
      );
      return res.json(sorted);
    }
    // School Admin or Student can only view their own school
    const schools = await SchoolModel.find({ _id: user.schoolId });
    return res.json(formatDocs(schools));
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to fetch schools' });
  }
});

// List Admins for a School
router.get('/schools/:schoolId/admins', authenticate, requireRole('super_admin'), async (req: Request, res: Response) => {
  try {
    const { schoolId } = req.params;
    const admins = await UserModel.find({ role: 'school_admin', schoolId }).sort({ createdAt: -1 });

    const formatted = admins.map((u) => ({
      id: u._id.toString(),
      username: u.username,
      role: u.role,
      schoolId: u.schoolId,
      schoolName: u.schoolName,
      mustChangePassword: u.mustChangePassword,
      passwordResetRequested: Boolean(u.passwordResetRequested),
      passwordResetRequestedAt: u.passwordResetRequestedAt,
      createdAt: u.createdAt,
    }));
    return res.json(formatted);
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to fetch school admins' });
  }
});

// Super Admin Reset Password: Generates secure temporary password
router.post('/super-admin/reset-password', authenticate, requireRole('super_admin'), parseJson1MiB, async (req: Request, res: Response) => {
  try {
    const { userId } = req.body;
    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    const user = await UserModel.findById(userId);
    if (!user) {
      return res.status(404).json({ error: 'User account not found' });
    }

    // SEC-MED-03: Generate cryptographically secure temporary password
    const tempPass = generateSecureTemporaryPassword(8);

    // SEC-04: Asynchronous non-blocking password hashing
    const salt = await bcrypt.genSalt(10);
    user.passwordHash = await bcrypt.hash(tempPass, salt);
    user.mustChangePassword = true;
    // Per requirement 7: The reset request must remain active until user creates new password
    user.passwordResetRequested = true;
    // AUD-HIGH-02: Increment token version to invalidate all active sessions for this user
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();

    console.log(`[SuperAdmin] Generated temporary password for user "${user.username}" (role: ${user.role})`);

    return res.json({
      success: true,
      temporaryPassword: tempPass,
      userId: user._id.toString(),
      username: user.username,
      studentName: user.studentName,
      role: user.role,
      message: 'Temporary password generated successfully.',
    });
  } catch (err: any) {
    console.error('[Super Admin Reset Password Error]:', err.message || err);
    return res.status(500).json({
      error: 'Unable to generate temporary password. Please try again.',
    });
  }
});

// Create School Admin (Username = Admin ID, Password = Admin ID)
router.post('/schools/:schoolId/admins', authenticate, requireRole('super_admin'), async (req: Request, res: Response) => {
  try {
    const { schoolId } = req.params;
    const school = await SchoolModel.findById(schoolId);
    if (!school) return res.status(404).json({ error: 'School not found' });

    // Generate unique Admin ID: e.g. ADM-SCH-XXXX
    let adminId = '';
    let isUnique = false;
    while (!isUnique) {
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      adminId = `ADM-${school.code}-${randomSuffix}`;
      const exists = await UserModel.findOne({ username: adminId });
      if (!exists) isUnique = true;
    }

    // SEC-04: Asynchronous non-blocking password hashing
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(adminId, salt);

    const newAdmin = await UserModel.create({
      username: adminId,
      role: 'school_admin',
      passwordHash,
      mustChangePassword: true,
      schoolId: school._id.toString(),
      schoolName: school.name,
    });

    return res.status(201).json({
      admin: {
        id: newAdmin._id.toString(),
        username: newAdmin.username,
        role: newAdmin.role,
        schoolId: newAdmin.schoolId,
        schoolName: newAdmin.schoolName,
        mustChangePassword: newAdmin.mustChangePassword,
        createdAt: newAdmin.createdAt,
      },
      credentials: {
        username: adminId,
        initialPassword: adminId,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to create school admin' });
  }
});

// Delete School Admin
router.delete('/schools/:schoolId/admins/:adminId', authenticate, requireRole('super_admin'), async (req: Request, res: Response) => {
  try {
    const { schoolId, adminId } = req.params;

    // Verify school exists
    const school = await SchoolModel.findById(schoolId);
    if (!school) {
      return res.status(404).json({ error: 'School not found' });
    }

    // Find the target school admin
    let admin = await UserModel.findById(adminId);
    if (!admin) {
      admin = await UserModel.findOne({ username: adminId });
    }

    if (!admin) {
      return res.status(404).json({ error: 'School admin not found' });
    }

    // Verify role is strictly school_admin
    if (admin.role !== 'school_admin') {
      return res.status(400).json({ error: 'User is not a school administrator' });
    }

    // Verify the admin belongs to the target school
    if (admin.schoolId !== school._id.toString()) {
      return res.status(400).json({ error: 'School admin does not belong to this school workspace' });
    }

    const adminUsername = admin.username;

    // Delete ONLY the target school admin user document from MongoDB Atlas
    await UserModel.findByIdAndDelete(admin._id);

    return res.json({
      success: true,
      message: `School Admin '${adminUsername}' deleted successfully from MongoDB Atlas.`,
      deletedId: admin._id.toString(),
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to delete school admin' });
  }
});

// Delete School Workspace (Super Admin Only)
router.delete('/schools/:schoolId', authenticate, requireRole('super_admin'), async (req: Request, res: Response) => {
  try {
    const { schoolId } = req.params;

    const school = await SchoolModel.findById(schoolId);
    if (!school) {
      return res.status(404).json({ error: 'School not found' });
    }

    const schoolIdStr = school._id.toString();
    const schoolName = school.name;

    // 1. Delete all School Admin account(s) belonging to this school
    await UserModel.deleteMany({ role: 'school_admin', schoolId: schoolIdStr });

    // 2. Delete all Student account(s) belonging to this school
    await UserModel.deleteMany({ role: 'student', schoolId: schoolIdStr });

    // 3. Delete active / NOT_STARTED assessment assignments for this school
    // Note: Preserve historical COMPLETED, INCOMPLETE, LOCKED_INCOMPLETE attempt records!
    await StudentTestAssignmentModel.deleteMany({
      $or: [
        { schoolId: schoolIdStr },
        { schoolId: school.id },
        { schoolName: school.name },
      ],
      status: 'NOT_STARTED',
    });

    // 4. Delete the School Workspace record
    await SchoolModel.findByIdAndDelete(school._id);

    return res.json({
      success: true,
      message: `School Workspace '${schoolName}' and associated admin/student accounts have been deleted. Historical assessment data has been preserved.`,
      deletedSchoolId: schoolIdStr,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to delete school workspace' });
  }
});

// ==========================================
// 3. STUDENT REGISTRATION & MANAGEMENT
// ==========================================

// Register Student
router.post('/students', authenticate, rejectStudentRole('Students cannot create candidate profiles'), parseJson1MiB, async (req: Request, res: Response) => {
  try {
    const {
      studentName,
      className,
      section,
      schoolAdmissionNumber,
      schoolId,
    } = req.body;

    if (!studentName || !className || !section || !schoolAdmissionNumber || !schoolId) {
      return res.status(400).json({ error: 'All student fields are required' });
    }

    // Role check: Only Super Admin or School Admin belonging to the school
    if (req.user!.role === 'school_admin' && req.user!.schoolId !== schoolId) {
      return res.status(403).json({ error: 'You cannot add students to another school' });
    }
    if (req.user!.role === 'student') {
      return res.status(403).json({ error: 'Students cannot create candidate profiles' });
    }

    const school = await SchoolModel.findById(schoolId);
    if (!school) return res.status(404).json({ error: 'School not found' });

    const cleanAdmissionNo = schoolAdmissionNumber.trim();
    if (!cleanAdmissionNo) {
      return res.status(400).json({ error: 'Admission Number is required' });
    }

    // Check whether the same Admission Number already exists in the same school
    const existingStudentInSchool = await UserModel.findOne({
      role: 'student',
      schoolId: school._id.toString(),
      schoolAdmissionNumber: { $regex: new RegExp(`^${escapeRegExp(cleanAdmissionNo)}$`, 'i') },
    });
    if (existingStudentInSchool) {
      return res.status(400).json({ error: 'Admission Number already exists in this school.' });
    }

    const cleanClass = className.replace(/[^0-9]/g, '') || '0';
    const cleanSection = section.trim().toUpperCase();

    if (!cleanSection) {
      return res.status(400).json({ error: 'Section is required' });
    }

    // Unique App Number / Student ID with Bounded Retry Limit
    const MAX_ID_ATTEMPTS = 15;
    let uniqueStudentId = '';
    let isUnique = false;

    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
      const randomSuffix = crypto.randomInt(1000, 10000);
      const candidateId = `STU-${cleanClass}${cleanSection}-${randomSuffix}`;
      const exists = await UserModel.findOne(
        { $or: [{ username: candidateId }, { uniqueStudentId: candidateId }] },
        { _id: 1 }
      ).lean();
      if (!exists) {
        uniqueStudentId = candidateId;
        isUnique = true;
        break;
      }
    }

    if (!isUnique) {
      return res.status(500).json({
        error: 'Unable to generate a unique Student ID after multiple attempts. Please try again.',
      });
    }

    // SEC-HIGH-01 & SEC-MED-03: Generate cryptographically secure initial temporary password
    const initialPassword = generateSecureTemporaryPassword(8);
    // SEC-04: Asynchronous non-blocking password hashing
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(initialPassword, salt);
    const newStudent = await UserModel.create({
      username: uniqueStudentId,
      role: 'student',
      passwordHash,
      mustChangePassword: true,
      schoolId: school._id.toString(),
      schoolName: school.name,
      studentName: studentName.trim(),
      className: className.trim(),
      section: cleanSection,
      schoolAdmissionNumber: cleanAdmissionNo,
      uniqueStudentId,
    });

    return res.status(201).json({
      student: formatDoc(newStudent),
      credentials: {
        username: uniqueStudentId,
        initialPassword,
      },
    });
  } catch (err: any) {
    if (
      err.code === 11000 &&
      (err.keyPattern?.schoolAdmissionNumber ||
        (err.message &&
          (err.message.includes('schoolAdmissionNumber') ||
            err.message.includes('schoolId_1_schoolAdmissionNumber_1'))))
    ) {
      return res.status(400).json({ error: 'Admission Number already exists in this school.' });
    }
    console.error('[Student Registration Error]:', err.message || err);
    return res.status(500).json({ error: 'Failed to register student' });
  }
});

// List Students (Filtered by school, class, section, search)
// SEC-HIGH-01: Prevent student accounts from enumerating other students
router.get('/students', authenticate, async (req: Request, res: Response) => {
  try {
    const pagination = parseStudentListPagination(req.query.page, req.query.pageSize, res);
    if (!pagination) return;
    const { page, pageSize, offset } = pagination;
    const { schoolId, className, section, search } = req.query as {
      schoolId?: string;
      className?: string;
      section?: string;
      search?: string;
    };

    const query: Record<string, unknown> = { role: 'student' };

    // Enforce access control
    if (req.user!.role === 'student') {
      // SEC-HIGH-01: A student can only view their own profile/account record
      const selfStudentId = req.user!.studentId || req.user!.username;
      query.$or = [
        { uniqueStudentId: selfStudentId },
        { username: selfStudentId },
      ];
    } else if (req.user!.role === 'school_admin') {
      query.schoolId = req.user!.schoolId;
    } else if (schoolId) {
      query.schoolId = schoolId;
    }

    if (className && req.user!.role !== 'student') {
      query.className = { $regex: new RegExp(`^${escapeRegExp(className.trim())}$`, 'i') };
    }
    if (section && req.user!.role !== 'student') {
      query.section = { $regex: new RegExp(`^${escapeRegExp(section.trim())}$`, 'i') };
    }
    if (search && req.user!.role !== 'student') {
      const q = escapeRegExp(search.trim());
      query.$or = [
        { studentName: { $regex: q, $options: 'i' } },
        { schoolAdmissionNumber: { $regex: q, $options: 'i' } },
        { uniqueStudentId: { $regex: q, $options: 'i' } },
        { username: { $regex: q, $options: 'i' } },
      ];
    }

    const [list, total] = await Promise.all([
      UserModel.find(query, { passwordHash: 0 }).sort({ studentName: 1, _id: 1 }).skip(offset).limit(pageSize),
      UserModel.countDocuments(query),
    ]);
    return res.json({ students: formatDocs<User>(list), pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
  } catch (err: any) {
    console.error('[List Students Error]:', err.message || err);
    return res.status(500).json({ error: 'Failed to list students' });
  }
});

// Update Student Profile
router.put('/students/:id', authenticate, rejectStudentRole('Students cannot edit student profiles'), parseJson1MiB, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { studentName, schoolAdmissionNumber, className, section } = req.body;

    // Student role cannot edit profiles
    if (req.user!.role === 'student') {
      return res.status(403).json({ error: 'Students cannot edit student profiles' });
    }

    // Find student by ID or uniqueStudentId
    let student = await UserModel.findById(id);
    if (!student) {
      student = await UserModel.findOne({ uniqueStudentId: id });
    }
    if (!student || student.role !== 'student') {
      return res.status(404).json({ error: 'Student not found' });
    }

    // Enforce school isolation for School Admins
    if (req.user!.role === 'school_admin' && student.schoolId !== req.user!.schoolId) {
      return res.status(403).json({ error: 'Forbidden: You cannot modify students from another school' });
    }

    // Validate required fields
    if (!studentName || !className || !section || !schoolAdmissionNumber) {
      return res.status(400).json({ error: 'Student Full Name, Admission Number, Class, and Section are all required' });
    }

    const cleanAdmissionNo = schoolAdmissionNumber.trim();
    if (!cleanAdmissionNo) {
      return res.status(400).json({ error: 'Admission Number is required' });
    }

    // Check whether the same Admission Number already exists in the same school (excluding current student)
    const existingStudentInSchool = await UserModel.findOne({
      _id: { $ne: student._id },
      role: 'student',
      schoolId: student.schoolId,
      schoolAdmissionNumber: { $regex: new RegExp(`^${escapeRegExp(cleanAdmissionNo)}$`, 'i') },
    });
    if (existingStudentInSchool) {
      return res.status(400).json({ error: 'Admission Number already exists in this school.' });
    }

    // Validate class (Class 1 to Class 12)
    const validClasses = [
      'Class 1', 'Class 2', 'Class 3', 'Class 4', 'Class 5', 'Class 6',
      'Class 7', 'Class 8', 'Class 9', 'Class 10', 'Class 11', 'Class 12',
    ];
    if (!validClasses.includes(className.trim())) {
      return res.status(400).json({ error: 'Class must be one of Class 1 through Class 12' });
    }

    const cleanSection = section.trim().toUpperCase();
    if (!cleanSection) {
      return res.status(400).json({ error: 'Section is required' });
    }

    // Update editable fields without altering username, uniqueStudentId, role, schoolId, or passwordHash
    student.studentName = studentName.trim();
    student.schoolAdmissionNumber = cleanAdmissionNo;
    student.className = className.trim();
    student.section = cleanSection;

    await student.save();

    const studentIdentifiers = [
      student.uniqueStudentId,
      student.username,
      student._id.toString(),
    ].filter(Boolean);

    // 1. Synchronize all StudentTestAssignment documents for this student across all historical/completed/active assessments
    // Strictly updates only studentName, schoolAdmissionNumber, className, and section.
    // Scores, answers, time taken, completion status, and test results are completely preserved.
    await StudentTestAssignmentModel.updateMany(
      {
        studentId: { $in: studentIdentifiers },
        $or: [
          { schoolId: student.schoolId },
          { schoolId: { $exists: false } },
          { schoolId: '' },
          { schoolId: null },
        ],
      },
      {
        $set: {
          studentName: student.studentName,
          schoolAdmissionNumber: student.schoolAdmissionNumber,
          className: student.className,
          section: student.section,
        },
      }
    );

    // 2. Synchronize all PublishHistory documents where this student appears in studentsStatus
    // Updates studentName, schoolAdmissionNumber, className, and section in studentsStatus.
    // Historical completion stats, dates, times, exit types, and scores are completely preserved.
    const matchingHistories = await PublishHistoryModel.find({
      studentsStatus: {
        $elemMatch: {
          $or: [
            { studentId: { $in: studentIdentifiers } },
            { uniqueStudentId: { $in: studentIdentifiers } },
          ],
        },
      },
    });

    for (const hDoc of matchingHistories) {
      let docModified = false;
      if (Array.isArray(hDoc.studentsStatus)) {
        for (const st of hDoc.studentsStatus) {
          const sKey = st.studentId || st.uniqueStudentId;
          if (studentIdentifiers.includes(sKey)) {
            st.studentName = student.studentName;
            st.schoolAdmissionNumber = student.schoolAdmissionNumber;
            st.className = student.className;
            st.section = student.section;
            docModified = true;
          }
        }
      }
      if (docModified) {
        hDoc.markModified('studentsStatus');
        await hDoc.save();
      }
    }

    await PublishHistoryModel.updateMany(
      {
        $or: [
          { 'studentsStatus.studentId': { $in: studentIdentifiers } },
          { 'studentsStatus.uniqueStudentId': { $in: studentIdentifiers } },
        ],
      },
      {
        $set: {
          'studentsStatus.$[elem].studentName': student.studentName,
          'studentsStatus.$[elem].schoolAdmissionNumber': student.schoolAdmissionNumber,
          'studentsStatus.$[elem].className': student.className,
          'studentsStatus.$[elem].section': student.section,
        },
      },
      {
        arrayFilters: [
          {
            $or: [
              { 'elem.studentId': { $in: studentIdentifiers } },
              { 'elem.uniqueStudentId': { $in: studentIdentifiers } },
            ],
          },
        ],
      }
    );

    return res.json({
      message: 'Student updated successfully',
      student: formatDoc(student),
    });
  } catch (err: any) {
    if (
      err.code === 11000 &&
      (err.keyPattern?.schoolAdmissionNumber ||
        (err.message &&
          (err.message.includes('schoolAdmissionNumber') ||
            err.message.includes('schoolId_1_schoolAdmissionNumber_1'))))
    ) {
      return res.status(400).json({ error: 'Admission Number already exists in this school.' });
    }
    return res.status(500).json({ error: 'Failed to update student' });
  }
});

// Delete Student
router.delete('/students/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    // Student role cannot delete profiles
    if (req.user!.role === 'student') {
      return res.status(403).json({ error: 'Students cannot delete student profiles' });
    }

    // Find student by ID or uniqueStudentId
    let student = await UserModel.findById(id);
    if (!student) {
      student = await UserModel.findOne({ uniqueStudentId: id });
    }
    if (!student || student.role !== 'student') {
      return res.status(404).json({ error: 'Student not found' });
    }

    // Enforce school isolation for School Admins
    if (req.user!.role === 'school_admin' && student.schoolId !== req.user!.schoolId) {
      return res.status(403).json({ error: 'Forbidden: You cannot delete students from another school' });
    }

    const studentUniqueId = student.uniqueStudentId;

    // Delete student user account document from MongoDB Atlas
    await UserModel.findByIdAndDelete(student._id);

    // Finding 7 Fix: Safely clean up unstarted assignments and synchronize PublishHistory,
    // while preserving completed and incomplete historical audit records.
    const notStartedAssignments = await StudentTestAssignmentModel.find({
      studentId: studentUniqueId,
      status: 'NOT_STARTED',
    });

    for (const a of notStartedAssignments) {
      await PublishHistoryModel.updateOne(
        { publishId: a.publishedTestId },
        {
          $pull: { studentsStatus: { studentId: studentUniqueId, status: 'NOT_STARTED' } },
          $inc: { totalRecipients: -1 },
        }
      );
    }
    await StudentTestAssignmentModel.deleteMany({ studentId: studentUniqueId, status: 'NOT_STARTED' });

    // For any historical attempts (COMPLETED / INCOMPLETE / IN_PROGRESS), preserve the record for audit integrity
    // and tag student name with '(Deleted)'
    await StudentTestAssignmentModel.updateMany(
      { studentId: studentUniqueId },
      { $set: { studentName: `${student.studentName || 'Student'} (Deleted)` } }
    );

    return res.json({
      success: true,
      message: `Student '${student.studentName}' (${studentUniqueId}) deleted successfully from MongoDB Atlas.`,
      deletedId: student._id.toString(),
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to delete student' });
  }
});
  return router;
}