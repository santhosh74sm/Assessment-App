import type { StudentAssignmentView, StudentAnswerValue } from '../types.ts';

export interface PendingStudentAnswer {
  questionId: string;
  answer: StudentAnswerValue;
  writtenExplanation: string;
}

export function getAttemptPosition(attempt: StudentAssignmentView) {
  const index = attempt.activeQuestionIndex ?? -1;
  if (!Number.isInteger(index) || index < 0 || !Number.isInteger(attempt.totalQuestions) ||
      attempt.totalQuestions <= index || attempt.questions?.length !== 1 ||
      attempt.questions[0].questionId !== attempt.activeQuestionId ||
      !Number.isInteger(attempt.timerVersion) || !attempt.timerVersion ||
      !Number.isFinite(Date.parse(attempt.serverNow ?? '')) ||
      !Number.isFinite(Date.parse(attempt.activeQuestionStartedAt ?? ''))) {
    throw new Error('The assessment position could not be restored. Please retry.');
  }
  const question = attempt.questions[0];
  if (attempt.activeQuestionDeadlineAt != null
      ? !Number.isFinite(Date.parse(attempt.activeQuestionDeadlineAt))
      : Number(question.timeAllowedSeconds) > 0) {
    throw new Error('The assessment timer could not be restored. Please retry.');
  }
  return { index, question };
}

type RequestAttempt = (action: 'answer' | 'start', pending?: PendingStudentAnswer) => Promise<any>;

export async function saveStudentAnswer(
  attempt: StudentAssignmentView,
  pending: PendingStudentAnswer,
  retry: boolean,
  request: RequestAttempt,
) {
  const restore = async () => {
    const restored: StudentAssignmentView = { ...await request('start'), assignmentId: attempt.assignmentId };
    const { question } = getAttemptPosition(restored);
    return { attempt: restored, stillPending: question.questionId === pending.questionId };
  };

  // Check before retrying. A request that lost its response may still have committed.
  const previous = retry ? await restore() : null;
  if (previous && !previous.stillPending) return previous;
  const current = previous?.attempt ?? attempt;
  try {
    const data = await request('answer', pending);
    const { index } = getAttemptPosition(current);
    if (data.success !== true || data.timerVersion !== Number(current.timerVersion) + 1 ||
        data.activeQuestionIndex !== index + 1 || data.totalQuestions !== current.totalQuestions ||
        data.questions?.length !== 1 || data.questions[0]?.questionId !== data.activeQuestionId ||
        (data.expired === true ? data.expiredQuestionId !== pending.questionId :
          data.questionId !== pending.questionId || !Number.isFinite(data.timeTakenSeconds))) {
      throw new Error('The answer save could not be confirmed.');
    }
    const updated: StudentAssignmentView = {
      ...current,
      activeQuestionId: data.activeQuestionId,
      activeQuestionStartedAt: data.activeQuestionStartedAt,
      activeQuestionDeadlineAt: data.activeQuestionDeadlineAt,
      timerVersion: data.timerVersion,
      serverNow: data.serverNow,
      remainingSeconds: data.remainingSeconds,
      activeQuestionIndex: data.activeQuestionIndex,
      totalQuestions: data.totalQuestions,
      questions: data.questions,
    };
    getAttemptPosition(updated);
    return { attempt: updated, stillPending: false };
  } catch {
    // A failed, stale or malformed response tells us nothing about whether the write committed.
    return restore();
  }
}

export type SubmissionPhase = 'idle' | 'submitting' | 'checking' | 'unconfirmed';

export interface BoundedJsonResponse {
  ok: boolean;
  status: number;
  body: unknown;
  parseFailed: boolean;
}

export type SubmitOutcomeClassification =
  | { kind: 'completed'; result: Record<string, unknown> }
  | { kind: 'definitive_error'; status: number; message: string; reason: 'auth' | 'forbidden' | 'paused' | 'not_found' | 'validation' }
  | { kind: 'uncertain'; status?: number; message: string };

export type StatusReconciliationResult =
  | { kind: 'completed'; result: Record<string, unknown> }
  | { kind: 'active'; status: 'IN_PROGRESS' }
  | { kind: 'incomplete'; exitType: string | null; message: string }
  | { kind: 'not_started'; message: string }
  | { kind: 'auth_error'; status: number; message: string }
  | { kind: 'unconfirmed'; message: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readErrorMessage(body: unknown, parseFailed: boolean, fallback: string): string {
  if (!parseFailed && isPlainRecord(body) && typeof body.error === 'string' && body.error.trim().length > 0) {
    return body.error.trim();
  }
  return fallback;
}

export function formatIncompleteMessage(exitType: string | null | undefined): string {
  if (exitType === 'EXIT') return 'This assessment was exited and is marked as Incomplete.';
  if (exitType === 'LOGOUT') return 'This assessment ended on logout and is marked as Incomplete.';
  return 'This assessment ended early and can no longer be submitted.';
}

/** Bounds both fetch settlement (including token refresh) and response-body parsing. */
export async function fetchJsonWithTimeout(
  fetcher: (url: string, init?: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<BoundedJsonResponse> {
  if (externalSignal?.aborted) {
    throw new DOMException('Request aborted', 'AbortError');
  }
  const controller = new AbortController();
  let rejectDeadline!: (error: Error) => void;
  const deadline = new Promise<never>((_, reject) => { rejectDeadline = reject; });
  const onExternalAbort = () => {
    controller.abort();
    rejectDeadline(new DOMException('Request aborted', 'AbortError'));
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timeout = setTimeout(() => {
    controller.abort();
    rejectDeadline(new Error('Request timed out'));
  }, timeoutMs);
  try {
    const response = await Promise.race([
      deadline,
      fetcher(url, { ...init, signal: controller.signal }),
    ]);
    const parsed = await Promise.race([
      deadline,
      response.json().then(
        (body: unknown) => ({ body, parseFailed: false }),
        () => ({ body: null, parseFailed: true }),
      ),
    ]);
    return {
      ok: response.ok,
      status: response.status,
      body: parsed.body,
      parseFailed: parsed.parseFailed,
    };
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export function classifySubmitResponse(response: BoundedJsonResponse): SubmitOutcomeClassification {
  if (response.ok) {
    if (!response.parseFailed && isPlainRecord(response.body) && response.body.status === 'COMPLETED') {
      return { kind: 'completed', result: response.body };
    }
    return { kind: 'uncertain', status: response.status, message: 'The submission response could not be confirmed.' };
  }

  const errorMessage = readErrorMessage(response.body, response.parseFailed, '');
  if (response.status === 401) {
    return {
      kind: 'definitive_error',
      status: response.status,
      reason: 'auth',
      message: errorMessage || 'Your session has expired. Please sign in again.',
    };
  }
  if (response.status === 403) {
    const isPaused = /paused/i.test(errorMessage);
    return {
      kind: 'definitive_error',
      status: response.status,
      reason: isPaused ? 'paused' : 'forbidden',
      message: errorMessage || 'You are not authorized to submit this assessment.',
    };
  }
  if (response.status === 404) {
    return {
      kind: 'definitive_error',
      status: response.status,
      reason: 'not_found',
      message: errorMessage || 'Assessment not found.',
    };
  }
  if (response.status === 408 || response.status === 409 || response.status >= 500) {
    return {
      kind: 'uncertain',
      status: response.status,
      message: errorMessage || 'Unable to confirm submission status.',
    };
  }
  if (response.status === 400) {
    if (response.parseFailed) {
      return {
        kind: 'uncertain',
        status: response.status,
        message: 'Unable to confirm submission status.',
      };
    }
    if (/already been completed|has expired|was exited|ended early|has ended and can no longer be submitted/i.test(errorMessage)) {
      return {
        kind: 'uncertain',
        status: response.status,
        message: errorMessage,
      };
    }
    return {
      kind: 'definitive_error',
      status: response.status,
      reason: 'validation',
      message: errorMessage || 'Unable to submit test. Please try again.',
    };
  }
  if (response.status === 429) {
    return {
      kind: 'definitive_error',
      status: response.status,
      reason: 'validation',
      message: errorMessage || 'Too many requests. Please wait and try again.',
    };
  }
  return {
    kind: 'uncertain',
    status: response.status,
    message: errorMessage || 'Unable to confirm submission status.',
  };
}

function defaultAbortableWait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface ReconcileStatusOptions {
  fetchStatus: (signal: AbortSignal) => Promise<BoundedJsonResponse>;
  signal: AbortSignal;
  isCancelled: () => boolean;
  delaysMs?: number[];
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Bounded, cancellable reconciliation against the existing student status endpoint. */
export async function reconcileSubmissionStatus({
  fetchStatus,
  signal,
  isCancelled,
  delaysMs = [1000, 2000],
  wait = defaultAbortableWait,
}: ReconcileStatusOptions): Promise<StatusReconciliationResult | null> {
  const maxAttempts = delaysMs.length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (isCancelled() || signal.aborted) return null;
    try {
      const response = await fetchStatus(signal);
      if (isCancelled() || signal.aborted) return null;
      if (response.ok && !response.parseFailed && isPlainRecord(response.body) && typeof response.body.status === 'string') {
        const status = response.body.status;
        if (status === 'COMPLETED') {
          return { kind: 'completed', result: response.body };
        }
        if (status === 'IN_PROGRESS') {
          return { kind: 'active', status: 'IN_PROGRESS' };
        }
        if (status === 'INCOMPLETE' || status === 'LOCKED_INCOMPLETE') {
          const exitType = typeof response.body.exitType === 'string' ? response.body.exitType : null;
          return { kind: 'incomplete', exitType, message: formatIncompleteMessage(exitType) };
        }
        if (status === 'NOT_STARTED') {
          return { kind: 'not_started', message: 'This assessment has not been started yet.' };
        }
      } else if (!response.ok) {
        if (response.status === 401) {
          return {
            kind: 'auth_error',
            status: response.status,
            message: readErrorMessage(response.body, response.parseFailed, 'Your session has expired. Please sign in again to check your assessment status.'),
          };
        }
        if (response.status === 403) {
          return {
            kind: 'auth_error',
            status: response.status,
            message: readErrorMessage(response.body, response.parseFailed, 'You are not authorized to check this assessment status.'),
          };
        }
        if (response.status === 404) {
          return {
            kind: 'auth_error',
            status: response.status,
            message: readErrorMessage(response.body, response.parseFailed, 'Assessment not found.'),
          };
        }
      }
    } catch {
      if (isCancelled() || signal.aborted) return null;
    }

    if (attempt < delaysMs.length) {
      await wait(delaysMs[attempt], signal);
      if (isCancelled() || signal.aborted) return null;
    }
  }
  return {
    kind: 'unconfirmed',
    message: "We couldn't confirm your submission status yet. Your answer and explanation are still preserved here. Check your submission status again before submitting again.",
  };
}
