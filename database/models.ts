import mongoose, { Schema } from 'mongoose';
import type { Document } from 'mongoose';
import type { QuestionAttemptLog, QuestionImage } from '../shared/types/question.ts';
import { validStudentBirthday } from '../shared/studentBirthday.ts';

// Indexes are provisioned only by the explicit database provisioning commands.
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

// ==========================================
// 1. USER SCHEMA & MODEL
// ==========================================
export const STUDENT_TALENT_IDS = ['drawing', 'music', 'singing', 'dancing', 'sports', 'acting', 'coding', 'mathematics', 'science', 'problem_solving', 'logical_thinking', 'creativity', 'reading', 'writing', 'storytelling', 'public_speaking', 'leadership', 'teamwork', 'photography', 'crafts', 'chess', 'gardening', 'cooking', 'designing'] as const;
const studentTalentSet = new Set<string>(STUDENT_TALENT_IDS);
const studentTalentNames = new Set(STUDENT_TALENT_IDS.map(id => id.replaceAll('_', ' ')));
const validStudentDate = function (this: mongoose.Document | mongoose.Query<unknown, unknown>, value: string) {
  // Keep unrelated updates to legacy records possible without accepting a newly written invalid date.
  if (this instanceof mongoose.Document && !this.isNew && !this.isModified('dateOfBirth')) return true;
  return validStudentBirthday(value);
};
const validCustomTalents = (values: string[]) => values.length <= 10 && values.every(v => typeof v === 'string' && v === v.trim().normalize('NFC') && v.length <= 100 && Buffer.byteLength(v, 'utf8') <= 200 && [...v].length <= 50 && v.length > 0 && !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(v) && !studentTalentNames.has(v.toLocaleLowerCase().replaceAll('_', ' '))) && new Set(values.map(v => v.toLocaleLowerCase())).size === values.length;
export interface IUserDocument extends Document {
  id?: string;
  username: string;
  role: 'super_admin' | 'student';
  passwordHash: string;
  mustChangePassword: boolean;
  passwordResetRequested?: boolean;
  passwordResetRequestedAt?: Date;
  schoolId?: string;
  schoolName?: string;
  studentName?: string;
  className?: string;
  section?: string;
  schoolAdmissionNumber?: string;
  uniqueStudentId?: string;
  tokenVersion?: number;
  studentProfile?: {
    gender?: 'male' | 'female';
    dateOfBirth?: string;
    selectedTalents: string[];
    customTalents: string[];
    completedAt?: Date;
    revision: number;
  };
  studentOnboardingDraft?: {
    schemaVersion: number;
    step: number;
    gender?: 'male' | 'female';
    dateOfBirth?: string;
    selectedTalents: string[];
    customTalents: string[];
    revision: number;
    updatedAt: Date;
    writeId: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

export const UserSchema = new Schema<IUserDocument>(
  {
    username: { type: String, required: true, unique: true, index: true },
    role: { type: String, required: true, enum: ['super_admin', 'student'], index: true },
    passwordHash: { type: String, required: true },
    mustChangePassword: { type: Boolean, default: true },
    passwordResetRequested: { type: Boolean, default: false, index: true },
    passwordResetRequestedAt: { type: Date },
    schoolId: { type: String, index: true },
    schoolName: { type: String },
    studentName: { type: String },
    className: { type: String, index: true },
    section: { type: String, index: true },
    schoolAdmissionNumber: { type: String, trim: true },
    uniqueStudentId: { type: String, index: true },
    tokenVersion: { type: Number, default: 0 },
    studentProfile: {
      type: new Schema({
        gender: { type: String, enum: ['male', 'female'] },
        dateOfBirth: { type: String, validate: validStudentDate },
        selectedTalents: { type: [String], default: [], validate: (v: string[]) => v.length <= 24 && v.every(id => studentTalentSet.has(id)) && new Set(v).size === v.length },
        customTalents: { type: [String], default: [], validate: validCustomTalents },
        completedAt: { type: Date },
        revision: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
      }, { _id: false }),
      default: undefined,
    },
    studentOnboardingDraft: {
      type: new Schema({
        schemaVersion: { type: Number, required: true, enum: [1] },
        step: { type: Number, required: true, min: 0, max: 3, validate: Number.isSafeInteger },
        gender: { type: String, enum: ['male', 'female'] },
        dateOfBirth: { type: String, validate: validStudentDate },
        selectedTalents: { type: [String], default: [], validate: (v: string[]) => v.length <= 24 && v.every(id => studentTalentSet.has(id)) && new Set(v).size === v.length },
        customTalents: { type: [String], default: [], validate: validCustomTalents },
        revision: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
        updatedAt: { type: Date, required: true },
        writeId: { type: String, required: true },
      }, { _id: false }),
      default: undefined,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        delete ret.passwordHash;
        delete ret.studentProfile;
        delete ret.studentOnboardingDraft;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        delete ret.passwordHash;
        delete ret.studentProfile;
        delete ret.studentOnboardingDraft;
        return ret;
      },
    },
  }
);

export const studentIdCollation = { locale: 'en', strength: 2 } as const;
UserSchema.index(
  { role: 1, uniqueStudentId: 1 },
  {
    name: 'student_uniqueStudentId_ci',
    unique: true,
    partialFilterExpression: { role: 'student', uniqueStudentId: { $type: 'string' } },
    collation: studentIdCollation,
  },
);
UserSchema.index({ role: 1, schoolId: 1, className: 1, section: 1 });
UserSchema.index(
  { schoolId: 1, schoolAdmissionNumber: 1 },
  {
    unique: true,
    partialFilterExpression: {
      role: 'student',
      schoolId: { $type: 'string' },
      schoolAdmissionNumber: { $type: 'string' },
    },
  }
);

export interface IAuthSessionDocument extends Document {
  sid: string;
  userId: string;
  currentRefreshJti: string;
  tokenVersion: number;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export const AuthSessionSchema = new Schema<IAuthSessionDocument>(
  {
    sid: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    currentRefreshJti: { type: String, required: true, unique: true },
    tokenVersion: { type: Number, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

AuthSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export interface IFirstAdminSetupStateDocument extends Document<'first-admin'> {
  _id: 'first-admin';
  status: 'uninitialized' | 'completed';
  completedAt?: Date;
  initialAdminId?: mongoose.Types.ObjectId;
}

export const FirstAdminSetupStateSchema = new Schema<IFirstAdminSetupStateDocument>(
  {
    _id: { type: String, required: true },
    status: { type: String, required: true, enum: ['uninitialized', 'completed'] },
    completedAt: { type: Date },
    initialAdminId: { type: Schema.Types.ObjectId },
  },
  { collection: 'firstadminsetupstates', versionKey: false },
);

// ==========================================
// 2. SCHOOL SCHEMA & MODEL
// ==========================================
export interface ISchoolDocument extends Document {
  id?: string;
  name: string;
  code: string;
  createdAt: Date;
  updatedAt: Date;
}

export const SchoolSchema = new Schema<ISchoolDocument>(
  {
    name: { type: String, required: true },
    code: { type: String, required: true, unique: true, uppercase: true, index: true },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// ==========================================
// 3. QUESTION GROUP SCHEMA & MODEL
// ==========================================
export interface IQuestionGroupDocument extends Document {
  id?: string;
  name: string;
  description?: string;
  createdAt: Date;
  updatedAt: Date;
}

export const QuestionGroupSchema = new Schema<IQuestionGroupDocument>(
  {
    name: { type: String, required: true, unique: true, index: true },
    description: { type: String, default: '' },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// ==========================================
// 4. QUESTION SCHEMA & MODEL
// ==========================================
export interface IQuestionDocument extends Document {
  id?: string;
  groupId: string;
  groupName: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  questionType?: string;
  answerType?: 'single' | 'multiple';
  isRanking?: boolean;
  isRankingQuestion?: boolean;
  content: string;
  timeSeconds?: number | null;
  points?: number | null;
  options: string[];
  correctAnswer?: unknown;
  correctAnswers?: string[];
  enableWrittenExplanation?: boolean;
  defaultInput?: boolean;
  scoringGuide?: string;
  expectedResponse?: unknown;
  images?: QuestionImage[];
  imageLayout?: 'single_top' | 'comparison' | 'options_grid' | 'auto';
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export const QuestionSchema = new Schema<IQuestionDocument>(
  {
    groupId: { type: String, required: true, index: true },
    groupName: { type: String, required: true },
    difficulty: { type: String, required: true, enum: ['Easy', 'Medium', 'Hard'], index: true },
    questionType: { type: String, required: false },
    answerType: { type: String, enum: ['single', 'multiple'], default: 'single' },
    isRanking: { type: Boolean, default: false },
    isRankingQuestion: { type: Boolean, default: false },
    content: { type: String, required: true },
    timeSeconds: { type: Number, required: false, default: null },
    points: { type: Number, required: false, default: null },
    options: { type: [String], default: [] },
    correctAnswer: { type: Schema.Types.Mixed, required: false, default: null },
    correctAnswers: { type: [String], default: [] },
    enableWrittenExplanation: { type: Boolean, default: false },
    defaultInput: { type: Boolean, default: true },
    scoringGuide: { type: String, required: false },
    expectedResponse: { type: Schema.Types.Mixed, required: false },
    images: { type: [Schema.Types.Mixed], default: [] },
    imageLayout: {
      type: String,
      enum: ['single_top', 'comparison', 'options_grid', 'auto'],
      default: 'auto',
    },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

QuestionSchema.index({ createdAt: -1, _id: -1 });
QuestionSchema.index({ groupId: 1, difficulty: 1, createdAt: -1, _id: -1 });

// ==========================================
// 5. PUBLISHED TEST SCHEMA & MODEL
// ==========================================
export interface IPublishedTestDocument extends Document {
  id?: string;
  idempotencyKey?: string;
  requestFingerprint?: string;
  publishState?: 'PUBLISHING' | 'COMPLETE' | 'FAILED';
  failureReason?: string;
  failedAt?: Date;
  publishName: string;
  publishMode: 'Selected Questions' | 'Random Questions';
  target: {
    schoolId: string;
    schoolIds?: string[];
    schoolName?: string;
    schoolNames?: string[];
    classes: string[];
    sections: string[];
    studentIds?: string[];
  };
  targets?: Array<{
    schoolIds: string[];
    schoolNames?: string[];
    classes: string[];
    sections: string[];
    studentIds?: string[];
  }>;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  startAtUtc?: Date | null;
  endAtUtc?: Date | null;
  deadlineProcessedAt?: Date | null;
  shuffle: boolean;
  questionIds: string[];
  questionsSnapshot?: QuestionAttemptLog[];
  randomCount?: number;
  createdBy?: string;
  status?: 'ACTIVE' | 'PAUSED';
  isPaused?: boolean;
  publishedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export const PublishedTestSchema = new Schema<IPublishedTestDocument>(
  {
    publishName: { type: String, required: true, index: true },
    idempotencyKey: { type: String },
    requestFingerprint: { type: String },
    publishState: { type: String, enum: ['PUBLISHING', 'COMPLETE', 'FAILED'] },
    failureReason: { type: String },
    failedAt: { type: Date },
    publishMode: { type: String, required: true, enum: ['Selected Questions', 'Random Questions'] },
    status: { type: String, enum: ['ACTIVE', 'PAUSED'], default: 'ACTIVE', index: true },
    isPaused: { type: Boolean, default: false, index: true },
    publishedAt: { type: Date },
    target: {
      schoolId: { type: String, default: '', index: true },
      schoolIds: { type: [String], default: [] },
      schoolName: { type: String, default: '' },
      schoolNames: { type: [String], default: [] },
      classes: { type: [String], default: [] },
      sections: { type: [String], default: [] },
      studentIds: { type: [String], default: [] },
    },
    targets: {
      type: [
        {
          schoolIds: { type: [String], default: [] },
          schoolNames: { type: [String], default: [] },
          classes: { type: [String], default: [] },
          sections: { type: [String], default: [] },
          studentIds: { type: [String], default: [] },
        },
      ],
      default: [],
    },
    startDate: { type: String, required: true },
    startTime: { type: String, required: true },
    endDate: { type: String, required: true },
    endTime: { type: String, required: true },
    startAtUtc: { type: Date, default: null },
    endAtUtc: { type: Date, default: null },
    deadlineProcessedAt: { type: Date, default: null },
    shuffle: { type: Boolean, default: false },
    questionIds: { type: [String], default: [] },
    questionsSnapshot: [{ type: Schema.Types.Mixed }],
    randomCount: { type: Number, default: 5 },
    createdBy: { type: String },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

PublishedTestSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
PublishedTestSchema.index({ deadlineProcessedAt: 1, endAtUtc: 1 });
PublishedTestSchema.index({ deadlineProcessedAt: 1, endDate: 1 });
PublishedTestSchema.index({ deadlineProcessedAt: 1, _id: 1 });

// ==========================================
// 6. STUDENT TEST ASSIGNMENT SCHEMA & MODEL
// ==========================================
export interface IStudentTestAssignmentDocument extends Document {
  id?: string;
  publishedTestId: string;
  publishName: string;
  studentId: string;
  studentName: string;
  schoolAdmissionNumber?: string;
  schoolId: string;
  schoolName: string;
  className: string;
  section: string;
  status: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'INCOMPLETE' | 'LOCKED_INCOMPLETE';
  exitType?: 'EXIT' | 'LOGOUT' | string | null;
  scoreOutOf100: number;
  totalPointsEarned: number;
  totalQuestions: number;
  correctCount: number;
  wrongCount: number;
  totalTimeTakenSeconds: number;
  questions: QuestionAttemptLog[];
  startedAt?: Date;
  activeQuestionId?: string | null;
  activeQuestionStartedAt?: Date | null;
  activeQuestionDeadlineAt?: Date | null;
  timerVersion?: number;
  completedAt?: Date;
  scheduledDeadlineAt?: Date;
  autoSubmittedAt?: Date;
  lockedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export const StudentTestAssignmentSchema = new Schema<IStudentTestAssignmentDocument>(
  {
    publishedTestId: { type: String, required: true, index: true },
    publishName: { type: String, required: true },
    studentId: { type: String, required: true, index: true },
    studentName: { type: String, default: '' },
    schoolAdmissionNumber: { type: String, default: '' },
    schoolId: { type: String, required: true, index: true },
    schoolName: { type: String, default: '' },
    className: { type: String, required: true },
    section: { type: String, required: true },
    status: {
      type: String,
      required: true,
      enum: ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'INCOMPLETE', 'LOCKED_INCOMPLETE'],
      default: 'NOT_STARTED',
      index: true,
    },
    exitType: {
      type: String,
      enum: ['EXIT', 'LOGOUT', null],
      default: null,
      index: true,
    },
    scoreOutOf100: { type: Number, default: 0 },
    totalPointsEarned: { type: Number, default: 0 },
    totalQuestions: { type: Number, default: 0 },
    correctCount: { type: Number, default: 0 },
    wrongCount: { type: Number, default: 0 },
    totalTimeTakenSeconds: { type: Number, default: 0 },
    questions: [{ type: Schema.Types.Mixed }],
    startedAt: { type: Date },
    activeQuestionId: { type: String },
    activeQuestionStartedAt: { type: Date },
    activeQuestionDeadlineAt: { type: Date },
    timerVersion: { type: Number },
    completedAt: { type: Date },
    scheduledDeadlineAt: { type: Date },
    autoSubmittedAt: { type: Date },
    lockedAt: { type: Date },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Compound Unique Index: prevents duplicate assignments of the same test to the same student
StudentTestAssignmentSchema.index({ publishedTestId: 1, studentId: 1 }, { unique: true });
StudentTestAssignmentSchema.index({ studentId: 1, createdAt: -1 });
StudentTestAssignmentSchema.index({ schoolId: 1, status: 1 });
StudentTestAssignmentSchema.index({ publishedTestId: 1, schoolId: 1 });
StudentTestAssignmentSchema.index({ publishedTestId: 1, status: 1, _id: 1 });

// ==========================================
// 7. PUBLISH HISTORY SCHEMA & MODEL
// ==========================================
export interface IPublishHistoryDocument extends Document {
  id?: string;
  publishId: string;
  publishName: string;
  date: string;
  time: string;
  startDate?: string;
  startTime?: string;
  endDate?: string;
  endTime?: string;
  schoolId: string;
  schoolName: string;
  schoolIds?: string[];
  schoolNames?: string[];
  classes: string[];
  sections: string[];
  totalRecipients: number;
  targets?: Array<{
    schoolIds: string[];
    schoolNames?: string[];
    classes: string[];
    sections: string[];
  }>;
  publishMode: 'Selected Questions' | 'Random Questions';
  shuffle?: boolean;
  assignedQuestionsCount: number;
  questionIds?: string[];
  questionsSnapshot?: QuestionAttemptLog[];
  randomCount?: number;
  completedCount: number;
  incompleteCount: number;
  studentsStatus: any[];
  status?: 'ACTIVE' | 'PAUSED';
  isPaused?: boolean;
  publishedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export const PublishHistorySchema = new Schema<IPublishHistoryDocument>(
  {
    publishId: { type: String, required: true, unique: true, index: true },
    publishName: { type: String, required: true },
    status: { type: String, enum: ['ACTIVE', 'PAUSED'], default: 'ACTIVE', index: true },
    isPaused: { type: Boolean, default: false, index: true },
    publishedAt: { type: Date },
    date: { type: String, required: true },
    time: { type: String, required: true },
    startDate: { type: String, required: false },
    startTime: { type: String, required: false },
    endDate: { type: String, required: false },
    endTime: { type: String, required: false },
    schoolId: { type: String, required: true, index: true },
    schoolName: { type: String, required: true },
    schoolIds: { type: [String], default: [] },
    schoolNames: { type: [String], default: [] },
    classes: { type: [String], default: [] },
    sections: { type: [String], default: [] },
    totalRecipients: { type: Number, default: 0 },
    targets: {
      type: [
        {
          schoolIds: { type: [String], default: [] },
          schoolNames: { type: [String], default: [] },
          classes: { type: [String], default: [] },
          sections: { type: [String], default: [] },
        },
      ],
      default: [],
    },
    publishMode: { type: String, required: true },
    assignedQuestionsCount: { type: Number, default: 0 },
    questionIds: { type: [String], default: [] },
    questionsSnapshot: [{ type: Schema.Types.Mixed }],
    randomCount: { type: Number },
    completedCount: { type: Number, default: 0 },
    incompleteCount: { type: Number, default: 0 },
    studentsStatus: [{ type: Schema.Types.Mixed }],
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

PublishHistorySchema.index({ updatedAt: -1, createdAt: -1 });

// ==========================================
// 7A. PUBLISH HISTORY STUDENT STATUS MODEL
// ==========================================
export interface IPublishHistoryStudentDocument extends Document {
  publishHistoryId: mongoose.Types.ObjectId;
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
  createdAt: Date;
  updatedAt: Date;
}

export const PublishHistoryStudentSchema = new Schema<IPublishHistoryStudentDocument>(
  {
    publishHistoryId: { type: Schema.Types.ObjectId, ref: 'PublishHistory', required: true },
    publishId: { type: String, required: true },
    studentId: { type: String, required: true },
    uniqueStudentId: { type: String },
    studentName: { type: String },
    schoolAdmissionNumber: { type: String },
    schoolId: { type: String },
    schoolName: { type: String },
    className: { type: String },
    section: { type: String },
    // Keep these open to historical values: the existing embedded Mixed array has no enum constraint.
    status: { type: String },
    scoreOutOf100: { type: Number },
    exitType: { type: String },
    completionDate: { type: String },
    completionTime: { type: String },
  },
  {
    timestamps: true,
    strict: false,
    collection: 'PublishHistoryStudents',
  },
);

// Parent lookup/cascade and current publication-plus-student status lookups.
PublishHistoryStudentSchema.index({ publishHistoryId: 1 });
PublishHistoryStudentSchema.index({ publishId: 1, studentId: 1 }, { unique: true });

export const UserModel = mongoose.models.User || mongoose.model<IUserDocument>('User', UserSchema);
export const AuthSessionModel = mongoose.models.AuthSession || mongoose.model<IAuthSessionDocument>('AuthSession', AuthSessionSchema);
export const FirstAdminSetupStateModel = mongoose.models.FirstAdminSetupState || mongoose.model<IFirstAdminSetupStateDocument>('FirstAdminSetupState', FirstAdminSetupStateSchema);
export const SchoolModel = mongoose.models.School || mongoose.model<ISchoolDocument>('School', SchoolSchema);
export const QuestionGroupModel = mongoose.models.QuestionGroup || mongoose.model<IQuestionGroupDocument>('QuestionGroup', QuestionGroupSchema);
export const QuestionModel = mongoose.models.Question || mongoose.model<IQuestionDocument>('Question', QuestionSchema);
export const PublishedTestModel = mongoose.models.PublishedTest || mongoose.model<IPublishedTestDocument>('PublishedTest', PublishedTestSchema);
export const StudentTestAssignmentModel = mongoose.models.StudentTestAssignment || mongoose.model<IStudentTestAssignmentDocument>('StudentTestAssignment', StudentTestAssignmentSchema);
export const PublishHistoryModel = mongoose.models.PublishHistory || mongoose.model<IPublishHistoryDocument>('PublishHistory', PublishHistorySchema);
export const PublishHistoryStudentsModel = mongoose.models.PublishHistoryStudents || mongoose.model<IPublishHistoryStudentDocument>(
  'PublishHistoryStudents',
  PublishHistoryStudentSchema,
  'PublishHistoryStudents',
);

// ==========================================
// 8. ASSESSMENT TEMPLATE SCHEMA & MODEL
// ==========================================
export interface IAssessmentTemplateDocument extends Document {
  id?: string;
  name: string;
  publishMode: 'Selected Questions' | 'Random Questions';
  selectedQuestionIds: string[];
  randomSelectedDifficulties?: string[];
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
  createdAt: Date;
  updatedAt: Date;
}

export const AssessmentTemplateSchema = new Schema<IAssessmentTemplateDocument>(
  {
    name: { type: String, required: true, unique: true, trim: true, index: true },
    publishMode: { type: String, required: true, enum: ['Selected Questions', 'Random Questions'] },
    selectedQuestionIds: { type: [String], default: [] },
    randomSelectedDifficulties: { type: [String], default: [] },
    shuffleQuestions: { type: Boolean, default: false },
    randomCount: { type: Number, default: 5 },
    targets: {
      type: [
        {
          id: { type: String },
          selectedSchoolIds: { type: [String], default: [] },
          selectedClasses: { type: [String], default: [] },
          selectedSections: { type: [String], default: [] },
          selectedStudentIds: { type: [String], default: [] },
        },
      ],
      default: [],
    },
    createdBy: { type: String },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

export const AssessmentTemplateModel =
  mongoose.models.AssessmentTemplate ||
  mongoose.model<IAssessmentTemplateDocument>('AssessmentTemplate', AssessmentTemplateSchema);

