import { AlertOctagon, Calendar, CalendarDays, CheckCircle2, Clock, Info, Lock, PauseCircle, Play, RotateCcw, RefreshCw } from 'lucide-react';
import { formatAvailabilityWindow } from '../utils/dateTime.ts';
import { getAssessmentDisplayStatus, type AssessmentGroup } from '../utils/studentDashboardPresentation.ts';
import type { StudentAssignmentView } from '../types.ts';
const emptyArt = new URL('../assets/images/dashboard/dashboard-empty.webp', import.meta.url).href;

type ListState = { status: 'loading' | 'error' } | { status: 'success'; tests: StudentAssignmentView[] };
type Props = {
  list: ListState;
  groups: Record<AssessmentGroup, StudentAssignmentView[]> | null;
  pendingStartAssignmentId: string | null;
  onStart: (assignmentId: string) => void;
  onRetry: () => void;
  animateCards: boolean;
  isRefreshing?: boolean;
};

const sections: { key: AssessmentGroup; title: string }[] = [
  { key: 'ready', title: 'Ready or in progress' },
  { key: 'upcoming', title: 'Upcoming' },
  { key: 'unavailable', title: 'Past and unavailable' },
];

const statusLabels = {
  completed: 'Completed', incomplete: 'Incomplete', paused: 'Paused',
  invalid: 'Schedule unavailable', expired: 'Expired', upcoming: 'Upcoming',
  resume: 'In progress', ready: 'Ready to start', unavailable: 'Unavailable',
} as const;

const statusIcons = {
  completed: CheckCircle2, incomplete: Lock, paused: PauseCircle,
  invalid: AlertOctagon, expired: Clock, upcoming: Calendar,
  resume: RotateCcw, ready: Play, unavailable: Info,
} as const;

function AssessmentCard({ card, pendingStartAssignmentId, onStart, isRefreshing }: Pick<Props, 'pendingStartAssignmentId' | 'onStart' | 'isRefreshing'> & { card: StudentAssignmentView }) {
  const assignmentId = card.assignmentId || card._id || card.id;
  const displayStatus = getAssessmentDisplayStatus(card);
  const StatusIcon = statusIcons[displayStatus];
  const isPending = pendingStartAssignmentId === assignmentId;
  const action = displayStatus === 'ready' || displayStatus === 'resume';
  const isIncomplete = displayStatus === 'incomplete';
  const explanation = displayStatus === 'completed' ? 'Completed. Answers recorded.'
    : isIncomplete ? 'Ended early. Attempt closed.'
    : displayStatus === 'paused' ? 'Temporarily Paused by Administrator'
    : displayStatus === 'invalid' ? 'Assessment schedule is invalid. Contact your administrator; assessment actions are disabled.'
    : displayStatus === 'expired' && card.status === 'IN_PROGRESS' ? 'Assessment ended. Automatic submission is pending.'
    : displayStatus === 'expired' ? 'Assessment window has closed.'
    : displayStatus === 'upcoming' ? 'Assessment opens at the scheduled start time.'
    : displayStatus === 'unavailable' && card.status === 'IN_PROGRESS' ? 'Assessment currently in progress.'
    : displayStatus === 'unavailable' ? 'This assessment is currently unavailable.' : null;

  return <article className="student-assessment-card" data-status={displayStatus}>
    <div className="student-assessment-card-top">
      <h3>{card.publishName}</h3>
      <span className="student-status" data-status={displayStatus}><StatusIcon size={15} aria-hidden="true" /><span>{statusLabels[displayStatus]}</span></span>
    </div>
    <div className="student-assessment-meta">
      <span>{card.totalQuestions} Questions</span>
      <span className="student-assessment-window"><Calendar size={16} aria-hidden="true" /><span>Window: {formatAvailabilityWindow(card.startDate, card.startTime, card.endDate, card.endTime)} IST</span></span>
    </div>
    <div className="student-assessment-card-footer">
      {action ? <button
        type="button"
        onClick={() => onStart(assignmentId)}
        disabled={pendingStartAssignmentId !== null || isRefreshing}
        aria-busy={isPending}
        className="student-dashboard-button student-dashboard-button-primary"
      >{displayStatus === 'resume' ? <RotateCcw size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
        {isPending ? (displayStatus === 'resume' ? 'Resuming assessment…' : 'Opening assessment…') : (displayStatus === 'resume' ? 'Resume Assessment' : 'Start Assessment')}
      </button> : <div className="student-assessment-explanation"><StatusIcon size={17} aria-hidden="true" /><span>{explanation}{isIncomplete && card.exitType === 'EXIT' && <small>You chose to exit this assessment.</small>}{isIncomplete && card.exitType === 'LOGOUT' && <small>The assessment ended when you logged out.</small>}</span></div>}
    </div>
  </article>;
}

export function StudentDashboardList({ list, groups, pendingStartAssignmentId, onStart, onRetry, animateCards, isRefreshing }: Props) {
  return <div className="student-dashboard-content" data-animate-cards={animateCards || undefined}>
    <div className="student-dashboard-intro"><h1><CalendarDays aria-hidden="true" />Your assessments</h1><p>Assessments assigned to you. Each attempt must be completed in one session.</p></div>
    {list.status === 'loading' ? <div role="status" aria-label="Loading assessments" className="student-dashboard-loading">
      <span className="student-dashboard-sr-only">Loading assessments…</span>
      {[0, 1, 2, 3].map((item) => <div key={item} className="student-dashboard-skeleton" aria-hidden="true"><span/><span/><span/><span/></div>)}
    </div> : list.status === 'error' ? <div className="student-dashboard-state student-dashboard-error sd-assessment-error" role="alert">
      <div className="sd-assessment-error-copy"><AlertOctagon aria-hidden="true" /><div><h3>Unable to load assessments</h3><p>We couldn't load your assessments. Check your connection and try again.</p></div></div>
      <button type="button" onClick={onRetry} className="sd-assessment-error-retry"><RefreshCw aria-hidden="true" />Retry</button>
    </div> : list.status === 'success' && list.tests.length === 0 ? <div className="student-dashboard-state student-dashboard-empty">
      <img src={emptyArt} width="1774" height="887" loading="lazy" decoding="async" alt="" aria-hidden="true" />
      <div><h3>You're all caught up!</h3><p>No assessments are assigned right now.</p></div>
    </div> : sections.map(({ key, title }) => {
      const cards = groups?.[key] || [];
      return cards.length > 0 && <section key={key} className="student-assessment-section" aria-labelledby={`student-assessments-${key}`}>
        <h2 id={`student-assessments-${key}`}>{title}</h2>
        <div className="student-assessment-grid">{cards.map((card) => <AssessmentCard key={card.assignmentId || card._id || card.id} card={card} pendingStartAssignmentId={pendingStartAssignmentId} onStart={onStart} isRefreshing={isRefreshing} />)}</div>
      </section>;
    })}
  </div>;
}
