import { memo, useReducer, useRef, useState } from 'react';
import { ArrowRight, Lightbulb, Sparkles, AlertOctagon, RefreshCw } from 'lucide-react';
import { StudentDashboardList } from './StudentDashboardList.tsx';
import type { StudentAssignmentView } from '../types.ts';
import type { AssessmentGroup } from '../utils/studentDashboardPresentation.ts';
const welcomeArt = new URL('../assets/images/dashboard/dashboard-welcome.webp', import.meta.url).href;
const octopusArt = new URL('../assets/images/dashboard/fact-octopus.webp', import.meta.url).href;
const butterflyArt = new URL('../assets/images/dashboard/fact-butterfly.webp', import.meta.url).href;

type ListState = { status: 'loading' | 'error' } | { status: 'success'; tests: StudentAssignmentView[] };
type DisplayState = { list: ListState; groups: Record<AssessmentGroup, StudentAssignmentView[]> | null };
export function selectDashboardDisplay(current: DisplayState, previous: DisplayState | null): DisplayState {
  return current.list.status === 'success' ? current : previous ?? current;
}
type Props = {
  name: string;
  list: ListState;
  groups: Record<AssessmentGroup, StudentAssignmentView[]> | null;
  pendingStartAssignmentId: string | null;
  onStart: (assignmentId: string) => void;
  onRetry: () => void;
  animateCards: boolean;
};

export const puzzles = [
  { prompt: 'Find the missing number', pattern: '2, 4, 8, 16, ?', options: ['20', '24', '32', '36'], answer: '32', explanation: 'Each number is double the previous number.' },
  { prompt: 'Find the missing shape', pattern: 'Blue, yellow, blue, yellow, blue, ?', options: ['Red', 'Yellow', 'Blue', 'Green'], answer: 'Yellow', explanation: 'Blue and yellow repeat alternately.' },
] as const;

export const facts = [
  { text: 'Octopuses have three hearts.', image: octopusArt, alt: 'Purple octopus illustration' },
  { text: 'Butterflies taste with their feet.', image: butterflyArt, alt: 'Butterfly illustration' },
] as const;

export type PuzzleState = { index: number; selection: string | null };
export function puzzleReducer(state: PuzzleState, action: { type: 'select'; answer: string } | { type: 'retry' } | { type: 'next' }): PuzzleState {
  if (action.type === 'next') return { index: (state.index + 1) % puzzles.length, selection: null };
  if (action.type === 'retry') return { ...state, selection: null };
  if (state.selection === puzzles[state.index].answer) return state;
  return { ...state, selection: action.answer };
}

const MiniPuzzle = memo(function MiniPuzzle() {
  const [{ index, selection }, dispatch] = useReducer(puzzleReducer, { index: 0, selection: null });
  const puzzle = puzzles[index];
  const correct = selection === puzzle.answer;
  const incorrect = selection !== null && !correct;
  return <article className="sd-home-card sd-puzzle" aria-labelledby="sd-puzzle-title">
    <div className="sd-card-heading"><span className="sd-card-icon" aria-hidden="true">🧠</span><div><h3 id="sd-puzzle-title">Brain Teaser</h3><p>Challenge your mind</p></div><span className="sd-card-count">{index + 1} of 2</span></div>
    <div className="sd-puzzle-prompt"><span>{puzzle.prompt}</span>{index === 0 ? <strong>{puzzle.pattern}</strong> : <strong className="sd-shape-pattern" role="img" aria-label="Blue circle, yellow circle, blue circle, yellow circle, blue circle, missing circle"><i className="blue"/><i className="yellow"/><i className="blue"/><i className="yellow"/><i className="blue"/><span>?</span></strong>}</div>
    <div className="sd-puzzle-options" aria-label="Answer options">{puzzle.options.map((option) => <button key={option} type="button" onClick={() => dispatch({ type: 'select', answer: option })} disabled={correct} className={selection === option ? (correct ? 'is-correct' : 'is-incorrect') : ''} aria-pressed={selection === option}>{option}</button>)}</div>
    <div className="sd-puzzle-feedback" role="status" aria-live="polite">{correct ? `Great job! ${puzzle.explanation}` : incorrect ? 'Not quite. Try again!' : '\u00a0'}</div>
    <div className="sd-card-action">{incorrect ? <button type="button" className="sd-gradient-button" onClick={() => dispatch({ type: 'retry' })}>Try again</button> : <button type="button" className="sd-gradient-button" onClick={() => dispatch({ type: 'next' })}>Next puzzle <ArrowRight size={18} aria-hidden="true" /></button>}</div>
  </article>;
});

const DidYouKnow = memo(function DidYouKnow() {
  const [index, setIndex] = useState(0);
  const fact = facts[index];
  return <article className="sd-home-card sd-fact" aria-labelledby="sd-fact-title">
    <div className="sd-card-heading"><span className="sd-card-icon sd-fact-icon" aria-hidden="true"><Lightbulb size={25} /></span><div><h3 id="sd-fact-title">Did you know?</h3><p>Something new to learn</p></div><span className="sd-card-count">{index + 1} of 2</span></div>
    <div className="sd-fact-body"><img src={fact.image} width="1536" height="1024" loading="lazy" decoding="async" alt={fact.alt} /><p>{fact.text}</p></div>
    <div className="sd-card-action"><button type="button" className="sd-gradient-button sd-fact-button" onClick={() => setIndex((current) => (current + 1) % facts.length)}>Discover more <ArrowRight size={18} aria-hidden="true" /></button></div>
  </article>;
});

export function StudentDashboardHome({ name, list, groups, pendingStartAssignmentId, onStart, onRetry, animateCards }: Props) {
  const previousSuccess = useRef<DisplayState | null>(null);
  const current = { list, groups };
  const display = selectDashboardDisplay(current, previousSuccess.current);
  if (list.status === 'success') previousSuccess.current = current;
  const empty = display.list.status === 'success' && display.list.tests.length === 0;
  return <div className="sd-home">
    <section className="sd-welcome" aria-label="Welcome"><div className="sd-welcome-copy"><span>Your learning space</span><h1>Hey, {name}! <span aria-hidden="true">👋</span></h1><h2>Think. Explore. Discover.</h2><p>A little curiosity can lead to big discoveries.</p></div><img src={welcomeArt} width="1774" height="887" decoding="async" fetchPriority="high" alt="" aria-hidden="true" /></section>
    {list.status === 'error' && previousSuccess.current && <div className="sd-refresh-error sd-assessment-error" role="alert"><div className="sd-assessment-error-copy"><AlertOctagon aria-hidden="true" /><div><h3>Unable to refresh assessments</h3><p>We're showing your last loaded assessments. Check your connection and try again.</p></div></div><button type="button" className="sd-assessment-error-retry" onClick={onRetry}><RefreshCw aria-hidden="true" />Retry</button></div>}
    <StudentDashboardList list={display.list} groups={display.groups} pendingStartAssignmentId={pendingStartAssignmentId} onStart={onStart} onRetry={onRetry} animateCards={animateCards} isRefreshing={list.status !== 'success'} />
    <div className="sd-enrichment" hidden={!empty}><h2><Sparkles aria-hidden="true" />Explore &amp; discover</h2><div className="sd-enrichment-grid"><MiniPuzzle /><DidYouKnow /></div></div>
  </div>;
}
