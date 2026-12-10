import express from 'express';
import { createAssessmentTemplateRouter } from './assessmentTemplates.ts';
import { createReportsRouter } from './reports.ts';
import { createPublishHistoryRouter } from './publishHistory.ts';
import { createAuthenticationRouter } from './auth.ts';
import { createSchoolsStudentsRouter } from './schoolsStudents.ts';
import { createQuestionsRouter } from './questions.ts';
import { createPublishingRouter } from './publishing.ts';
import { createStudentAssessmentsRouter } from './studentAssessments.ts';
import {
  answerRateLimiter,
  canonicalizeRequestValue,
  cookieParsingFallback,
  escapeRegExp,
  firstAdminSetupRateLimiter,
  forgotPasswordRateLimiter,
  formatDoc,
  formatDocs,
  generateSecureTemporaryPassword,
  getServerAuthoritativeDateTimeStr,
  handleExcelUpload,
  handleMultipleImagesUpload,
  handleSingleImageUpload,
  loginRateLimiter,
  parseJson1MiB,
  parseJson2MiB,
  parseJson5MiB,
  parseStudentListPagination,
  refreshRateLimiter,
  rejectStudentRole,
  requireStudentRole,
  routeErrorHandler,
} from './support.ts';

const router = express.Router();

router.use(cookieParsingFallback);

// ==========================================
// 1. AUTHENTICATION & PASSWORD MANAGEMENT
// ==========================================
router.use(createAuthenticationRouter({ parseJson1MiB, firstAdminSetupRateLimiter, loginRateLimiter, refreshRateLimiter, forgotPasswordRateLimiter, escapeRegExp }));

// ==========================================
// 2. SUPER ADMIN: SCHOOL WORKSPACE MANAGEMENT
// ==========================================
router.use(createSchoolsStudentsRouter({ parseJson1MiB, parseStudentListPagination, escapeRegExp, formatDoc, formatDocs, rejectStudentRole, generateSecureTemporaryPassword }));

// ==========================================
// 4. QUESTION GROUPS & QUESTION BANK
// ==========================================
router.use(createQuestionsRouter({ parseJson1MiB, parseStudentListPagination, escapeRegExp, formatDoc, formatDocs, handleSingleImageUpload, handleMultipleImagesUpload, handleExcelUpload }));

// ==========================================
// 5. PUBLISH ASSESSMENT & TARGET METADATA
// ==========================================
router.use(createPublishingRouter({ parseJson2MiB, parseJson5MiB, parseStudentListPagination, escapeRegExp, formatDoc, formatDocs, canonicalizeRequestValue }));

// ==========================================
// 6. STUDENT ASSESSMENT PORTAL & EXECUTION
// ==========================================
router.use(createStudentAssessmentsRouter({ parseJson1MiB, parseJson5MiB, answerRateLimiter, requireStudentRole, getServerAuthoritativeDateTimeStr, escapeRegExp }));

// ==========================================
// 7. PUBLISH HISTORY & DRILL-DOWN
// ==========================================
router.use(createPublishHistoryRouter({ formatDoc, formatDocs }));

// ==========================================
// 8. REPORTS & STUDENT TEST TIMELINE
// ==========================================
router.use(createReportsRouter({ parseJson1MiB, parseStudentListPagination, escapeRegExp, formatDocs }));

// ==========================================
// 12. ASSESSMENT TEMPLATES
// ==========================================
router.use(createAssessmentTemplateRouter({ parseJson2MiB, formatDoc, formatDocs, escapeRegExp }));

router.use(routeErrorHandler);

export default router;
