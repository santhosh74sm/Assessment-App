import mongoose from 'mongoose';
import { PublishedTestModel, StudentTestAssignmentModel } from '../../database/models.ts';
import { getAssessmentScheduleBounds } from '../../shared/date-time/schedule.ts';
import { finalizeCompletedAssignmentWithHistory, formatCompletionHistory } from '../routes/studentAssessments.ts';
import { aggregateAssessmentScore } from './questionScoring.ts';

const PUBLICATION_BATCH = 20;
const ASSIGNMENT_BATCH = 100;
const RECOVERY_INTERVAL_MS = 60_000;
let scanAfterId: mongoose.Types.ObjectId | null = null;

export async function finalizeOverdueAssignment(
  assignment: any, deadline: Date, finalizedAt = new Date(),
  finalize: typeof finalizeCompletedAssignmentWithHistory = finalizeCompletedAssignmentWithHistory,
): Promise<boolean> {
  if (assignment.status !== 'IN_PROGRESS' || finalizedAt < deadline) return false;
  const scored = aggregateAssessmentScore(assignment.questions || []);
  const completed = await finalize(
    {
      _id: assignment._id, studentId: assignment.studentId, status: 'IN_PROGRESS',
      timerVersion: Number(assignment.timerVersion) || 0,
    },
    {
      $set: {
        questions: assignment.questions, status: 'COMPLETED', completedAt: finalizedAt,
        scheduledDeadlineAt: deadline, autoSubmittedAt: finalizedAt,
        activeQuestionId: null, activeQuestionStartedAt: null, activeQuestionDeadlineAt: null,
        totalPointsEarned: scored.earnedPointsTotal, correctCount: scored.correctCount,
        wrongCount: scored.wrongCount, totalTimeTakenSeconds: scored.totalTime,
        scoreOutOf100: scored.scoreOutOf100,
      },
      $inc: { timerVersion: 1 },
    },
    { publishId: assignment.publishedTestId, studentId: assignment.studentId },
    { status: 'COMPLETED', scoreOutOf100: scored.scoreOutOf100, ...formatCompletionHistory(finalizedAt), exitType: null },
    { publishId: assignment.publishedTestId },
    { $inc: { completedCount: 1 } },
  );
  return Boolean(completed);
}

/** One bounded pass; conditional completion transactions also coordinate separate app instances. */
export async function processOverdueAssessments(now = new Date()): Promise<number> {
  if (mongoose.connection.readyState !== 1) return 0;
  const todayIst = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const due = await PublishedTestModel.find({
    deadlineProcessedAt: null,
    ...(scanAfterId ? { _id: { $gt: scanAfterId } } : {}),
    $or: [
      { endAtUtc: { $lte: now } },
      { endAtUtc: null, endDate: { $lte: todayIst, $ne: 'Open' } },
    ],
  }).sort({ _id: 1 }).limit(PUBLICATION_BATCH);
  scanAfterId = due.length === PUBLICATION_BATCH ? due[due.length - 1]._id : null;
  let moreWork = false;
  for (const publication of due) {
    const bound = getAssessmentScheduleBounds(publication).end;
    if (bound.state !== 'bounded' || bound.instant > now) continue;
    const assignments = await StudentTestAssignmentModel.find({
      publishedTestId: publication._id.toString(), status: 'IN_PROGRESS',
    }).sort({ _id: 1 }).limit(ASSIGNMENT_BATCH);
    for (const assignment of assignments) {
      try {
        await finalizeOverdueAssignment(assignment, bound.instant, now);
      } catch (error) {
        console.error('[Assessment deadline] Finalization failed', { assignmentId: String(assignment._id), error });
      }
    }
    const remaining = await StudentTestAssignmentModel.exists({
      publishedTestId: publication._id.toString(), status: 'IN_PROGRESS',
    });
    if (remaining) moreWork = true;
    if (!remaining) {
      await PublishedTestModel.updateOne(
        { _id: publication._id, deadlineProcessedAt: null, endAtUtc: publication.endAtUtc ?? null },
        { $set: { deadlineProcessedAt: now } },
      );
    }
  }
  return moreWork ? PUBLICATION_BATCH : due.length;
}

export function startAssessmentDeadlineWorker(dependencies: {
  process?: () => Promise<number>;
  nextDeadline?: () => Promise<Date | null>;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
} = {}) {
  const process = dependencies.process ?? processOverdueAssessments;
  const nextDeadline = dependencies.nextDeadline ?? (async () => {
    if (mongoose.connection.readyState !== 1) return null;
    const next = await PublishedTestModel.findOne({
      deadlineProcessedAt: null, endAtUtc: { $gt: new Date() },
    }, { endAtUtc: 1 }).sort({ endAtUtc: 1 }).lean();
    return next?.endAtUtc ? new Date(next.endAtUtc) : null;
  });
  const schedule = dependencies.schedule ?? ((callback, delay) => setTimeout(callback, delay));
  const cancel = dependencies.cancel ?? ((timer) => clearTimeout(timer));
  scanAfterId = null;
  let stopped = false;
  let running = false;
  let activePass: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = async () => {
    if (stopped || running) return;
    running = true;
    let delay = RECOVERY_INTERVAL_MS;
    try {
      const processed = await process();
      const next = await nextDeadline();
      if (next) delay = Math.min(delay, Math.max(1, next.getTime() - Date.now()));
      if (processed >= PUBLICATION_BATCH) delay = Math.min(delay, 5000);
    } catch (error) {
      console.error('[Assessment deadline] Worker pass failed', error);
    } finally {
      running = false;
      if (!stopped) timer = schedule(() => { activePass = run(); }, delay);
    }
  };
  activePass = run(); // Startup recovery. Subsequent passes recover failures and disconnected clients.
  return async () => {
    stopped = true;
    if (timer) cancel(timer);
    await activePass;
  };
}
