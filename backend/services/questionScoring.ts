import type { QuestionAttemptLog, ScorableQuestionLike } from '../types.ts';

export function isRankingQuestion(question: ScorableQuestionLike): boolean {
  return Boolean(question.isRanking || question.isRankingQuestion ||
    String(question.questionType || '').toLowerCase() === 'ranking');
}

function normalizeRankingKey(value: unknown): string[] {
  // A plain string without a delimiter can be assessor guidance.
  const items = Array.isArray(value) ? value :
    typeof value === 'string' && value.includes(',') ? value.split(',') : [];
  const order = items.map((item: unknown) => {
    if (typeof item === 'string') return item.trim();
    if (item && typeof item === 'object') {
      const { text, id } = item as { text?: unknown; id?: unknown };
      if (typeof text === 'string' && text.trim()) return text.trim();
      if (typeof id === 'string') return id.trim();
    }
    return '';
  });
  return order.every(Boolean) && new Set(order.map(item => item.toLowerCase())).size === order.length
    ? order : [];
}

export function resolveRankingExpectedOrder(question: ScorableQuestionLike): string[] {
  // Keep the grading precedence and use the legacy array key as a fallback.
  for (const key of [question.correctAnswer, question.metadata?.expectedOrder, question.correctAnswers]) {
    const order = normalizeRankingKey(key);
    if (order.length > 0) return order;
  }
  return [];
}

/**
 * Evaluates whether a question has a configured correct answer key
 * and can be scored by the automatic assessment scorer.
 */
export function hasAutomaticallyScorableAnswer(question: ScorableQuestionLike | unknown): boolean {
  if (!question || typeof question !== 'object') return false;
  const q = question as ScorableQuestionLike;
  if (isRankingQuestion(q)) return resolveRankingExpectedOrder(q).length > 0;

  return (
    (q.correctAnswer !== undefined &&
      q.correctAnswer !== null &&
      String(q.correctAnswer).trim() !== '') ||
    (Array.isArray(q.correctAnswers) && q.correctAnswers.length > 0)
  );
}

/** Preserve the aggregation used by manual submission before deadline finalization. */
export function aggregateAssessmentScore(questions: QuestionAttemptLog[]) {
  let earnedPointsTotal = 0;
  let possiblePointsTotal = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let totalTime = 0;
  for (const q of questions) {
    const hasPoints = q.points != null && !isNaN(Number(q.points)) && Number(q.points) > 0;
    const hasCorrectAnswer = hasAutomaticallyScorableAnswer(q);
    if (hasCorrectAnswer && hasPoints) possiblePointsTotal += Number(q.points);
    totalTime += Math.max(0, Number(q.timeTakenSeconds) || 0);
    if (hasCorrectAnswer) {
      if (q.isCorrect) {
        earnedPointsTotal += (q.earnedPoints != null && !isNaN(Number(q.earnedPoints))
          ? Number(q.earnedPoints) : (hasPoints ? Number(q.points) : 0));
        correctCount++;
      } else {
        wrongCount++;
      }
    }
  }
  const calculatedScore = possiblePointsTotal > 0 ? Math.round((earnedPointsTotal / possiblePointsTotal) * 100) : 0;
  const scoreOutOf100 = Number.isFinite(calculatedScore) ? calculatedScore : 0;
  return { earnedPointsTotal, correctCount, wrongCount, totalTime, scoreOutOf100 };
}
