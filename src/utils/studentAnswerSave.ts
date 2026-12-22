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
