import { authenticatedFetch } from '../auth/authClient.ts';
import { useState, useEffect, useRef } from 'react';
import {
  Clock,
  CheckCircle2,
  AlertOctagon,
  ArrowRight,
  Trophy,
  Calendar,
  Lock,
} from 'lucide-react';
import { FlameMiniGameCanvas } from './FlameMiniGameCanvas.tsx';
import { ProfileMenu } from './ProfileMenu.tsx';
import confetti from 'canvas-confetti';
import { getAttemptPosition, saveStudentAnswer, type PendingStudentAnswer } from '../utils/studentAnswerSave.ts';
import { formatAvailabilityWindow } from '../utils/dateTime.ts';
import { formatClassLabel } from '../utils/formatClassLabel.ts';
import { scheduleEligibilityRefresh } from '../utils/studentDashboardEligibility.ts';
import { getAuthHeaders, getCsrfToken } from '../utils/csrf.ts';
import type { AuthenticatedUser, StudentAssignmentView } from '../types.ts';
import type { StudentAnswerValue } from '../../shared/types/index.ts';

interface StudentPortalProps {
  token: string;
  user: AuthenticatedUser;
  onLogout: () => void;
}

export function StudentPortal({ token, user, onLogout }: StudentPortalProps) {
  const [studentProfile, setStudentProfile] = useState<AuthenticatedUser>(user);
  const [assessmentList, setAssessmentList] = useState<
    { status: 'loading' | 'error' } | { status: 'success'; tests: StudentAssignmentView[] }
  >({ status: 'loading' });
  const assessmentListRequest = useRef(0);
  const assessmentListPending = useRef(false);
  const assessmentListCancel = useRef<(() => void) | null>(null);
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
  const [isSavingAnswer, setIsSavingAnswer] = useState(false);
  const [answerSaveFailed, setAnswerSaveFailed] = useState(false);
  const isSavingAnswerRef = useRef(false);
  const pendingAnswerRef = useRef<PendingStudentAnswer | null>(null);
  const pendingAnswerSavesRef = useRef<Set<Promise<void>>>(new Set());

  const answerSaveFailureMessage = "We couldn't save your answer. Your answer is still here. Retry saving before continuing or exiting.";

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
        if (!res.ok) throw new Error('Assessment list request failed');
        return res.json();
      })()]);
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
        setStudentProfile(fresh);
      }
    } catch (e) {
      console.error('Failed to refresh student profile', e);
    }
  };

  useEffect(() => {
    loadStudentTests();
    refreshProfile();
    return cancelAssessmentListRequest;
  }, []);

  useEffect(() => {
    if (assessmentList.status !== 'success' || activeTest) return;
    return scheduleEligibilityRefresh(assessmentList.tests, () => {
      if (!activeTestRef.current && document.visibilityState === 'visible') loadStudentTests();
    });
  }, [assessmentList, activeTest]);

  useEffect(() => {
    if (!activeTest?.assessmentEndAtUtc || !activeTest.serverNow) return;
    const remaining = deadlineMonotonicAtRef.current != null
      ? deadlineMonotonicAtRef.current - performance.now()
      : Date.parse(activeTest.assessmentEndAtUtc) - Date.parse(activeTest.serverNow);
    if (!Number.isFinite(remaining)) return;
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const checkFinalization = async () => {
      if (cancelled) return;
      try {
        const testId = activeTest.assignmentId || activeTest.id;
        const response = await authenticatedFetch(`/api/student/tests/${testId}/status`, { headers: getClientHeaders() });
        if (response.ok) {
          const result = await response.json();
          if (result.status === 'COMPLETED') {
            if (cancelled) return;
            activeTestRef.current = null;
            setActiveTest(null);
            setTestResult(result);
            loadStudentTests();
            return;
          }
        }
      } catch { /* Recovery continues while the connection is unavailable. */ }
      if (!cancelled) pollTimer = setTimeout(checkFinalization, 3000);
    };
    const deadlineTimer = setTimeout(() => {
      setDeadlineReached(true);
      void checkFinalization();
    }, Math.max(0, remaining));
    return () => { cancelled = true; clearTimeout(deadlineTimer); if (pollTimer) clearTimeout(pollTimer); };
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
      setStudentProfile((prev) => ({ ...prev, ...user }));
    }
  }, [user]);

  // Display the server-authoritative deadline; the backend enforces expiry.
  useEffect(() => {
    if (!activeTest) return;

    const currentQ = activeTest.questions[currentQuestionIndex];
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
              else handleAutoAdvanceOnTimerExpireRef.current();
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
      clearTimeout(timeout);
    }
  };

  const applyAttempt = (test: StudentAssignmentView, draft?: PendingStudentAnswer) => {
    const assignmentKey = test.assignmentId || test.id;
    if (deadlineAssignmentRef.current !== assignmentKey) {
      deadlineAssignmentRef.current = assignmentKey;
      deadlineMonotonicAtRef.current = null;
    }
    if (test.assessmentEndAtUtc && test.serverNow) {
      const remaining = Date.parse(test.assessmentEndAtUtc) - Date.parse(test.serverNow);
      if (Number.isFinite(remaining)) {
        const candidate = performance.now() + remaining;
        deadlineMonotonicAtRef.current = Math.min(deadlineMonotonicAtRef.current ?? candidate, candidate);
        setDeadlineReached((previous) => previous || remaining <= 0 || deadlineMonotonicAtRef.current! <= performance.now());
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

  // Exit / Abandon Test -> Transitions to INCOMPLETE with Exit Type: EXIT
  const executeAbandonTest = async () => {
    const attempt = activeTestRef.current;
    if (!attempt || exitPendingRef.current) return;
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

  const handleAbandonTest = () => {
    setExitError(null);
    setShowExitConfirmModal(true);
  };

  const performLogout = async () => {
    try {
      await waitForPendingAnswerSaves();
      if (activeTest) {
        const testId = activeTest.assignmentId || activeTest.id;
        await authenticatedFetch(`/api/student/tests/${testId}/exit`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ exitType: 'LOGOUT', reason: 'Student logged out during active assessment' }),
        }).catch(console.error);
      }
      await fetch('/api/student/logout', {
        method: 'POST',
        headers,
      }).catch(console.error);
      onLogout();
    } catch (e) {
      console.error(e);
      setErrorMsg(answerSaveFailureMessage);
    }
  };

  // Save current answer and advance
  const recordAndAdvance = async (answer?: StudentAnswerValue) => {
    const test = activeTestRef.current || activeTest;
    const qIndex = currentQuestionIndexRef.current ?? currentQuestionIndex;
    if (!test || isSubmittingRef.current || isSavingAnswerRef.current) return;
    if (deadlineReached) return;
    const currentQ = test.questions[qIndex];
    if (!currentQ) return;

    const previousPending = pendingAnswerRef.current;
    const pending = previousPending ?? {
      questionId: currentQ.questionId,
      answer: answer !== undefined ? answer : currentSelectedAnswerRef.current,
      writtenExplanation: currentWrittenExplanationRef.current || '',
    };
    if (qIndex === test.questions.length - 1 && !previousPending) {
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
      applyAttempt(result.attempt, result.stillPending ? pending : undefined);
      if (result.stillPending) throw new Error(answerSaveFailureMessage);
      pendingAnswerRef.current = null;
      setAnswerSaveFailed(false);
      const saved = result.attempt.questions.find(q => q.questionId === pending.questionId);
      if (saved?.studentAnswer == null && !saved?.writtenExplanation &&
          (pending.answer != null || pending.writtenExplanation)) {
        setErrorMsg('The assessment advanced before your pending answer could be saved.');
      }
    })();
    pendingAnswerSavesRef.current.add(saveOperation);
    try {
      await saveOperation;
    } catch {
      setAnswerSaveFailed(true);
      setErrorMsg(answerSaveFailureMessage);
    } finally {
      pendingAnswerSavesRef.current.delete(saveOperation);
      isSavingAnswerRef.current = false;
      setIsSavingAnswer(false);
    }
  };

  const handleAutoAdvanceOnTimerExpire = () => {
    if (pendingAnswerRef.current) return;
    recordAndAdvance(currentSelectedAnswerRef.current);
  };
  const handleAutoAdvanceOnTimerExpireRef = useRef(handleAutoAdvanceOnTimerExpire);
  handleAutoAdvanceOnTimerExpireRef.current = handleAutoAdvanceOnTimerExpire;

  const submitFullTest = async (finalAnswers: Record<string, { answer: StudentAnswerValue; writtenExplanation?: string; timeTaken: number }>) => {
    const test = activeTestRef.current || activeTest;
    if (!test || isSubmittingRef.current) return;
    // Keep the original countdown running until the server confirms completion.
    setIsSubmitting(true);
    isSubmittingRef.current = true;
    setErrorMsg(null);

    const testId = test.assignmentId || test._id || test.id;
    const answersPayload = (test.questions || []).map((q) => {
      const entry = finalAnswers[q.questionId];
      return {
        questionId: q.questionId,
        answer: entry?.answer !== undefined ? entry.answer : (q.studentAnswer ?? null),
        writtenExplanation: entry?.writtenExplanation !== undefined ? entry.writtenExplanation : (q.writtenExplanation || ''),
      };
    });

    try {
      const res = await authenticatedFetch(`/api/student/tests/${testId}/submit`, {
        method: 'POST',
        headers: getClientHeaders(),
        body: JSON.stringify({ answers: answersPayload }),
      });
      const data = await res.json();
      if (res.ok) {
        if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
        activeTestRef.current = null;
        setTestResult(data);
        setActiveTest(null);
        const prefersReducedMotion =
          typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
            : false;
        if (!prefersReducedMotion) {
          confetti({ particleCount: 80, spread: 70, origin: { y: 0.6 } });
        }
        loadStudentTests();
      } else {
        const errorDetail = data.error || 'Unable to submit test. Please try again.';
        setErrorMsg(errorDetail);
      }
    } catch (e: unknown) {
      console.error(e);
      setErrorMsg('Unable to submit test. Please check your connection and try again.');
    } finally {
      setIsSubmitting(false);
      isSubmittingRef.current = false;
      const expired = pendingExpiryRef.current;
      pendingExpiryRef.current = null;
      if (expired === test && activeTestRef.current === test) {
        handleAutoAdvanceOnTimerExpireRef.current();
      }
    }
  };

  const currentQ = activeTest?.questions?.[currentQuestionIndex];
  const matchPairs = Array.isArray(currentQ?.metadata?.pairs)
    ? currentQ.metadata.pairs as { left: string; right: string }[] : currentQ?.pairs;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Top Navbar */}
      <header className="sticky top-0 z-40 h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white shadow-xs font-bold text-xs shrink-0">
            P
          </div>
          <div className="min-w-0">
            <h1 className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white truncate max-w-[140px] sm:max-w-xs">
              {studentProfile?.studentName || studentProfile?.username || user?.studentName || user?.username}
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate max-w-[140px] sm:max-w-xs">
              {formatClassLabel(studentProfile?.className || user?.className, studentProfile?.section || user?.section)} &bull; {studentProfile?.schoolName || user?.schoolName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          <div className="hidden sm:block text-right text-[11px] font-mono tabular-nums">
            <span className="text-slate-500 dark:text-slate-400 block">ID: {studentProfile?.uniqueStudentId || user?.uniqueStudentId}</span>
            {(studentProfile?.schoolAdmissionNumber || user?.schoolAdmissionNumber) && (
              <span className="text-slate-400 dark:text-slate-500 block">Adm: {studentProfile?.schoolAdmissionNumber || user?.schoolAdmissionNumber}</span>
            )}
          </div>
          <ProfileMenu 
            user={studentProfile || user} 
            onLogout={performLogout} 
            isAssessmentActive={!!activeTest} 
          />
        </div>
      </header>

      {/* Main Body */}
      <main className="flex-1 p-4 sm:p-6 md:p-8 max-w-5xl mx-auto w-full">
        {errorMsg && (
          <div
            role="alert"
            aria-live="assertive"
            className="mb-6 p-4 rounded-xl bg-rose-50 dark:bg-rose-950/80 border border-rose-200 dark:border-rose-500/50 text-rose-700 dark:text-rose-300 text-sm flex items-center justify-between gap-2"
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
            className="mb-8 p-6 sm:p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center shadow-xs space-y-4"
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
              className="mt-4 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 font-semibold text-xs text-white shadow-xs transition-all cursor-pointer"
            >
              Back to Assessments
            </button>
          </div>
        )}

        {/* 2. ACTIVE TEST ENGINE (FLAME CANVAS + TIMER) */}
        {activeTest && currentQ && (
          <div className="space-y-6">
            {deadlineReached && <p role="status" className="text-sm font-semibold text-amber-700">Assessment ended. Waiting for automatic submission confirmation…</p>}
            {/* Top Game Bar */}
            <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 rounded-xl">
              <div className="min-w-0 flex-1">
                <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 font-medium block truncate">
                  {activeTest.publishName}
                </span>
                <h3 className="font-bold text-sm sm:text-base text-slate-900 dark:text-white truncate">
                  Question {currentQuestionIndex + 1} of {activeTest.questions.length}
                </h3>
              </div>

              {/* Per-Question Countdown Timer - Only shown when configured */}
              <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto shrink-0">
                {currentQ.timeAllowedSeconds != null && currentQ.timeAllowedSeconds > 0 && (
                  <div
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-mono text-xs sm:text-sm font-semibold tabular-nums transition-colors ${
                      timeRemaining <= 5
                        ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-800'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>{timeRemaining}s</span>
                  </div>
                )}

                {/* Exit / Abandon Button */}
                <button
                  type="button"
                  onClick={handleAbandonTest}
                  className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 dark:hover:bg-rose-900/80 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-semibold transition-colors cursor-pointer shrink-0"
                  title="Abandon attempt"
                >
                  Exit Test
                </button>
              </div>
            </div>

            <div
              role="progressbar"
              aria-label="Assessment progress"
              aria-valuemin={0}
              aria-valuemax={activeTest.questions.length}
              aria-valuenow={currentQuestionIndex + 1}
              className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
            >
              <div
                className="h-full bg-indigo-600 dark:bg-indigo-400 transition-[width] duration-200"
                style={{ width: `${((currentQuestionIndex + 1) / activeTest.questions.length) * 100}%` }}
              />
            </div>

            {/* Flame Puzzle Canvas Mini-Game */}
            <FlameMiniGameCanvas
              key={matchPairs?.length ? currentQ.questionId : undefined}
              content={currentQ.content}
              points={currentQ.points}
              timeRemaining={timeRemaining}
              options={currentQ.options}
              answerType={currentQ.answerType || 'single'}
              isRanking={Boolean(currentQ.isRanking || currentQ.isRankingQuestion || String(currentQ.questionType || '').toLowerCase() === 'ranking')}
              isRankingQuestion={Boolean(currentQ.isRanking || currentQ.isRankingQuestion || String(currentQ.questionType || '').toLowerCase() === 'ranking')}
              questionType={currentQ.questionType}
              defaultInput={currentQ.defaultInput !== undefined ? Boolean(currentQ.defaultInput) : true}
              pairs={matchPairs}
              images={currentQ.images || []}
              imageLayout={currentQ.imageLayout || 'auto'}
              onAnswerSubmit={(ans) => {
                currentSelectedAnswerRef.current = ans;
                setCurrentSelectedAnswer(ans);
              }}
              selectedAnswer={currentSelectedAnswer}
              disabled={deadlineReached || isSavingAnswer || answerSaveFailed}
            />

            {/* Written Explanation (Optional) - Shown only when enabled */}
            {Boolean(currentQ.enableWrittenExplanation) && (
              <div className="space-y-1.5 pt-2">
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
                   disabled={deadlineReached || isSavingAnswer || answerSaveFailed}
                  placeholder="Write your reason here..."
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-all resize-y min-h-[80px] shadow-xs"
                />
              </div>
            )}

            {/* Next / Submit Question Button */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-4">
              <span className="text-xs text-slate-600 dark:text-slate-400">
                * Your answer will be saved when you move forward.
              </span>

              <button
                type="button"
                onClick={() => recordAndAdvance(currentSelectedAnswerRef.current)}
                 disabled={deadlineReached || isSubmitting || isSavingAnswer}
                className="w-full sm:w-auto px-5 py-2.5 rounded-lg font-semibold bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50 text-white shadow-xs flex items-center justify-center gap-2 text-xs sm:text-sm transition-all cursor-pointer next-question-btn shrink-0"
              >
                <span className="next-question-btn-text text-white">
                  {isSubmitting
                    ? 'Submitting Test...'
                    : isSavingAnswer
                    ? 'Saving Answer...'
                    : answerSaveFailed
                    ? 'Retry Save & Continue'
                    : currentQuestionIndex < activeTest.questions.length - 1
                    ? 'Next Question'
                    : 'Submit Test'}
                </span>
                <ArrowRight className="w-4 h-4 text-white" />
              </button>
            </div>
          </div>
        )}

        {/* 3. ASSIGNED TEST CARDS */}
        {!activeTest && !testResult && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Assigned Assessments
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5">
                Assessments assigned to you. Each attempt must be completed in one session.
              </p>
            </div>

            {assessmentList.status === 'loading' ? (
              <p role="status" className="py-8 text-center text-sm">Loading assessments…</p>
            ) : assessmentList.status === 'error' ? (
              <div className="py-8 text-center text-sm">
                <p role="alert">Unable to load assessments. Please try again.</p>
                <button type="button" onClick={loadStudentTests} className="mt-3 rounded-lg bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700">
                  Retry
                </button>
              </div>
            ) : assessmentList.status === 'success' && assessmentList.tests.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {assessmentList.tests.map((card) => {
                  const assignmentId = card.assignmentId || card._id || card.id;
                  const isCompleted = card.status === 'COMPLETED';
                  const isIncomplete = card.status === 'INCOMPLETE' || card.status === 'LOCKED_INCOMPLETE';
                  const isScheduleInvalid = card.isScheduleInvalid === true;

                  // The server's schedule evaluation is authoritative for status and eligibility.
                  const isUpcoming = card.isUpcoming ?? false;
                  const isExpired = card.isExpired ?? false;
                  const canStart = card.canStart === true;

                  return (
                    <div
                      key={assignmentId}
                      className="p-4 sm:p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between transition-colors min-w-0"
                    >
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
                          <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-400">
                            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300 font-semibold">
                              {card.totalQuestions} Questions
                            </span>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                            <span
                              className={`font-semibold ${
                                isCompleted
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : isIncomplete
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : card.isPaused
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : isScheduleInvalid
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : isExpired
                                  ? 'text-slate-500 dark:text-slate-500'
                                  : isUpcoming
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-indigo-700 dark:text-indigo-400'
                              }`}
                            >
                              {isCompleted
                                ? 'Completed'
                                : isIncomplete
                                ? 'Incomplete'
                                : card.isPaused
                                ? 'Paused'
                                : isScheduleInvalid
                                ? 'Schedule Unavailable'
                                : isExpired
                                ? 'Expired'
                                : isUpcoming
                                ? 'Upcoming'
                                : 'Ready to Start'}
                            </span>
                          </div>
                        </div>

                        <h3 className="font-bold text-base sm:text-lg text-slate-900 dark:text-white leading-snug">
                          {card.publishName}
                        </h3>

                        <div className="flex items-start gap-1.5 text-xs text-slate-600 dark:text-slate-400 font-mono break-words">
                          <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>Window: {formatAvailabilityWindow(card.startDate, card.startTime, card.endDate, card.endTime)} IST</span>
                        </div>
                        {isScheduleInvalid && (
                          <p className="text-xs font-medium text-rose-700 dark:text-rose-400">
                            Assessment schedule is invalid. Contact your administrator; assessment actions are disabled.
                          </p>
                        )}
                      </div>

                      {/* Action status */}
                      <div className="mt-5 pt-3.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                        {isCompleted && (
                          <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400 font-semibold">
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            <span>Completed. Answers recorded.</span>
                          </div>
                        )}

                        {isIncomplete && (
                          <div className="flex flex-col gap-0.5 text-xs text-rose-700 dark:text-rose-400 font-medium">
                            <div className="flex items-center gap-1.5">
                              <Lock className="w-3.5 h-3.5 shrink-0" />
                              <span>Ended early. Attempt closed.</span>
                            </div>
                            {card.exitType && (card.exitType === 'EXIT' || card.exitType === 'LOGOUT') && (
                              <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 ml-5">
                                Reason: {card.exitType}
                              </span>
                            )}
                          </div>
                        )}

                        {!isCompleted && !isIncomplete && card.isPaused && (
                          <div className="w-full py-2 px-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs text-center font-medium">
                            Temporarily Paused by Administrator
                          </div>
                        )}

                        {!isCompleted && !isIncomplete && !card.isPaused && card.status === 'NOT_STARTED' && (
                          <div className="space-y-2 w-full">
                            {isUpcoming && (
                              <div className="px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Assessment opens at the scheduled start time.</span>
                              </div>
                            )}
                            {isExpired && (
                              <div className="px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200 text-xs flex items-center gap-1.5">
                                <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
                                <span>Assessment window has closed.</span>
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => handleStartTest(assignmentId)}
                              disabled={!canStart || pendingStartAssignmentId === assignmentId}
                              className="w-full py-2.5 px-4 rounded-lg font-semibold bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 text-white text-xs sm:text-sm transition-all shadow-xs cursor-pointer disabled:cursor-not-allowed"
                            >
                              {canStart
                                ? 'Start Assessment'
                                : isUpcoming
                                ? 'Upcoming Assessment'
                                : isExpired
                                ? 'Assessment Closed'
                                : 'Start Assessment'}
                            </button>
                          </div>
                        )}

                        {!isCompleted && !isIncomplete && !card.isPaused && card.status === 'IN_PROGRESS' && (
                          card.canResume ? (
                            <div className="w-full space-y-2">
                              <button
                                type="button"
                                onClick={() => handleStartTest(assignmentId)}
                              disabled={pendingStartAssignmentId === assignmentId}
                                className="w-full py-2.5 px-4 rounded-lg font-semibold bg-amber-600 hover:bg-amber-700 text-white text-xs sm:text-sm transition-colors shadow-xs cursor-pointer flex items-center justify-center gap-2"
                              >
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>Resume Assessment</span>
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400 font-medium">
                              <Clock className="w-3.5 h-3.5 shrink-0" />
                              <span>{isScheduleInvalid ? 'Schedule unavailable. Contact your administrator.' : isExpired ? 'Assessment ended. Automatic submission is pending.' : 'Assessment currently in progress.'}</span>
                            </div>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-16 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 shadow-xs student-no-tests-empty-card">
                <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto mb-3">
                  <Calendar className="w-5 h-5" />
                </div>
                <h4 className="font-bold text-base text-slate-900 dark:text-white">No Assessments Scheduled</h4>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                  There are no active tests assigned to your roster at this time. Please check back when a new testing window opens.
                </p>
              </div>
            )}
          </div>
        )}

        {/* In-app Exit / Abandon Confirmation Modal */}
        {showExitConfirmModal && activeTest && (
          <div role="dialog" aria-modal="true" aria-labelledby="exit-test-title" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 dark:bg-black/80 backdrop-blur-xs p-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-xl space-y-4">
              <div className="w-11 h-11 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto border border-rose-200 dark:border-rose-800/60 shadow-2xs">
                <AlertOctagon className="w-5 h-5" />
              </div>
              <div className="text-center space-y-1.5">
                <h3 id="exit-test-title" className="text-base font-bold text-slate-900 dark:text-white">Exit Test?</h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  You can only take this test once. If you exit now, your test will end immediately and be marked as <strong className="text-rose-600 dark:text-rose-400">Incomplete</strong>. You will not be able to restart it.
                </p>
              </div>
              {exitError && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{exitError}</p>}
              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowExitConfirmModal(false)}
                  disabled={exitPending}
                  className="flex-1 py-2 px-3 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 font-medium text-xs transition-colors cursor-pointer shadow-xs"
                >
                  Continue Test
                </button>
                <button
                  type="button"
                  onClick={executeAbandonTest}
                  disabled={exitPending}
                  className="flex-1 py-2 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs transition-colors shadow-xs cursor-pointer"
                >
                  {exitPending ? 'Checking exit…' : 'Yes, Exit Test'}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
