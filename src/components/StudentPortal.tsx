import { authenticatedFetch, hasAuthenticatedSession } from '../auth/authClient.ts';
import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import {
  Clock,
  AlertOctagon,
  Check,
  ArrowRight,
  RefreshCw,
  Trophy,
} from 'lucide-react';
import { FlameMiniGameCanvas, containDialogFocus, inertOutsideDialog } from './FlameMiniGameCanvas.tsx';
import { ProfileMenu } from './ProfileMenu.tsx';
import { StudentOnboarding } from './StudentOnboarding.tsx';
import { isStudentProfile, shouldShowStudentOnboarding } from '../studentProfile.ts';
import { StudentDashboardHome } from './StudentDashboardHome.tsx';
import { StudentMyProfile } from './StudentMyProfile.tsx';
import { StudentEditProfile, type StudentEditProfilePayload } from './StudentEditProfile.tsx';
import { checkStudentEditStatus, classifyStudentEditSnapshot, remainingRetrySeconds, retryAfterDeadline, saveStudentEditProfile, type EditSaveOutcome } from '../utils/studentEditProfileSave.ts';
import confetti from 'canvas-confetti';
import {
  classifySubmitResponse,
  fetchJsonWithTimeout,
  formatIncompleteMessage,
  getAttemptPosition,
  reconcileSubmissionStatus,
  saveStudentAnswer,
  type PendingStudentAnswer,
  type SubmissionPhase,
} from '../utils/studentAnswerSave.ts';
import { formatClassLabel } from '../utils/formatClassLabel.ts';
import { scheduleEligibilityRefresh } from '../utils/studentDashboardEligibility.ts';
import { groupStudentAssessments } from '../utils/studentDashboardPresentation.ts';
import { captureStudentScroll, clampStudentScroll, discardStudentScrollSnapshot, readStudentRouteScroll, saveStudentScroll, takeStudentScroll, type StudentScrollView } from '../utils/studentScrollRestoration.ts';
import './StudentDashboard.css';
import './StudentDashboardHome.css';
import './StudentMyProfile.css';
import './StudentEditProfile.css';
import { getAuthHeaders, getCsrfToken } from '../utils/csrf.ts';
import type { AuthenticatedUser, StudentAssignmentView, StudentProfile } from '../types.ts';
import type { StudentAnswerValue } from '../../shared/types/index.ts';

interface StudentPortalProps {
  token: string;
  user: AuthenticatedUser;
  onLogout: () => void | Promise<void>;
  profileRoute: boolean;
  editRoute: boolean;
  onNavigateProfile: () => void;
  onBackFromProfile: () => void;
  onNavigateEditProfile: () => void;
  onBackFromEditProfile: () => void;
  onNavigateHome: () => void;
  onRegisterEditGuard: (guard: ((proceed: () => void) => boolean) | null) => void;
  onProfileSaved: (accountId: string, profile: StudentProfile) => void;
  onStudentRefreshed: (accountId: string, fresh: AuthenticatedUser) => void;
}

function PuzzleMark() {
  return <svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M4 4h17v7c0 2 1 3 3 3s3-1 3-3V4h17v17h-7c-2 0-3 1-3 3s1 3 3 3h7v17H27v-7c0-2-1-3-3-3s-3 1-3 3v7H4V27h7c2 0 3-1 3-3s-1-3-3-3H4V4Z" fill="currentColor"/><circle cx="24" cy="24" r="5" fill="#F8D56B"/></svg>;
}

export function StudentPortal({ token, user, onLogout, profileRoute, editRoute, onNavigateProfile, onBackFromProfile, onNavigateEditProfile, onBackFromEditProfile, onNavigateHome, onRegisterEditGuard, onProfileSaved, onStudentRefreshed }: StudentPortalProps) {
  const [studentProfile, setStudentProfile] = useState<AuthenticatedUser>(user);
  const [editBaseProfile, setEditBaseProfile] = useState<StudentProfile | null>(null);
  const [editFormVersion, setEditFormVersion] = useState(0);
  const [editBusy, setEditBusy] = useState(false);
  const editBusyRef = useRef(false);
  const [editOutcome, setEditOutcome] = useState<EditSaveOutcome | null>(null);
  const [editRateUntil, setEditRateUntil] = useState(0);
  const [editRateRemaining, setEditRateRemaining] = useState(0);
  const [editDirty, setEditDirty] = useState(false);
  const editDirtyRef = useRef(false);
  const editPendingRequest = useRef<StudentEditProfilePayload | null>(null);
  const editPendingAccountId = useRef<string | null>(null);
  const editAbort = useRef<AbortController | null>(null);
  const editGeneration = useRef(0);
  const editLeaveAction = useRef<(() => void) | null>(null);
  const [showEditLeave, setShowEditLeave] = useState(false);
  const editLeaveDialog = useRef<HTMLDivElement>(null);
  const [assessmentList, setAssessmentList] = useState<
    { status: 'loading' | 'error' } | { status: 'success'; tests: StudentAssignmentView[] }
  >({ status: 'loading' });
  const assessmentListRequest = useRef(0);
  const assessmentListPending = useRef(false);
  const assessmentListCancel = useRef<(() => void) | null>(null);
  const hasShownOnboarding = useRef(false);
  const hasPresentedAssessmentList = useRef(false);
  const lastReturnRefreshAt = useRef(0);
  const [activeTest, setActiveTest] = useState<StudentAssignmentView | null>(null);
  const [deadlineReached, setDeadlineReached] = useState(false);
  const deadlineMonotonicAtRef = useRef<number | null>(null);
  const deadlineAssignmentRef = useRef<string | null>(null);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [answersMap, setAnswersMap] = useState<Record<string, { answer: StudentAnswerValue; writtenExplanation?: string; timeTaken: number }>>({});
  const [currentSelectedAnswer, setCurrentSelectedAnswer] = useState<StudentAnswerValue>(null);
  const [currentWrittenExplanation, setCurrentWrittenExplanation] = useState<string>('');

  // Refs to guarantee fresh, non-stale state access inside timer callbacks
  const currentSelectedAnswerRef = useRef<StudentAnswerValue>(null);
  const currentWrittenExplanationRef = useRef<string>('');
  const answersMapRef = useRef<Record<string, { answer: StudentAnswerValue; writtenExplanation?: string; timeTaken: number }>>({});
  const activeTestRef = useRef<StudentAssignmentView | null>(null);
  const currentQuestionIndexRef = useRef<number>(0);
  const isSubmittingRef = useRef<boolean>(false);
  const startRequestPendingRef = useRef(false);
  const [pendingStartAssignmentId, setPendingStartAssignmentId] = useState<string | null>(null);

  // Per-question timer
  const [timeRemaining, setTimeRemaining] = useState<number>(30);
  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timerExpiryTriggeredRef = useRef<string | null>(null);
  const pendingExpiryRef = useRef<StudentAssignmentView | null>(null);

  const [testResult, setTestResult] = useState<Record<string, unknown> | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submissionPhase, setSubmissionPhase] = useState<SubmissionPhase>('idle');
  const [submissionNotice, setSubmissionNotice] = useState<string | null>(null);
  const [submissionNeedsCheck, setSubmissionNeedsCheck] = useState(false);
  const submissionPhaseRef = useRef<SubmissionPhase>('idle');
  const submissionNeedsCheckRef = useRef(false);
  const submissionGenRef = useRef(0);
  const submissionAbortRef = useRef<AbortController | null>(null);
  const deadlineReachedRef = useRef(false);
  const logoutInProgressRef = useRef(false);
  const attemptAbortControllersRef = useRef(new Set<AbortController>());
  const unmountedRef = useRef(false);
  const [isSavingAnswer, setIsSavingAnswer] = useState(false);
  const [answerSaveFailed, setAnswerSaveFailed] = useState(false);
  const isSavingAnswerRef = useRef(false);
  const pendingAnswerRef = useRef<PendingStudentAnswer | null>(null);
  const pendingAnswerSavesRef = useRef<Set<Promise<void>>>(new Set());

  const answerSaveFailureMessage = "We couldn't save your answer. Your answer is still here. Retry saving before continuing or exiting.";

  const getSubmissionPhase = (): SubmissionPhase => submissionPhaseRef.current;

  const updateSubmissionPhase = (phase: SubmissionPhase) => {
    submissionPhaseRef.current = phase;
    setSubmissionPhase(phase);
    const submitting = phase === 'submitting';
    isSubmittingRef.current = submitting;
    setIsSubmitting(submitting);
  };

  const setSubmissionNeedsCheckState = (value: boolean) => {
    submissionNeedsCheckRef.current = value;
    setSubmissionNeedsCheck(value);
  };

  const isAssessmentDeadlineReached = () =>
    deadlineReachedRef.current ||
    (deadlineMonotonicAtRef.current != null && performance.now() >= deadlineMonotonicAtRef.current);

  const stopAssessmentTimers = () => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
  };

  const cancelSubmissionRecovery = (resetPhase = true) => {
    submissionGenRef.current++;
    submissionAbortRef.current?.abort();
    submissionAbortRef.current = null;
    pendingExpiryRef.current = null;
    if (resetPhase) {
      updateSubmissionPhase('idle');
    }
  };

  const waitForPendingAnswerSaves = async () => {
    const pendingSaves = Array.from(pendingAnswerSavesRef.current);
    if (pendingSaves.length > 0) {
      const results = await Promise.allSettled(pendingSaves);
      if (results.some((result) => result.status === 'rejected')) {
        throw new Error(answerSaveFailureMessage);
      }
    }
    if (pendingAnswerRef.current) throw new Error(answerSaveFailureMessage);
  };

  useEffect(() => {
    currentSelectedAnswerRef.current = currentSelectedAnswer;
  }, [currentSelectedAnswer]);

  useEffect(() => {
    currentWrittenExplanationRef.current = currentWrittenExplanation;
  }, [currentWrittenExplanation]);

  useEffect(() => {
    answersMapRef.current = answersMap;
  }, [answersMap]);

  useEffect(() => {
    activeTestRef.current = activeTest;
  }, [activeTest]);

  useEffect(() => {
    currentQuestionIndexRef.current = currentQuestionIndex;
  }, [currentQuestionIndex]);

  useEffect(() => {
    isSubmittingRef.current = isSubmitting;
  }, [isSubmitting]);

  useEffect(() => {
    deadlineReachedRef.current = deadlineReached;
  }, [deadlineReached]);

  const getHeaders = () => getAuthHeaders(token);
  const headers = getHeaders();

  const getClientHeaders = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const clientDateTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    return getAuthHeaders(token, {
      'x-client-now': clientDateTime,
    });
  };

  const loadStudentTests = async () => {
    if (assessmentListPending.current) return;
    assessmentListPending.current = true;
    const request = ++assessmentListRequest.current;
    setAssessmentList({ status: 'loading' });
    const controller = new AbortController();
    let rejectDeadline!: (error: Error) => void;
    const deadline = new Promise<never>((_, reject) => { rejectDeadline = reject; });
    const cancel = () => {
      controller.abort();
      rejectDeadline(new Error('Assessment list request cancelled'));
    };
    assessmentListCancel.current = cancel;
    const timeout = setTimeout(() => {
      controller.abort();
      rejectDeadline(new Error('Assessment list request timed out'));
    }, 15000);
    try {
      const data = await Promise.race([deadline, (async () => {
        const res = await authenticatedFetch('/api/student/tests', {
          headers: getClientHeaders(),
          signal: controller.signal,
        });
        if (res.status === 401 && !hasAuthenticatedSession()) return null;
        if (!res.ok) throw new Error('Assessment list request failed');
        return res.json();
      })()]);
      if (data === null) return;
      if (!Array.isArray(data)) throw new Error('Invalid assessment list response');
      if (request === assessmentListRequest.current) setAssessmentList({ status: 'success', tests: data });
    } catch {
      if (request === assessmentListRequest.current) setAssessmentList({ status: 'error' });
    } finally {
      clearTimeout(timeout);
      if (assessmentListCancel.current === cancel) assessmentListCancel.current = null;
      if (request === assessmentListRequest.current) assessmentListPending.current = false;
    }
  };

  const cancelAssessmentListRequest = () => {
    ++assessmentListRequest.current;
    assessmentListPending.current = false;
    assessmentListCancel.current?.();
    assessmentListCancel.current = null;
  };

  const refreshProfile = async () => {
    try {
      const res = await authenticatedFetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const fresh = await res.json() as AuthenticatedUser;
        if (!user.id || fresh.id !== user.id || fresh.role !== 'student' || unmountedRef.current) return;
        setStudentProfile((previous) => {
          const oldRevision = previous.studentProfile?.revision ?? -1;
          const newRevision = fresh.studentProfile?.revision ?? -1;
          return newRevision >= oldRevision ? fresh : previous;
        });
        onStudentRefreshed(user.id, fresh);
      }
    } catch (e) {
      console.error('Failed to refresh student profile', e);
    }
  };

  useEffect(() => {
    unmountedRef.current = false;
    loadStudentTests();
    refreshProfile();
    return () => {
      unmountedRef.current = true;
      for (const controller of attemptAbortControllersRef.current) controller.abort();
      attemptAbortControllersRef.current.clear();
      cancelAssessmentListRequest();
      editAbort.current?.abort();
      ++editGeneration.current;
      cancelSubmissionRecovery(false);
      stopAssessmentTimers();
    };
  }, []);

  useEffect(() => {
    if (assessmentList.status !== 'success' || activeTest) return;
    return scheduleEligibilityRefresh(assessmentList.tests, () => {
      if (!activeTestRef.current && document.visibilityState === 'visible') loadStudentTests();
    });
  }, [assessmentList, activeTest]);

  const fetchBoundedStatus = (testId: string, signal?: AbortSignal) =>
    fetchJsonWithTimeout(
      authenticatedFetch,
      `/api/student/tests/${testId}/status`,
      { headers: getClientHeaders(), cache: 'no-store' },
      5000,
      signal,
    );

  const applyCompletedSubmission = (testId: string, result: Record<string, unknown>, celebrate: boolean) => {
    if (unmountedRef.current || logoutInProgressRef.current) return;
    const current = activeTestRef.current;
    if (!current || (current.assignmentId || current._id || current.id) !== testId) return;
    cancelSubmissionRecovery(true);
    stopAssessmentTimers();
    setSubmissionNeedsCheckState(false);
    setSubmissionNotice(null);
    setErrorMsg(null);
    pendingAnswerRef.current = null;
    setAnswerSaveFailed(false);
    activeTestRef.current = null;
    setTestResult(result);
    setActiveTest(null);
    if (celebrate && !result.autoSubmittedAt) {
      const prefersReducedMotion =
        typeof window !== 'undefined' && window.matchMedia
          ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
          : false;
      if (!prefersReducedMotion) {
        confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
      }
    }
    loadStudentTests();
  };

  const applyTerminalIncomplete = (testId: string, message: string) => {
    if (unmountedRef.current || logoutInProgressRef.current) return;
    const current = activeTestRef.current;
    if (!current || (current.assignmentId || current._id || current.id) !== testId) return;
    cancelSubmissionRecovery(true);
    stopAssessmentTimers();
    setSubmissionNeedsCheckState(false);
    setSubmissionNotice(null);
    activeTestRef.current = null;
    setActiveTest(null);
    setErrorMsg(message);
    loadStudentTests();
  };

  const runSubmissionStatusCheck = async (testId: string, celebrateOnComplete: boolean) => {
    if (unmountedRef.current || logoutInProgressRef.current) return null;
    const current = activeTestRef.current;
    if (!current || (current.assignmentId || current._id || current.id) !== testId) return null;

    const generation = ++submissionGenRef.current;
    submissionAbortRef.current?.abort();
    const controller = new AbortController();
    submissionAbortRef.current = controller;
    updateSubmissionPhase('checking');
    setSubmissionNotice('Checking your submission status...');
    setErrorMsg(null);

    const isStale = () =>
      unmountedRef.current ||
      logoutInProgressRef.current ||
      submissionGenRef.current !== generation ||
      (activeTestRef.current?.assignmentId || activeTestRef.current?._id || activeTestRef.current?.id) !== testId;

    const outcome = await reconcileSubmissionStatus({
      fetchStatus: (signal) => fetchBoundedStatus(testId, signal),
      signal: controller.signal,
      isCancelled: isStale,
    });
    if (submissionAbortRef.current === controller) submissionAbortRef.current = null;
    if (!outcome || isStale()) return null;

    if (outcome.kind === 'completed') {
      applyCompletedSubmission(testId, outcome.result, celebrateOnComplete);
    } else if (outcome.kind === 'incomplete') {
      applyTerminalIncomplete(testId, outcome.message);
    } else if (outcome.kind === 'not_started') {
      cancelSubmissionRecovery(true);
      stopAssessmentTimers();
      setSubmissionNeedsCheckState(false);
      setSubmissionNotice(null);
      activeTestRef.current = null;
      setActiveTest(null);
      setErrorMsg(outcome.message);
      loadStudentTests();
    } else if (outcome.kind === 'auth_error') {
      updateSubmissionPhase('idle');
      setSubmissionNotice(null);
      setErrorMsg(outcome.message);
    } else if (outcome.kind === 'active') {
      updateSubmissionPhase('idle');
    } else {
      updateSubmissionPhase('unconfirmed');
      setSubmissionNotice(outcome.message);
    }
    return outcome;
  };

  const handleRetrySubmissionStatus = async () => {
    const test = activeTestRef.current;
    if (!test || logoutInProgressRef.current || isSubmittingRef.current || submissionPhaseRef.current === 'checking') return;
    const testId = test.assignmentId || test._id || test.id;
    const outcome = await runSubmissionStatusCheck(testId, true);
    if (outcome?.kind === 'active' && activeTestRef.current === test && !unmountedRef.current && !logoutInProgressRef.current) {
      if (isAssessmentDeadlineReached()) {
        setSubmissionNotice(null);
        return;
      }
      setSubmissionNotice('Your assessment is still active and your previous submission could not be confirmed. Your answer and explanation are preserved. You may try submitting again.');
    }
  };

  useEffect(() => {
    if (!activeTest?.assessmentEndAtUtc || !activeTest.serverNow) return;
    const remaining = deadlineMonotonicAtRef.current != null
      ? deadlineMonotonicAtRef.current - performance.now()
      : Date.parse(activeTest.assessmentEndAtUtc) - Date.parse(activeTest.serverNow);
    if (!Number.isFinite(remaining)) return;
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let activeController: AbortController | null = null;
    const testId = activeTest.assignmentId || activeTest._id || activeTest.id;
    const checkFinalization = async () => {
      if (cancelled || activeTestRef.current !== activeTest || logoutInProgressRef.current) return;
      if (submissionPhaseRef.current === 'submitting' || submissionPhaseRef.current === 'checking') {
        pollTimer = setTimeout(checkFinalization, 3000);
        return;
      }
      const controller = new AbortController();
      activeController = controller;
      try {
        const outcome = await fetchBoundedStatus(testId, controller.signal);
        if (cancelled || activeTestRef.current !== activeTest || logoutInProgressRef.current) return;
        if (outcome.ok && !outcome.parseFailed && outcome.body && typeof outcome.body === 'object' && !Array.isArray(outcome.body)) {
          const body = outcome.body as Record<string, unknown>;
          if (body.status === 'COMPLETED') {
            applyCompletedSubmission(testId, body, false);
            return;
          }
          if (body.status === 'INCOMPLETE' || body.status === 'LOCKED_INCOMPLETE') {
            applyTerminalIncomplete(testId, formatIncompleteMessage(typeof body.exitType === 'string' ? body.exitType : null));
            return;
          }
        }
        if (!outcome.ok && (outcome.status === 401 || outcome.status === 403 || outcome.status === 404)) {
          setErrorMsg(
            outcome.status === 401
              ? 'Your session has expired. Please sign in again to check your assessment status.'
              : outcome.status === 403
              ? 'You are not authorized to check this assessment status.'
              : 'Assessment not found.',
          );
          return;
        }
      } catch { /* Recovery continues while the connection is unavailable. */ }
      finally {
        if (activeController === controller) activeController = null;
      }
      if (!cancelled) pollTimer = setTimeout(checkFinalization, 3000);
    };
    const deadlineTimer = setTimeout(() => {
      if (cancelled) return;
      deadlineReachedRef.current = true;
      setDeadlineReached(true);
      void checkFinalization();
    }, Math.max(0, remaining));
    return () => {
      cancelled = true;
      clearTimeout(deadlineTimer);
      if (pollTimer) clearTimeout(pollTimer);
      activeController?.abort();
    };
  }, [activeTest]);

  useEffect(() => {
    const refreshOnReturn = () => {
      if (document.visibilityState !== 'visible' || activeTestRef.current) return;
      const now = performance.now();
      if (now - lastReturnRefreshAt.current < 1000) return;
      lastReturnRefreshAt.current = now;
      loadStudentTests();
    };
    document.addEventListener('visibilitychange', refreshOnReturn);
    window.addEventListener('focus', refreshOnReturn);
    return () => {
      document.removeEventListener('visibilitychange', refreshOnReturn);
      window.removeEventListener('focus', refreshOnReturn);
    };
  }, []);

  useEffect(() => {
    if (user) {
      setStudentProfile((prev) => (user.studentProfile?.revision ?? -1) < (prev.studentProfile?.revision ?? -1)
        ? { ...prev, ...user, studentProfile: prev.studentProfile }
        : { ...prev, ...user });
    }
  }, [user]);

  // Display the server-authoritative deadline; the backend enforces expiry.
  useEffect(() => {
    if (!activeTest) return;

    const currentQ = activeTest.questions[0];
    if (!currentQ) return;

    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);

    if (currentQ.timeAllowedSeconds != null && currentQ.timeAllowedSeconds > 0) {
      const deadlineMs = activeTest.activeQuestionDeadlineAt
        ? new Date(activeTest.activeQuestionDeadlineAt).getTime()
        : NaN;
      const serverNowMs = activeTest.serverNow
        ? new Date(activeTest.serverNow).getTime()
        : NaN;
      const initialRemainingMs = Number.isFinite(deadlineMs) && Number.isFinite(serverNowMs)
        ? Math.max(0, deadlineMs - serverNowMs)
        : 0;
      const anchor = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const expiryKey = `${activeTest.activeQuestionId}:${activeTest.timerVersion}`;

      const updateCountdown = () => {
        const currentAnchor = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const elapsedMs = Math.max(0, currentAnchor - anchor);
        const remainingMs = Math.max(0, initialRemainingMs - elapsedMs);
        const nextRemaining = Math.ceil(remainingMs / 1000);
        setTimeRemaining(nextRemaining);
        if (remainingMs <= 0) {
          if (timerIntervalRef.current) {
            clearInterval(timerIntervalRef.current);
            timerIntervalRef.current = null;
          }
          if (timerExpiryTriggeredRef.current !== expiryKey) {
            timerExpiryTriggeredRef.current = expiryKey;
            setTimeout(() => {
              if (activeTestRef.current !== activeTest) return;
              // A manual submit may still be in flight when the deadline passes.
              if (isSubmittingRef.current) pendingExpiryRef.current = activeTest;
              else if (
                submissionPhaseRef.current === 'idle' &&
                !submissionNeedsCheckRef.current &&
                !logoutInProgressRef.current
              ) {
                handleAutoAdvanceOnTimerExpireRef.current();
              }
            }, 0);
          }
        }
      };

      updateCountdown();
      if (initialRemainingMs > 0) {
        timerIntervalRef.current = setInterval(updateCountdown, 200);
      }
    } else {
      setTimeRemaining(0);
    }

    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
  }, [activeTest, currentQuestionIndex]);

  const requestAttempt = async (assignmentId: string, action: 'start' | 'answer', pending?: PendingStudentAnswer) => {
    const controller = new AbortController();
    attemptAbortControllersRef.current.add(controller);
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await authenticatedFetch(`/api/student/tests/${assignmentId}/${action}`, {
        method: 'POST',
        headers: getClientHeaders(),
        body: pending ? JSON.stringify(pending) : undefined,
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to restore the assessment. Please try again.');
      return data;
    } finally {
      attemptAbortControllersRef.current.delete(controller);
      clearTimeout(timeout);
    }
  };

  const applyAttempt = (test: StudentAssignmentView, draft?: PendingStudentAnswer) => {
    if (unmountedRef.current) return;
    const assignmentKey = test.assignmentId || test.id;
    if (deadlineAssignmentRef.current !== assignmentKey) {
      deadlineAssignmentRef.current = assignmentKey;
      deadlineMonotonicAtRef.current = null;
      deadlineReachedRef.current = false;
      setDeadlineReached(false);
      cancelSubmissionRecovery(true);
      setSubmissionNeedsCheckState(false);
      setSubmissionNotice(null);
    }
    if (test.assessmentEndAtUtc && test.serverNow) {
      const remaining = Date.parse(test.assessmentEndAtUtc) - Date.parse(test.serverNow);
      if (Number.isFinite(remaining)) {
        const candidate = performance.now() + remaining;
        deadlineMonotonicAtRef.current = Math.min(deadlineMonotonicAtRef.current ?? candidate, candidate);
        const reached = deadlineReachedRef.current || remaining <= 0 || deadlineMonotonicAtRef.current! <= performance.now();
        deadlineReachedRef.current = reached;
        setDeadlineReached(reached);
      }
    }
    const { index, question } = getAttemptPosition(test);
    const savedAnswers: typeof answersMap = {};
    for (const q of test.questions) {
      if (q.studentAnswer != null || q.writtenExplanation || q.timeTakenSeconds > 0) {
        savedAnswers[q.questionId] = {
          answer: q.studentAnswer ?? null,
          writtenExplanation: q.writtenExplanation || '',
          timeTaken: q.timeTakenSeconds || 0,
        };
      }
    }
    const ranking = Boolean(question.isRanking || question.isRankingQuestion ||
      String(question.questionType || '').toLowerCase() === 'ranking');
    const answer = draft ? draft.answer : savedAnswers[question.questionId]?.answer ??
      (ranking ? (question.options || []).map((text, i) => ({ id: `stmt-${i}`, text, rank: i + 1 }))
        : question.answerType === 'multiple' ? [] : null);
    const explanation = draft?.writtenExplanation ?? question.writtenExplanation ?? '';

    activeTestRef.current = test;
    currentQuestionIndexRef.current = index;
    answersMapRef.current = savedAnswers;
    currentSelectedAnswerRef.current = answer;
    currentWrittenExplanationRef.current = explanation;
    setActiveTest(test);
    setCurrentQuestionIndex(index);
    setAnswersMap(savedAnswers);
    setCurrentSelectedAnswer(answer);
    setCurrentWrittenExplanation(explanation);
  };

  const handleStartTest = async (assignmentId: string) => {
    if (startRequestPendingRef.current || activeTestRef.current) return;
    startRequestPendingRef.current = true;
    setPendingStartAssignmentId(assignmentId);
    setErrorMsg(null);
    setDeadlineReached(false);
    try {
      const data = await requestAttempt(assignmentId, 'start');
      if (activeTestRef.current) return;
      timerExpiryTriggeredRef.current = null;
      applyAttempt({ ...data, assignmentId: data.assignmentId || data._id || data.id || assignmentId });
      setTestResult(null);
    } catch (err: unknown) {
      if (!activeTestRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to start test. Please try again.');
      }
    } finally {
      startRequestPendingRef.current = false;
      setPendingStartAssignmentId(null);
    }
  };

  const [showExitConfirmModal, setShowExitConfirmModal] = useState(false);
  const exitPendingRef = useRef(false);
  const [exitPending, setExitPending] = useState(false);
  const [exitError, setExitError] = useState<string | null>(null);
  const exitDialogRef = useRef<HTMLDivElement | null>(null);
  const exitCancelRef = useRef<HTMLButtonElement | null>(null);
  const exitTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!showExitConfirmModal) return;
    const dialog = exitDialogRef.current;
    if (!dialog) return;
    const restoreBackground = inertOutsideDialog(dialog);
    exitCancelRef.current?.focus();
    const handleDialogKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!exitPendingRef.current && !exitCancelRef.current?.disabled) setShowExitConfirmModal(false);
      } else {
        containDialogFocus(dialog, event);
      }
    };
    document.addEventListener('keydown', handleDialogKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleDialogKeyDown, true);
      restoreBackground();
      if (exitTriggerRef.current?.isConnected) exitTriggerRef.current.focus();
    };
  }, [showExitConfirmModal]);

  // Exit / Abandon Test -> Transitions to INCOMPLETE with Exit Type: EXIT
  const executeAbandonTest = async () => {
    const attempt = activeTestRef.current;
    if (!attempt || exitPendingRef.current || isSubmittingRef.current || submissionPhaseRef.current !== 'idle' || logoutInProgressRef.current) return;
    const testId = attempt.assignmentId || attempt.id;
    const url = `/api/student/tests/${testId}`;
    exitPendingRef.current = true;
    setExitPending(true);
    setExitError(null);
    try {
      await waitForPendingAnswerSaves();
      let confirmed = false;
      try {
        const response = await authenticatedFetch(`${url}/exit`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ exitType: 'EXIT', reason: 'Student explicitly exited assessment' }),
        });
        confirmed = response.ok;
      } catch {
        // The server may have saved the exit before the connection failed.
      }
      if (!confirmed) {
        const response = await authenticatedFetch(`${url}/status`, { headers: getClientHeaders(), cache: 'no-store' });
        if (response.ok) {
          const status = await response.json();
          confirmed = status?.status === 'INCOMPLETE' && status.exitType === 'EXIT';
        }
      }
      if (!confirmed) {
        setExitError('Unable to confirm that the test ended. Please try again.');
        return;
      }
      setShowExitConfirmModal(false);
      const current = activeTestRef.current;
      if (current && (current.assignmentId || current.id) === testId) {
        activeTestRef.current = null;
        setActiveTest(null);
        loadStudentTests();
      }
    } catch (e) {
      setExitError(e instanceof Error && e.message === answerSaveFailureMessage
        ? answerSaveFailureMessage
        : 'Unable to confirm that the test ended. Check your connection and try again.');
    } finally {
      exitPendingRef.current = false;
      setExitPending(false);
    }
  };

  const handleAbandonTest = (event: React.MouseEvent<HTMLButtonElement>) => {
    exitTriggerRef.current = event.currentTarget;
    setExitError(null);
    setShowExitConfirmModal(true);
  };

  const performLogout = async () => {
    if (logoutInProgressRef.current) return;
    if (showEdit && requestEditLeave(() => { void performLogout(); })) return;
    if (isSubmittingRef.current || submissionPhaseRef.current === 'submitting') {
      setErrorMsg('Your assessment is currently being submitted. Please wait for confirmation before logging out.');
      return;
    }
    if (submissionPhaseRef.current === 'checking') {
      setErrorMsg('Checking your submission status. Please wait a moment before logging out.');
      return;
    }
    logoutInProgressRef.current = true;
    try {
      try {
        await waitForPendingAnswerSaves();
      } catch (e) {
        console.error(e);
        setErrorMsg(answerSaveFailureMessage);
        return;
      }
      const phaseAfterWait = getSubmissionPhase();
      if (isSubmittingRef.current || phaseAfterWait === 'submitting' || phaseAfterWait === 'checking') {
        setErrorMsg('Your assessment submission is being checked. Please wait a moment before logging out.');
        return;
      }
      cancelSubmissionRecovery(false);
      stopAssessmentTimers();
      await onLogout();
    } finally {
      if (!unmountedRef.current) {
        logoutInProgressRef.current = false;
      }
    }
  };

  // Save current answer and advance
  const recordAndAdvance = async (answer?: StudentAnswerValue) => {
    const test = activeTestRef.current || activeTest;
    const qIndex = currentQuestionIndexRef.current ?? currentQuestionIndex;
    if (
      !test ||
      isSubmittingRef.current ||
      isSavingAnswerRef.current ||
      submissionPhaseRef.current !== 'idle' ||
      logoutInProgressRef.current
    ) return;
    if (isAssessmentDeadlineReached()) return;
    const currentQ = test.questions[0];
    if (!currentQ) return;

    const previousPending = pendingAnswerRef.current;
    const pending = previousPending ?? {
      questionId: currentQ.questionId,
      answer: answer !== undefined ? answer : currentSelectedAnswerRef.current,
      writtenExplanation: currentWrittenExplanationRef.current || '',
    };
    if (qIndex === (test.totalQuestions ?? 0) - 1 && !previousPending) {
      submitFullTest({
        ...answersMapRef.current,
        [pending.questionId]: { ...pending, timeTaken: Number(currentQ.timeTakenSeconds) || 0 },
      });
      return;
    }

    const testId = test.assignmentId || test._id || test.id;
    pendingAnswerRef.current = pending;
    isSavingAnswerRef.current = true;
    setIsSavingAnswer(true);
    setErrorMsg(null);
    const saveOperation = (async () => {
      const result = await saveStudentAnswer(test, pending, Boolean(previousPending),
        (action, draft) => requestAttempt(testId, action, draft));
      if (unmountedRef.current) return;
      applyAttempt(result.attempt, result.stillPending ? pending : undefined);
      if (result.stillPending) throw new Error(answerSaveFailureMessage);
      pendingAnswerRef.current = null;
      setAnswerSaveFailed(false);
    })();
    pendingAnswerSavesRef.current.add(saveOperation);
    try {
      await saveOperation;
    } catch {
      if (unmountedRef.current) return;
      setAnswerSaveFailed(true);
      setErrorMsg(answerSaveFailureMessage);
    } finally {
      pendingAnswerSavesRef.current.delete(saveOperation);
      isSavingAnswerRef.current = false;
      if (!unmountedRef.current) setIsSavingAnswer(false);
    }
  };

  const handleAutoAdvanceOnTimerExpire = () => {
    if (
      pendingAnswerRef.current ||
      submissionNeedsCheckRef.current ||
      submissionPhaseRef.current !== 'idle' ||
      logoutInProgressRef.current
    ) return;
    recordAndAdvance(currentSelectedAnswerRef.current);
  };
  const handleAutoAdvanceOnTimerExpireRef = useRef(handleAutoAdvanceOnTimerExpire);
  handleAutoAdvanceOnTimerExpireRef.current = handleAutoAdvanceOnTimerExpire;

  const submitFullTest = async (finalAnswers: Record<string, { answer: StudentAnswerValue; writtenExplanation?: string; timeTaken: number }>) => {
    const test = activeTestRef.current || activeTest;
    if (
      !test ||
      isSubmittingRef.current ||
      submissionPhaseRef.current !== 'idle' ||
      logoutInProgressRef.current ||
      unmountedRef.current ||
      isAssessmentDeadlineReached()
    ) return;

    const testId = test.assignmentId || test._id || test.id;

    // Check authoritative status before retrying an uncertain submission.
    if (submissionNeedsCheckRef.current) {
      const checkOutcome = await runSubmissionStatusCheck(testId, true);
      if (
        !checkOutcome ||
        checkOutcome.kind !== 'active' ||
        activeTestRef.current !== test ||
        unmountedRef.current ||
        logoutInProgressRef.current
      ) {
        return;
      }
      if (isAssessmentDeadlineReached()) {
        setSubmissionNotice(null);
        return;
      }
    }

    // Keep the original countdown running until the server confirms completion.
    const generation = ++submissionGenRef.current;
    const controller = new AbortController();
    submissionAbortRef.current = controller;
    updateSubmissionPhase('submitting');
    setSubmissionNotice(null);
    setErrorMsg(null);

    const answersPayload = (test.questions || []).map((q) => {
      const entry = finalAnswers[q.questionId];
      return {
        questionId: q.questionId,
        answer: entry?.answer !== undefined ? entry.answer : (q.studentAnswer ?? null),
        writtenExplanation: entry?.writtenExplanation !== undefined ? entry.writtenExplanation : (q.writtenExplanation || ''),
      };
    });

    const isStale = () =>
      unmountedRef.current ||
      logoutInProgressRef.current ||
      submissionGenRef.current !== generation ||
      activeTestRef.current !== test;

    let shouldReconcile = false;
    try {
      const response = await fetchJsonWithTimeout(
        authenticatedFetch,
        `/api/student/tests/${testId}/submit`,
        {
          method: 'POST',
          headers: getClientHeaders(),
          body: JSON.stringify({ answers: answersPayload }),
        },
        15000,
        controller.signal,
      );
      if (isStale()) return;

      const classification = classifySubmitResponse(response);
      if (classification.kind === 'completed') {
        applyCompletedSubmission(testId, classification.result, true);
        return;
      }
      if (classification.kind === 'definitive_error') {
        pendingExpiryRef.current = null;
        setErrorMsg(classification.message);
        return;
      }
      shouldReconcile = true;
    } catch (e: unknown) {
      if (isStale()) return;
      console.error(e);
      shouldReconcile = true;
    } finally {
      if (submissionAbortRef.current === controller) submissionAbortRef.current = null;
      if (submissionGenRef.current === generation) {
        if (!shouldReconcile) {
          if (getSubmissionPhase() === 'submitting') updateSubmissionPhase('idle');
          const expired = pendingExpiryRef.current;
          pendingExpiryRef.current = null;
          if (
            expired === test &&
            activeTestRef.current === test &&
            !unmountedRef.current &&
            !logoutInProgressRef.current &&
            !submissionNeedsCheckRef.current
          ) {
            handleAutoAdvanceOnTimerExpireRef.current();
          }
        }
      }
    }

    if (shouldReconcile && !isStale()) {
      pendingExpiryRef.current = null;
      setSubmissionNeedsCheckState(true);
      const outcome = await runSubmissionStatusCheck(testId, true);
      if (outcome?.kind === 'active' && !unmountedRef.current && !logoutInProgressRef.current && activeTestRef.current === test) {
        if (isAssessmentDeadlineReached()) {
          setSubmissionNotice(null);
          return;
        }
        setSubmissionNotice('Your assessment is still active, and we could not confirm your previous submission. Your answer and explanation are preserved. You may try submitting again.');
      }
    }
  };

  const currentQ = activeTest?.questions?.[0];
  const isDashboard = !activeTest && !testResult;
  const canonicalProfile = isStudentProfile(studentProfile.studentProfile) ? studentProfile.studentProfile : null;
  const showOnboarding = shouldShowStudentOnboarding({
    mustChangePassword: user.mustChangePassword,
    profile: canonicalProfile,
    assessmentStatus: assessmentList.status,
    hasInProgressAssessment: assessmentList.status === 'success' && assessmentList.tests.some((test) => test.status === 'IN_PROGRESS'),
    hasActiveTest: !!activeTest,
    hasTestResult: !!testResult,
  });
  useEffect(() => { if (showOnboarding) hasShownOnboarding.current = true; }, [showOnboarding]);
  const keepOnboardingDuringRefresh = hasShownOnboarding.current && assessmentList.status !== 'success' &&
    !!canonicalProfile && !canonicalProfile.completed && !user.mustChangePassword && !activeTest && !testResult;
  const isNormalDashboard = isDashboard && !profileRoute && !editRoute && !showOnboarding && !keepOnboardingDuringRefresh;
  const lastConfirmedAssessmentList = useRef<StudentAssignmentView[] | null>(null);
  if (assessmentList.status === 'success') lastConfirmedAssessmentList.current = assessmentList.tests;
  const confirmedTests = assessmentList.status === 'success' ? assessmentList.tests : lastConfirmedAssessmentList.current;
  const showProfile = profileRoute && isDashboard && !!canonicalProfile?.completed && !!confirmedTests &&
    !confirmedTests.some((test) => test.status === 'IN_PROGRESS');
  const showEdit = editRoute && isDashboard && !!canonicalProfile?.completed && !!confirmedTests &&
    !confirmedTests.some((test) => test.status === 'IN_PROGRESS');
  useEffect(() => {
    if (editRoute && (activeTest || testResult || (assessmentList.status === 'success' && assessmentList.tests.some((test) => test.status === 'IN_PROGRESS')))) onNavigateHome();
  }, [editRoute, assessmentList, activeTest, testResult, onNavigateHome]);
  const updateEditDirty = useCallback((dirty: boolean) => { editDirtyRef.current = dirty; setEditDirty(dirty); }, []);
  const editAllowExit = useRef(false);
  const requestEditLeave = useCallback((proceed: () => void): boolean => {
    if (editAllowExit.current) return false;
    if (editBusyRef.current) return true;
    if (!editDirtyRef.current && editOutcome?.kind !== 'uncertain' && editOutcome?.kind !== 'unchanged') return false;
    editLeaveAction.current = proceed;
    setShowEditLeave(true);
    return true;
  }, [editOutcome]);
  useLayoutEffect(() => {
    onRegisterEditGuard(showEdit ? requestEditLeave : null);
    return () => onRegisterEditGuard(null);
  }, [showEdit, requestEditLeave, onRegisterEditGuard]);
  useEffect(() => {
    if (!editRoute) {
      editAbort.current?.abort();
      ++editGeneration.current;
      editBusyRef.current = false;
      setEditBusy(false);
      setEditBaseProfile(null);
      setEditOutcome(null);
      setEditRateUntil(0);
      setEditRateRemaining(0);
      editPendingRequest.current = null;
      editPendingAccountId.current = null;
      editDirtyRef.current = false;
      setEditDirty(false);
      editAllowExit.current = false;
      setShowEditLeave(false);
      editLeaveAction.current = null;
    }
  }, [editRoute]);
  useEffect(() => {
    if (showEdit && canonicalProfile && !editBaseProfile) setEditBaseProfile(canonicalProfile);
  }, [showEdit, canonicalProfile, editBaseProfile]);
  useEffect(() => {
    if (!showEdit || (!editDirty && !editBusy && editOutcome?.kind !== 'uncertain' && editOutcome?.kind !== 'unchanged')) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [showEdit, editDirty, editBusy, editOutcome]);
  useEffect(() => {
    if (!showEditLeave || !editLeaveDialog.current) return;
    const dialog = editLeaveDialog.current;
    const restore = inertOutsideDialog(dialog);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.querySelector<HTMLButtonElement>('button')?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setShowEditLeave(false); editLeaveAction.current = null; previousFocus?.focus(); }
      else containDialogFocus(dialog, event);
    };
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('keydown', keydown); restore(); if (previousFocus?.isConnected) previousFocus.focus(); };
  }, [showEditLeave]);
  useEffect(() => {
    if (!editRateUntil || editOutcome?.kind !== 'rate') return;
    const update = () => {
      const remaining = remainingRetrySeconds(editRateUntil, Date.now());
      setEditRateRemaining(remaining);
      if (remaining === 0) {
        clearInterval(timer);
        setEditRateUntil(0);
        setEditOutcome((current) => current?.kind === 'rate' ? null : current);
      }
    };
    const timer = setInterval(update, 1000);
    update();
    return () => clearInterval(timer);
  }, [editRateUntil, editOutcome?.kind]);
  const saveCurrentEditScroll = () => {
    if (user.id) window.history.replaceState(saveStudentScroll(window.history.state, 'edit', user.id, window.scrollY, performance.timeOrigin), '');
  };
  const finishEditSave = (profile: StudentProfile) => {
    if (!user.id) return;
    editAllowExit.current = true;
    editDirtyRef.current = false;
    editPendingRequest.current = null;
    editPendingAccountId.current = null;
    onRegisterEditGuard(null);
    setStudentProfile((previous) => ({ ...previous, studentProfile: profile }));
    onProfileSaved(user.id, profile);
    saveCurrentEditScroll();
    onBackFromEditProfile();
  };
  useEffect(() => {
    if (!showEdit || !canonicalProfile || !editBaseProfile || editAllowExit.current || editBusyRef.current ||
        canonicalProfile.revision <= editBaseProfile.revision) return;
    if (editOutcome?.kind === 'conflict' && editOutcome.profile.revision >= canonicalProfile.revision) return;
    if ((editOutcome?.kind === 'uncertain' || editOutcome?.kind === 'unchanged') && editPendingRequest.current && editPendingAccountId.current === user.id && user.id) {
      const outcome = classifyStudentEditSnapshot(editPendingRequest.current, user.id, { id: user.id, role: user.role, mustChangePassword: user.mustChangePassword, studentProfile: canonicalProfile });
      if (outcome.kind === 'saved') { finishEditSave(outcome.profile); return; }
      if (outcome.kind === 'uncertain') return;
      if (outcome.kind === 'conflict') { setEditOutcome(outcome); return; }
      if (outcome.kind === 'auth' || outcome.kind === 'ineligible') { setEditOutcome(outcome); return; }
    }
    if (editDirtyRef.current || editOutcome?.kind === 'uncertain' || editOutcome?.kind === 'unchanged') setEditOutcome({ kind: 'conflict', profile: canonicalProfile });
    else { setEditBaseProfile(canonicalProfile); setEditFormVersion((version) => version + 1); }
  }, [showEdit, canonicalProfile, editBaseProfile, editDirty, editBusy, editOutcome, user.id, user.role, user.mustChangePassword]);
  const applyEditOutcome = (outcome: EditSaveOutcome) => {
    if (outcome.kind === 'saved') { finishEditSave(outcome.profile); return; }
    if (outcome.kind === 'conflict') {
      editPendingRequest.current = null;
      setStudentProfile((previous) => (previous.studentProfile?.revision ?? -1) < outcome.profile.revision ? { ...previous, studentProfile: outcome.profile } : previous);
    }
    if (outcome.kind === 'rate') {
      const deadline = retryAfterDeadline(outcome.retryAfter, Date.now());
      setEditRateUntil(deadline ?? 0);
      setEditRateRemaining(deadline === null ? 0 : remainingRetrySeconds(deadline, Date.now()));
      editPendingRequest.current = null;
    }
    if (outcome.kind !== 'uncertain' && outcome.kind !== 'unchanged') { editPendingRequest.current = null; editPendingAccountId.current = null; }
    setEditOutcome(outcome);
  };
  const saveEditProfile = async (payload: StudentEditProfilePayload) => {
    if (!showEdit || !user.id || editBusyRef.current || editOutcome?.kind === 'uncertain' || editOutcome?.kind === 'unchanged' || editOutcome?.kind === 'conflict' || Date.now() < editRateUntil) return;
    editBusyRef.current = true;
    setEditBusy(true);
    setEditOutcome(null);
    editPendingRequest.current = Object.freeze({ ...payload, selectedTalents: Object.freeze([...payload.selectedTalents]), customTalents: Object.freeze([...payload.customTalents]) }) as StudentEditProfilePayload;
    editPendingAccountId.current = user.id;
    const generation = ++editGeneration.current;
    const controller = new AbortController();
    editAbort.current = controller;
    const outcome = await saveStudentEditProfile(editPendingRequest.current, user.id, authenticatedFetch, getAuthHeaders(token, { 'Content-Type': 'application/json' }), controller.signal);
    if (unmountedRef.current || generation !== editGeneration.current || controller.signal.aborted) return;
    editBusyRef.current = false;
    setEditBusy(false);
    editAbort.current = null;
    applyEditOutcome(outcome);
  };
  const retryEditStatus = async () => {
    const payload = editPendingRequest.current;
    if (!payload || !user.id || editPendingAccountId.current !== user.id || editBusyRef.current) return;
    editBusyRef.current = true;
    setEditBusy(true);
    const generation = ++editGeneration.current;
    const controller = new AbortController();
    editAbort.current = controller;
    const outcome = await checkStudentEditStatus(payload, user.id, authenticatedFetch, getAuthHeaders(token), controller.signal);
    if (unmountedRef.current || generation !== editGeneration.current || controller.signal.aborted) return;
    editBusyRef.current = false;
    setEditBusy(false);
    editAbort.current = null;
    applyEditOutcome(outcome);
  };
  const retryEditSave = async () => {
    const payload = editPendingRequest.current;
    if (!showEdit || editOutcome?.kind !== 'unchanged' || !payload || !user.id || editPendingAccountId.current !== user.id || editBusyRef.current || Date.now() < editRateUntil) return;
    editBusyRef.current = true;
    setEditBusy(true);
    const generation = ++editGeneration.current;
    const controller = new AbortController();
    editAbort.current = controller;
    const outcome = await saveStudentEditProfile(payload, user.id, authenticatedFetch, getAuthHeaders(token, { 'Content-Type': 'application/json' }), controller.signal);
    if (unmountedRef.current || generation !== editGeneration.current || controller.signal.aborted) return;
    editBusyRef.current = false;
    setEditBusy(false);
    editAbort.current = null;
    applyEditOutcome(outcome);
  };
  const returnFromEdit = () => {
    const leave = () => { saveCurrentEditScroll(); onBackFromEditProfile(); };
    if (!requestEditLeave(leave)) leave();
  };
  const openEdit = () => {
    profileReturnScroll.current = window.scrollY;
    if (user.id) window.history.replaceState(saveStudentScroll(window.history.state, 'profile', user.id, window.scrollY, performance.timeOrigin), '');
    onNavigateEditProfile();
    window.scrollTo(0, 0);
  };
  const dashboardReturnScroll = useRef<number | null>(null);
  const profileReturnScroll = useRef<number | null>(null);
  const wasProfileRoute = useRef(false);
  const wasEditRoute = useRef(false);
  const returnRestorePending = useRef(false);
  const pendingScrollRestore = useRef<{ view: StudentScrollView; y: number } | null>(null);
  const checkedScrollHistory = useRef(false);
  const [showScrollRestoreCover, setShowScrollRestoreCover] = useState(false);
  useLayoutEffect(() => {
    if (editRoute && !wasEditRoute.current && checkedScrollHistory.current) {
      const y = user.id ? readStudentRouteScroll(window.history.state, 'edit', user.id) : null;
      pendingScrollRestore.current = y === null ? null : { view: 'edit', y };
      setShowScrollRestoreCover(y !== null && y > 0);
      if (y === null) window.scrollTo(0, 0);
    }
    wasEditRoute.current = editRoute;
    if (profileRoute && !wasProfileRoute.current && checkedScrollHistory.current) {
      const y = profileReturnScroll.current ?? (user.id ? readStudentRouteScroll(window.history.state, 'profile', user.id) : null);
      pendingScrollRestore.current = y === null ? null : { view: 'profile', y };
      setShowScrollRestoreCover(y !== null && y > 0);
    }
    if (!profileRoute && wasProfileRoute.current) returnRestorePending.current = true;
    wasProfileRoute.current = profileRoute;
    if (!profileRoute && isNormalDashboard && assessmentList.status === 'success' && returnRestorePending.current) {
      returnRestorePending.current = false;
      const saved = dashboardReturnScroll.current ?? (user.id ? readStudentRouteScroll(window.history.state, 'dashboard', user.id) : null);
      const target = clampStudentScroll(saved ?? 0, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight), window.innerHeight);
      window.scrollTo(0, target);
    }
  }, [profileRoute, editRoute, isNormalDashboard, assessmentList.status, user.id]);
  const openProfile = () => {
    dashboardReturnScroll.current = window.scrollY;
    profileReturnScroll.current = 0;
    if (user.id) window.history.replaceState(saveStudentScroll(window.history.state, 'dashboard', user.id, window.scrollY, performance.timeOrigin), '');
    onNavigateProfile();
    window.scrollTo(0, 0);
  };
  const backFromProfile = () => {
    profileReturnScroll.current = window.scrollY;
    if (user.id) window.history.replaceState(saveStudentScroll(window.history.state, 'profile', user.id, window.scrollY, performance.timeOrigin), '');
    onBackFromProfile();
  };
  useLayoutEffect(() => {
    if (checkedScrollHistory.current) return;
    checkedScrollHistory.current = true;
    const navigation = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
    const view = editRoute ? 'edit' : profileRoute ? 'profile' : 'dashboard';
    const y = user.id ? takeStudentScroll(window.history.state, view, user.id, performance.timeOrigin, navigation?.type === 'reload') : null;
    pendingScrollRestore.current = y === null ? null : { view, y };
    setShowScrollRestoreCover(y !== null && y > 0);
    if (y === null) discardStudentScrollSnapshot(view);
  }, [user.id]);
  useLayoutEffect(() => {
    const pending = pendingScrollRestore.current;
    if (!pending || (pending.view === 'dashboard' && isNormalDashboard) ||
      (pending.view === 'profile' && profileRoute && isDashboard &&
        !(assessmentList.status === 'success' && (!canonicalProfile?.completed || assessmentList.tests.some((test) => test.status === 'IN_PROGRESS')))) ||
      (pending.view === 'edit' && editRoute && isDashboard &&
        !(assessmentList.status === 'success' && (!canonicalProfile?.completed || assessmentList.tests.some((test) => test.status === 'IN_PROGRESS'))))) return;
    pendingScrollRestore.current = null;
    setShowScrollRestoreCover(false);
    discardStudentScrollSnapshot(pending.view);
  }, [isNormalDashboard, profileRoute, editRoute, isDashboard, assessmentList, canonicalProfile]);
  useEffect(() => {
    const cancel = () => {
      const pending = pendingScrollRestore.current;
      if (!pending) return;
      pendingScrollRestore.current = null;
      setShowScrollRestoreCover(false);
      discardStudentScrollSnapshot(pending.view);
    };
    window.addEventListener('wheel', cancel, { passive: true });
    window.addEventListener('touchstart', cancel, { passive: true });
    return () => {
      window.removeEventListener('wheel', cancel);
      window.removeEventListener('touchstart', cancel);
    };
  }, []);
  useLayoutEffect(() => {
    const pending = pendingScrollRestore.current;
    if (!pending || (pending.view === 'dashboard' ? !isNormalDashboard || assessmentList.status !== 'success' : pending.view === 'profile' ? !showProfile : !showEdit)) return;
    const target = clampStudentScroll(pending.y, Math.max(document.documentElement.scrollHeight, document.body.scrollHeight), window.innerHeight);
    pendingScrollRestore.current = null;
    if (pending.view === 'profile') profileReturnScroll.current = target;
    if (Math.abs(window.scrollY - target) > 1) window.scrollTo(0, target);
    if (user.id) window.history.replaceState(saveStudentScroll(window.history.state, pending.view, user.id, target, performance.timeOrigin), '');
    setShowScrollRestoreCover(false);
  }, [isNormalDashboard, showProfile, showEdit, assessmentList, user.id]);
  useEffect(() => {
    const view = showEdit ? 'edit' : showProfile ? 'profile' : isNormalDashboard && assessmentList.status === 'success' ? 'dashboard' : null;
    if (!view || !user.id) return;
    return captureStudentScroll(window, view, user.id, () => pendingScrollRestore.current === null,
      view === 'profile' ? (y) => { profileReturnScroll.current = y; } : undefined);
  }, [isNormalDashboard, showProfile, showEdit, assessmentList.status, user.id]);
  useEffect(() => {
    const view = showEdit ? 'edit' : showProfile ? 'profile' : isNormalDashboard ? 'dashboard' : null;
    if (!view || !user.id) return;
    const studentId = user.id;
    const save = () => window.history.replaceState(
      saveStudentScroll(window.history.state, view, studentId, pendingScrollRestore.current?.view === view ? pendingScrollRestore.current.y : window.scrollY, performance.timeOrigin),
      '',
    );
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [isNormalDashboard, showProfile, showEdit, user.id]);
  const displayStudentName = studentProfile?.studentName || user?.studentName || studentProfile?.username || user?.username;
  const assessmentGroups = useMemo(
    () => assessmentList.status === 'success' ? groupStudentAssessments(assessmentList.tests) : null,
    [assessmentList],
  );
  const animateAssessmentCards = assessmentList.status === 'success' && !hasPresentedAssessmentList.current;
  useEffect(() => {
    if (assessmentList.status === 'success') hasPresentedAssessmentList.current = true;
  }, [assessmentList]);

  if ((showOnboarding || keepOnboardingDuringRefresh) && canonicalProfile) {
    return <StudentOnboarding key={user.id} name={displayStudentName} token={token} profile={canonicalProfile} assessmentCheckFailed={assessmentList.status === 'error'} assessmentReady={assessmentList.status === 'success'} onRetryAssessments={loadStudentTests} onSaved={(profile) => setStudentProfile((prev) => ({ ...prev, studentProfile: profile }))} />;
  }

  return (
    <div className={`min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col student-portal ${isDashboard ? 'student-dashboard' : 'student-assessment'}`}>
      {(isNormalDashboard || profileRoute || editRoute) && showScrollRestoreCover && <div className="sd-scroll-restore-cover" role={assessmentList.status === 'error' ? 'alert' : 'status'}>
        {assessmentList.status === 'error' ? <><span>Unable to load assessments.</span><button type="button" className="student-dashboard-button student-dashboard-button-primary" onClick={loadStudentTests}>Retry</button></> : <span>Loading dashboard…</span>}
      </div>}
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 flex items-center justify-between shrink-0 student-portal-header">
        <div className="flex items-center gap-2.5">
          {isDashboard ? <div className="student-dashboard-brand"><span className="student-dashboard-mark"><PuzzleMark /></span><span>Puzzles<small>Assessment App</small></span></div> : <><div className="student-assessment-brand"><span className="student-assessment-mark"><PuzzleMark /></span><span>Puzzles</span></div><div className="min-w-0"><h1 className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white truncate max-w-[140px] sm:max-w-xs">{displayStudentName}</h1><p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate max-w-[140px] sm:max-w-xs">{formatClassLabel(studentProfile?.className || user?.className, studentProfile?.section || user?.section)} &bull; {studentProfile?.schoolName || user?.schoolName}</p></div></>}
        </div>

        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          {!isDashboard && <div className="hidden sm:block text-right text-[11px] font-mono tabular-nums">
            <span className="text-slate-500 dark:text-slate-400 block">ID: {studentProfile?.uniqueStudentId || user?.uniqueStudentId}</span>
            {(studentProfile?.schoolAdmissionNumber || user?.schoolAdmissionNumber) && (
              <span className="text-slate-400 dark:text-slate-500 block">Adm: {studentProfile?.schoolAdmissionNumber || user?.schoolAdmissionNumber}</span>
            )}
          </div>}
          <ProfileMenu 
            user={studentProfile || user} 
            onLogout={performLogout} 
            isAssessmentActive={!!activeTest}
            confirmMessage={
              submissionPhase === 'unconfirmed'
                ? "We couldn't confirm whether your final submission finished. If you log out now, any active attempt that has not been completed will end immediately."
                : undefined
            }
            studentDashboard
            dashboardHeader={isDashboard}
            onNavigateProfile={showEdit ? returnFromEdit : isNormalDashboard && assessmentList.status === 'success' && !!canonicalProfile?.completed ? openProfile : undefined}
            profilePage={showProfile || showEdit}
          />
        </div>
      </header>

      {/* Main Body */}
      <main className={`flex-1 p-4 sm:p-6 md:p-8 mx-auto w-full student-portal-main ${isDashboard ? '' : 'max-w-5xl'}`}>
        {errorMsg && (
          <div
            role="alert"
            aria-live="assertive"
            className="mb-6 p-4 rounded-xl bg-rose-50 dark:bg-rose-950/80 border border-rose-200 dark:border-rose-500/50 text-rose-700 dark:text-rose-300 text-sm flex items-center justify-between gap-2 student-assessment-notice student-assessment-error"
          >
            <div className="flex items-center gap-2">
              <AlertOctagon className="w-5 h-5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-xs px-2.5 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 dark:bg-rose-900/60 dark:hover:bg-rose-800 text-rose-800 dark:text-rose-200 font-semibold cursor-pointer transition-colors"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* 1. TEST RESULT SUMMARY BANNER */}
        {testResult && (
          <div
            role="status"
            aria-live="polite"
            className="mb-8 p-6 sm:p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center shadow-xs space-y-4 student-assessment-result"
          >
            <div className="w-12 h-12 mx-auto rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center shadow-xs">
              <Trophy className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Assessment Completed
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                 {testResult.autoSubmittedAt
                   ? 'The deadline was reached. Saved responses were automatically submitted and scored.'
                   : 'Your responses have been successfully recorded and submitted to your institution.'}
              </p>
            </div>

            <div className="max-w-xs mx-auto pt-1">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                <span className="text-[11px] text-slate-600 dark:text-slate-400 block font-semibold mb-0.5">Submission Status</span>
                <span className="text-base font-bold text-emerald-700 dark:text-emerald-400 font-mono">
                  Submitted & Scored
                </span>
              </div>
            </div>

            <button
              onClick={() => setTestResult(null)}
              className="mt-4 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 font-semibold text-xs text-white shadow-xs transition-all cursor-pointer student-assessment-primary"
            >
              Back to Assessments
            </button>
          </div>
        )}

        {/* 2. ACTIVE TEST ENGINE (FLAME CANVAS + TIMER) */}
        {activeTest && currentQ && (
          <div className="space-y-6 student-assessment-flow">
            {deadlineReached && <p role="status" className="text-sm font-semibold text-amber-700 student-assessment-notice student-assessment-warning">Assessment ended. Waiting for automatic submission confirmation…</p>}
            {submissionPhase === 'checking' && (
              <div
                role="status"
                aria-live="polite"
                className="p-4 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800/60 text-indigo-800 dark:text-indigo-200 text-sm font-medium flex items-center gap-2.5 student-assessment-notice student-assessment-info"
              >
                <Clock className="w-4 h-4 shrink-0 animate-spin" />
                <span>{submissionNotice || 'Checking your submission status...'}</span>
              </div>
            )}
            {submissionPhase === 'unconfirmed' && (
              <div
                role="alert"
                aria-live="assertive"
                className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 student-assessment-notice student-assessment-warning"
              >
                <span>{submissionNotice}</span>
                <button
                  type="button"
                  onClick={() => void handleRetrySubmissionStatus()}
                  className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shrink-0 cursor-pointer transition-colors student-assessment-secondary"
                >
                  Check Submission Status
                </button>
              </div>
            )}
            {submissionPhase === 'idle' && submissionNotice && (
              <div
                role="status"
                aria-live="polite"
                className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-sm student-assessment-notice student-assessment-warning"
              >
                {submissionNotice}
              </div>
            )}
            {/* Top Game Bar */}
            <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 rounded-xl student-assessment-toolbar">
              <div className="min-w-0 flex-1">
                <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 font-medium block truncate">
                  {activeTest.publishName}
                </span>
                <h2 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white student-assessment-position">
                  Question {currentQuestionIndex + 1} of {activeTest.totalQuestions}
                </h2>
              </div>

              {/* Per-Question Countdown Timer - Only shown when configured */}
              <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto shrink-0">
                {currentQ.timeAllowedSeconds != null && currentQ.timeAllowedSeconds > 0 && (
                  <div
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-mono text-xs sm:text-sm font-semibold tabular-nums transition-colors student-assessment-timer ${
                      timeRemaining <= 5
                        ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-800'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
                    }`}
                    data-urgent={timeRemaining <= 5 || undefined}
                  >
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>{timeRemaining}s</span>
                  </div>
                )}

                {/* Exit / Abandon Button */}
                <button
                  type="button"
                  onClick={handleAbandonTest}
                  disabled={isSubmitting || submissionPhase !== 'idle' || exitPending}
                  className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 dark:hover:bg-rose-900/80 disabled:opacity-50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-semibold transition-colors cursor-pointer shrink-0 student-assessment-exit"
                  title="Abandon attempt"
                >
                  Exit Test
                </button>
              </div>
            </div>

            <div
              role="progressbar"
              aria-label="Current question position"
              aria-valuemin={0}
              aria-valuemax={activeTest.totalQuestions}
              aria-valuenow={currentQuestionIndex + 1}
              aria-valuetext={`Question ${currentQuestionIndex + 1} of ${activeTest.totalQuestions}`}
              className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden student-assessment-progress"
            >
              <div
                className="h-full bg-indigo-600 dark:bg-indigo-400 transition-[width] duration-200"
                style={{ width: `${((currentQuestionIndex + 1) / (activeTest.totalQuestions || 1)) * 100}%` }}
              />
            </div>

            {/* Flame Puzzle Canvas Mini-Game */}
            <FlameMiniGameCanvas
              content={currentQ.content}
              points={currentQ.points}
              timeRemaining={timeRemaining}
              options={currentQ.options}
              answerType={currentQ.answerType || 'single'}
              isRanking={Boolean(currentQ.isRanking || currentQ.isRankingQuestion || String(currentQ.questionType || '').toLowerCase() === 'ranking')}
              isRankingQuestion={Boolean(currentQ.isRanking || currentQ.isRankingQuestion || String(currentQ.questionType || '').toLowerCase() === 'ranking')}
              questionType={currentQ.questionType}
              defaultInput={currentQ.defaultInput !== undefined ? Boolean(currentQ.defaultInput) : true}
              images={currentQ.images || []}
              imageLayout={currentQ.imageLayout || 'auto'}
              onAnswerSubmit={(ans) => {
                currentSelectedAnswerRef.current = ans;
                setCurrentSelectedAnswer(ans);
              }}
              selectedAnswer={currentSelectedAnswer}
              disabled={deadlineReached || isSavingAnswer || answerSaveFailed || isSubmitting || submissionPhase !== 'idle'}
            />

            {/* Written Explanation (Optional) - Shown only when enabled */}
            {Boolean(currentQ.enableWrittenExplanation) && (
              <div className="space-y-1.5 pt-2 student-assessment-written-explanation">
                <label htmlFor="student-explanation" className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
                  Your Explanation (Optional)
                </label>
                <textarea
                  id="student-explanation"
                  rows={3}
                  value={currentWrittenExplanation}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCurrentWrittenExplanation(val);
                    currentWrittenExplanationRef.current = val;
                  }}
                  disabled={deadlineReached || isSavingAnswer || answerSaveFailed || isSubmitting || submissionPhase !== 'idle'}
                  placeholder="Write your reason here..."
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all resize-y min-h-[80px] shadow-xs student-assessment-textarea"
                />
              </div>
            )}

            {/* Next / Submit Question Button */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-4 student-assessment-actions">
              <span className="text-xs text-slate-600 dark:text-slate-400">
                * Your answer will be saved when you move forward.
              </span>

              <button
                type="button"
                onClick={() => recordAndAdvance(currentSelectedAnswerRef.current)}
                disabled={deadlineReached || isSubmitting || isSavingAnswer || submissionPhase === 'checking' || submissionPhase === 'unconfirmed'}
                className="w-full sm:w-auto px-5 py-2.5 rounded-lg font-semibold bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50 text-white shadow-xs flex items-center justify-center gap-2 text-xs sm:text-sm transition-all cursor-pointer next-question-btn shrink-0 student-assessment-primary"
              >
                <span className="next-question-btn-text text-white">
                  {isSubmitting
                    ? 'Submitting Test...'
                    : submissionPhase === 'checking'
                    ? 'Checking Status...'
                    : submissionPhase === 'unconfirmed'
                    ? 'Submission Status Unconfirmed'
                    : isSavingAnswer
                    ? 'Saving Answer...'
                    : answerSaveFailed
                    ? 'Retry Save & Continue'
                    : submissionNeedsCheck && currentQuestionIndex >= (activeTest.totalQuestions ?? 0) - 1
                    ? 'Retry Submission'
                    : currentQuestionIndex < (activeTest.totalQuestions ?? 0) - 1
                    ? 'Next Question'
                    : 'Submit Test'}
                </span>
                <ArrowRight className="w-4 h-4 text-white" />
              </button>
            </div>
          </div>
        )}

        {/* Assessment list dashboard */}
        {showProfile && assessmentList.status === 'error' && <div className="sd-refresh-error sd-assessment-error" role="alert"><div className="sd-assessment-error-copy"><AlertOctagon aria-hidden="true" /><div><h3>Unable to refresh assessments</h3><p>We're showing your profile, but couldn't refresh assessments. Check your connection and try again.</p></div></div><button type="button" className="sd-assessment-error-retry" onClick={loadStudentTests}><RefreshCw aria-hidden="true" />Retry</button></div>}
        {showProfile && <StudentMyProfile user={studentProfile} onBack={backFromProfile} onEdit={openEdit} />}
        {editRoute && isDashboard && !showEdit && assessmentList.status === 'error' && <div className="sd-refresh-error sd-assessment-error" role="alert"><div className="sd-assessment-error-copy"><AlertOctagon aria-hidden="true" /><div><h3>Unable to load your profile</h3><p>We need to confirm your assessment status before editing. Check your connection and try again.</p></div></div><button type="button" className="sd-assessment-error-retry" onClick={loadStudentTests}><RefreshCw aria-hidden="true" />Retry</button></div>}
        {editRoute && isDashboard && !showEdit && assessmentList.status === 'loading' && <div className="student-edit-profile-loading" role="status">Checking your profile and assessments…</div>}
        {editRoute && isDashboard && !showEdit && assessmentList.status === 'success' && !showOnboarding && !assessmentList.tests.some((test) => test.status === 'IN_PROGRESS') && <div className="sd-refresh-error sd-assessment-error" role="alert"><div className="sd-assessment-error-copy"><AlertOctagon aria-hidden="true" /><div><h3>Editing is unavailable</h3><p>Your profile or assessment status does not currently allow editing.</p></div></div><button type="button" className="sd-assessment-error-retry" onClick={() => { void refreshProfile(); void loadStudentTests(); }}><RefreshCw aria-hidden="true" />Retry</button></div>}
        {showEdit && editOutcome && <div className={`student-edit-profile-recovery ${editOutcome.kind === 'conflict' ? 'student-edit-profile-conflict' : editOutcome.kind === 'rate' ? 'student-edit-profile-rate' : ''}`} role="alert">
          <div className="student-edit-profile-recovery-copy"><AlertOctagon aria-hidden="true" /><div><h2>{editOutcome.kind === 'conflict' ? 'Profile changed in another tab' : editOutcome.kind === 'uncertain' || editOutcome.kind === 'unchanged' ? 'Save status unconfirmed' : editOutcome.kind === 'rate' ? 'Please wait before saving' : editOutcome.kind === 'review' ? 'Profile needs review' : editOutcome.kind === 'auth' ? 'Session expired' : editOutcome.kind === 'ineligible' ? 'Editing is unavailable' : 'Unable to save changes'}</h2><p>{editOutcome.kind === 'conflict' ? 'Your profile changed elsewhere. Choose the saved version or keep your choices.' : editOutcome.kind === 'uncertain' ? 'We could not confirm whether your changes saved. Reconnect, then check the status. This will not send another save.' : editOutcome.kind === 'unchanged' ? 'Your changes are not confirmed yet. The saved profile still has its previous version. You can retry the same save; if the earlier request finishes first, we will check its result.' : editOutcome.kind === 'rate' ? <><span aria-hidden="true">{editRateRemaining > 0 ? `Too many changes in a short time. Please wait ${editRateRemaining} ${editRateRemaining === 1 ? 'second' : 'seconds'} before saving again.` : 'Too many changes in a short time. Please wait before saving again.'}</span><span className="student-dashboard-sr-only">Too many changes in a short time. Saving is temporarily paused. Your choices remain here.</span></> : editOutcome.kind === 'review' ? 'Your saved profile needs assistance before it can be edited. Please contact your school.' : editOutcome.kind === 'auth' ? 'Please sign in again before editing your profile.' : editOutcome.kind === 'ineligible' ? 'Complete the required account steps before editing your profile.' : editOutcome.kind === 'unavailable' ? 'The profile service is unavailable. Your choices remain here; try Save Changes again later.' : 'Check your birthday and talents, then try Save Changes again.'}</p></div></div>
          {editOutcome.kind === 'uncertain' && <button type="button" onClick={() => void retryEditStatus()} disabled={editBusy}><RefreshCw aria-hidden="true" />{editBusy ? 'Checking…' : 'Retry Status Check'}</button>}
          {editOutcome.kind === 'unchanged' && <button type="button" onClick={() => void retryEditSave()} disabled={editBusy}><RefreshCw aria-hidden="true" />{editBusy ? 'Saving…' : 'Retry Save'}</button>}
          {editOutcome.kind === 'conflict' && <div className="student-edit-profile-conflict-actions"><button type="button" onClick={() => { setEditBaseProfile(editOutcome.profile); setEditFormVersion((version) => version + 1); setEditOutcome(null); editDirtyRef.current = false; }}><RefreshCw aria-hidden="true" />Use Saved Profile</button><button type="button" onClick={() => { setEditBaseProfile(editOutcome.profile); setEditOutcome(null); }}><Check aria-hidden="true" />Keep My Choices</button></div>}
        </div>}
        {showEdit && !editOutcome && assessmentList.status === 'error' && <div className="sd-refresh-error sd-assessment-error" role="alert"><div className="sd-assessment-error-copy"><AlertOctagon aria-hidden="true" /><div><h3>Unable to refresh assessments</h3><p>Your choices are preserved. Check your connection and try again.</p></div></div><button type="button" className="sd-assessment-error-retry" onClick={loadStudentTests}><RefreshCw aria-hidden="true" />Retry</button></div>}
        {showEdit && canonicalProfile && <StudentEditProfile key={`${user.id}-${editFormVersion}`} profile={editBaseProfile ?? canonicalProfile} onBack={returnFromEdit} onCancel={returnFromEdit} onSubmit={(payload) => void saveEditProfile(payload)} onDirtyChange={updateEditDirty} busy={editBusy} locked={editOutcome?.kind === 'uncertain' || editOutcome?.kind === 'unchanged' || editOutcome?.kind === 'conflict' || editOutcome?.kind === 'review' || editOutcome?.kind === 'auth' || editOutcome?.kind === 'ineligible'} saveBlocked={Date.now() < editRateUntil} />}
        {isDashboard && !showProfile && !editRoute && (
          <StudentDashboardHome key={user.id || token} name={displayStudentName} list={assessmentList} groups={assessmentGroups} pendingStartAssignmentId={pendingStartAssignmentId} onStart={handleStartTest} onRetry={loadStudentTests} animateCards={animateAssessmentCards} />
        )}

        {showEditLeave && showEdit && <div className="student-edit-profile-leave-overlay"><div ref={editLeaveDialog} role="dialog" aria-modal="true" aria-labelledby="student-edit-leave-title" aria-describedby="student-edit-leave-description" tabIndex={-1} className="student-edit-profile-leave-dialog"><h2 id="student-edit-leave-title">Unsaved changes</h2><p id="student-edit-leave-description">{editOutcome?.kind === 'uncertain' || editOutcome?.kind === 'unchanged' ? 'Your last save may still complete. Leaving discards your local choices but cannot cancel or undo a server change.' : 'Your profile choices have not been saved. Do you want to keep editing or leave without saving?'}</p><div><button type="button" onClick={() => { setShowEditLeave(false); editLeaveAction.current = null; }}>Keep Editing</button><button type="button" onClick={() => { const action = editLeaveAction.current; editLeaveAction.current = null; editAllowExit.current = true; setShowEditLeave(false); action?.(); }}>Discard Changes</button></div></div></div>}

        {/* In-app Exit / Abandon Confirmation Modal */}
        {showExitConfirmModal && activeTest && (
          <div ref={exitDialogRef} role="dialog" aria-modal="true" aria-labelledby="exit-test-title" aria-describedby="exit-test-description" tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 dark:bg-black/80 backdrop-blur-xs p-4 student-assessment-exit-dialog">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-xl space-y-4">
              <div className="w-11 h-11 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto border border-rose-200 dark:border-rose-800/60 shadow-2xs">
                <AlertOctagon className="w-5 h-5" />
              </div>
              <div className="text-center space-y-1.5">
                <h3 id="exit-test-title" className="text-base font-bold text-slate-900 dark:text-white">Exit Test?</h3>
                <p id="exit-test-description" className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  You can only take this test once. If you exit now, your test will end immediately and be marked as <strong className="text-rose-600 dark:text-rose-400">Incomplete</strong>. You will not be able to restart it.
                </p>
              </div>
              {exitError && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{exitError}</p>}
              <div className="flex items-center gap-2.5 pt-2 student-assessment-exit-actions">
                <button
                  ref={exitCancelRef}
                  type="button"
                  onClick={() => setShowExitConfirmModal(false)}
                  disabled={exitPending}
                  className="flex-1 min-h-11 py-2 px-3 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-xs focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer shadow-xs student-assessment-exit-cancel"
                >
                  Continue Test
                </button>
                <button
                  type="button"
                  onClick={executeAbandonTest}
                  disabled={exitPending}
                  className="flex-1 min-h-11 py-2 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs focus-visible:ring-2 focus-visible:ring-rose-500 transition-colors shadow-xs cursor-pointer student-assessment-exit-confirm"
                >
                  {exitPending ? 'Checking exit…' : 'Yes, Exit Test'}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
      {isDashboard && <svg className="sd-bottom-wave" viewBox="0 0 1440 150" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="student-profile-wave-back-light" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#e1b8f8" /><stop offset=".55" stopColor="#d6a3f3" /><stop offset="1" stopColor="#b77bdf" /></linearGradient>
          <linearGradient id="student-profile-wave-front-light" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#c98cf0" /><stop offset=".55" stopColor="#ba77e5" /><stop offset="1" stopColor="#9954cd" /></linearGradient>
          <linearGradient id="student-profile-wave-back-dark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#8214ad" /><stop offset=".55" stopColor="#6d0d96" /><stop offset="1" stopColor="#4d0a70" /></linearGradient>
          <linearGradient id="student-profile-wave-front-dark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#570979" /><stop offset=".55" stopColor="#470866" /><stop offset="1" stopColor="#32064d" /></linearGradient>
        </defs>
        <path className="sd-bottom-wave-back" d="M0 45C170-15 244 150 451 83S716 20 907 89s280-90 533-43v104H0Z" />
        <path className="sd-bottom-wave-front" d="M0 93c172-55 211 90 431 25s264-64 466 5 329-88 543-12v39H0Z" />
      </svg>}
    </div>
  );
}
