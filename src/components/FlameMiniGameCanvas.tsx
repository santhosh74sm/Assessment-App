import { useEffect, useRef, useState, useCallback } from 'react';
import { Check, ArrowUp, ArrowDown, GripVertical, Maximize2, X, Image as ImageIcon } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

export function containDialogFocus(dialog: HTMLElement, event: KeyboardEvent) {
  if (event.key !== 'Tab') return;
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
    'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  ));
  if (focusable.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!focusable.includes(document.activeElement as HTMLElement)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function inertOutsideDialog(dialog: HTMLElement) {
  const changed: Array<{ element: HTMLElement; wasInert: boolean }> = [];
  for (let node: HTMLElement | null = dialog; node?.parentElement; node = node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling !== node && sibling instanceof HTMLElement) {
        changed.push({ element: sibling, wasInert: sibling.inert });
        sibling.inert = true;
      }
    }
  }
  return () => changed.forEach(({ element, wasInert }) => { element.inert = wasInert; });
}

interface RankingStatementItem {
  id: string;
  text: string;
  originalIndex: number;
}

interface FlameMiniGameProps {
  content: string;
  points?: number | null;
  timeRemaining?: number;
  options?: string[];
  answerType?: 'single' | 'multiple';
  isRanking?: boolean;
  isRankingQuestion?: boolean;
  questionType?: string;
  images?: QuestionImage[];
  imageLayout?: 'single_top' | 'comparison' | 'options_grid' | 'auto';
  defaultInput?: boolean;
  onAnswerSubmit: (answer: StudentAnswerValue) => void;
  selectedAnswer: StudentAnswerValue;
  disabled: boolean;
}

export function FlameMiniGameCanvas({
  content,
  options = [],
  answerType = 'single',
  isRanking = false,
  isRankingQuestion = false,
  questionType,
  images = [],
  imageLayout = 'auto',
  defaultInput = true,
  onAnswerSubmit,
  selectedAnswer,
  disabled,
}: FlameMiniGameProps) {
  let isDark = true;
  try {
    const { effectiveTheme } = useTheme();
    isDark = effectiveTheme === 'dark';
  } catch {
    isDark = typeof document !== 'undefined' ? !document.documentElement.classList.contains('light') : true;
  }

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const isRankingMode = Boolean(
    isRanking ||
    isRankingQuestion ||
    String(questionType || '').toLowerCase() === 'ranking'
  );

  // Zoom / Lightbox modal state for pictorial questions
  const [activeZoomImage, setActiveZoomImage] = useState<QuestionImage | null>(null);
  const zoomDialogRef = useRef<HTMLDivElement | null>(null);
  const zoomCloseRef = useRef<HTMLButtonElement | null>(null);
  const zoomTriggerRef = useRef<HTMLButtonElement | null>(null);
  const openZoomImage = (image: QuestionImage, trigger: HTMLButtonElement) => {
    zoomTriggerRef.current = trigger;
    setActiveZoomImage(image);
  };

  useEffect(() => {
    if (!activeZoomImage) return;
    const dialog = zoomDialogRef.current;
    if (!dialog) return;
    const restoreBackground = inertOutsideDialog(dialog);
    zoomCloseRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setActiveZoomImage(null);
      } else {
        containDialogFocus(dialog, e);
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      restoreBackground();
      if (zoomTriggerRef.current?.isConnected) zoomTriggerRef.current.focus();
    };
  }, [activeZoomImage]);

  // Ranking question statements state
  const getInitialRankingItems = useCallback((): RankingStatementItem[] => {
    if (Array.isArray(selectedAnswer) && selectedAnswer.length > 0) {
      return selectedAnswer.map((item: string | Record<string, unknown>, idx: number) => {
        if (typeof item === 'object' && item !== null) {
          const text = String(item.text || item.content || item.name || `Item ${idx + 1}`);
          const origIdx = options.findIndex((opt) => opt === text);
          return {
            id: String(item.id || `stmt-${origIdx >= 0 ? origIdx : idx}`),
            text,
            originalIndex: origIdx >= 0 ? origIdx : (typeof item.originalIndex === 'number' ? item.originalIndex : idx),
          };
        }
        const textStr = String(item);
        const origIdx = options.findIndex((opt) => opt === textStr);
        return {
          id: `stmt-${origIdx >= 0 ? origIdx : idx}`,
          text: textStr,
          originalIndex: origIdx >= 0 ? origIdx : idx,
        };
      });
    }

    return (options || []).map((opt, idx) => ({
      id: `stmt-${idx}`,
      text: opt,
      originalIndex: idx,
    }));
  }, [options, selectedAnswer]);

  const [rankingItems, setRankingItems] = useState<RankingStatementItem[]>(getInitialRankingItems);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  // Sync ranking items when question content or options change
  useEffect(() => {
    if (isRankingMode) {
      const items = getInitialRankingItems();
      setRankingItems(items);
      // If student hasn't yet submitted an answer, send the initial ranking representation
      if (!selectedAnswer || (Array.isArray(selectedAnswer) && selectedAnswer.length === 0)) {
        const payload = items.map((it, idx) => ({
          id: it.id,
          text: it.text,
          rank: idx + 1,
        }));
        onAnswerSubmit(payload);
      }
    }
  }, [content, isRankingMode, options, getInitialRankingItems]);

  const moveRankingItem = (fromIndex: number, toIndex: number) => {
    if (disabled || toIndex < 0 || toIndex >= rankingItems.length) return;
    const updated = [...rankingItems];
    const [moved] = updated.splice(fromIndex, 1);
    updated.splice(toIndex, 0, moved);
    setRankingItems(updated);

    const payload = updated.map((it, idx) => ({
      id: it.id,
      text: it.text,
      rank: idx + 1,
    }));
    onAnswerSubmit(payload);
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    if (disabled) return;
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(index));
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = (e: React.DragEvent, targetIndex: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === targetIndex) return;
    moveRankingItem(draggedIndex, targetIndex);
    setDraggedIndex(null);
  };

  // Cache the decorative grid; only particles need drawing on animation frames.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const gridCanvas = document.createElement('canvas');
    const gridCtx = gridCanvas.getContext('2d');
    if (!gridCtx) return;

    const mediaQuery =
      typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    let isReduced = mediaQuery ? mediaQuery.matches : false;
    let animationFrameId: number | null = null;
    let animationGeneration = 0;
    let pixelRatio = 1;
    let particles: { x: number; y: number; size: number; speedX: number; speedY: number; opacity: number }[] = [];

    const drawGrid = () => {
      gridCtx.clearRect(0, 0, gridCanvas.width, gridCanvas.height);
      gridCtx.strokeStyle = isDark ? 'rgba(185, 154, 232, 0.08)' : 'rgba(89, 53, 141, 0.07)';
      gridCtx.lineWidth = pixelRatio;
      const step = 40 * pixelRatio;
      for (let x = 0; x < canvas.width; x += step) {
        gridCtx.beginPath();
        gridCtx.moveTo(x, 0);
        gridCtx.lineTo(x, canvas.height);
        gridCtx.stroke();
      }
      for (let y = 0; y < canvas.height; y += step) {
        gridCtx.beginPath();
        gridCtx.moveTo(0, y);
        gridCtx.lineTo(canvas.width, y);
        gridCtx.stroke();
      }
    };

    const renderStaticGrid = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(gridCanvas, 0, 0);
    };

    const initParticles = () => {
      particles = [];
      for (let i = 0; i < 24; i++) {
        particles.push({
          x: Math.random() * canvas.width,
          y: Math.random() * canvas.height,
          size: (Math.random() * 2 + 1) * pixelRatio,
          speedX: (Math.random() - 0.5) * 0.4 * pixelRatio,
          speedY: (Math.random() - 0.5) * 0.4 * pixelRatio,
          opacity: Math.random() * 0.25 + 0.1,
        });
      }
    };

    const renderAnimated = () => {
      if (isReduced || document.hidden) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(gridCanvas, 0, 0);

      // Draw subtle focus particles
      particles.forEach((p) => {
        p.x += p.speedX;
        p.y += p.speedY;

        if (p.x < 0) p.x = canvas.width;
        if (p.x > canvas.width) p.x = 0;
        if (p.y < 0) p.y = canvas.height;
        if (p.y > canvas.height) p.y = 0;

        ctx.fillStyle = isDark ? `rgba(185, 154, 232, ${p.opacity})` : `rgba(89, 53, 141, ${p.opacity})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      });

      const generation = animationGeneration;
      animationFrameId = requestAnimationFrame(() => {
        if (generation !== animationGeneration) return;
        animationFrameId = null;
        renderAnimated();
      });
    };

    const stopAnimation = () => {
      animationGeneration++;
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
    };

    const updateRenderMode = () => {
      stopAnimation();
      if (document.hidden) return;
      if (isReduced) {
        renderStaticGrid();
      } else {
        if (particles.length === 0) initParticles();
        renderAnimated();
      }
    };

    const resizeCanvas = () => {
      const bounds = canvas.getBoundingClientRect();
      pixelRatio = Math.max(1, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round((bounds.width || canvas.clientWidth || 800) * pixelRatio));
      const height = Math.max(1, Math.round((bounds.height || canvas.clientHeight || 320) * pixelRatio));
      if (canvas.width === width && canvas.height === height && gridCanvas.width === width && gridCanvas.height === height) return;
      canvas.width = gridCanvas.width = width;
      canvas.height = gridCanvas.height = height;
      drawGrid();
      particles = [];
    };

    resizeCanvas();
    updateRenderMode();

    const handleMotionPreferenceChange = (e: MediaQueryListEvent) => {
      isReduced = e.matches;
      updateRenderMode();
    };
    const handleVisibilityChange = () => updateRenderMode();
    const handleResize = () => {
      resizeCanvas();
      updateRenderMode();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('resize', handleResize);
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(canvas);

    if (mediaQuery) {
      if (mediaQuery.addEventListener) {
        mediaQuery.addEventListener('change', handleMotionPreferenceChange);
      } else if (mediaQuery.addListener) {
        mediaQuery.addListener(handleMotionPreferenceChange);
      }
    }

    return () => {
      stopAnimation();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
      if (mediaQuery) {
        if (mediaQuery.removeEventListener) {
          mediaQuery.removeEventListener('change', handleMotionPreferenceChange);
        } else if (mediaQuery.removeListener) {
          mediaQuery.removeListener(handleMotionPreferenceChange);
        }
      }
    };
  }, [isDark]);

  const handleOptionClick = (opt: string) => {
    if (disabled) return;
    onAnswerSubmit(opt);
  };

  const handleMultipleOptionToggle = (opt: string) => {
    if (disabled) return;
    const currentList: string[] = Array.isArray(selectedAnswer)
      ? selectedAnswer.filter((item): item is string => typeof item === 'string')
      : typeof selectedAnswer === 'string' && selectedAnswer
      ? [selectedAnswer]
      : [];
    const index = currentList.indexOf(opt);
    let updated: string[];
    if (index > -1) {
      updated = currentList.filter((item) => item !== opt);
    } else {
      updated = [...currentList, opt];
    }
    onAnswerSubmit(updated);
  };

  const isMultiple = answerType === 'multiple';
  const selectedList: string[] = Array.isArray(selectedAnswer)
    ? selectedAnswer.filter((item): item is string => typeof item === 'string')
    : typeof selectedAnswer === 'string' && selectedAnswer
    ? [selectedAnswer]
    : [];

  const renderPromptImages = () => {
    const promptImages = (images || [])
      .filter((img) => img.role !== 'option' && img.optionIndex == null)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    if (promptImages.length === 0) return null;

    const isComparison =
      (!isRankingMode && (
        imageLayout === 'comparison' ||
        (imageLayout === 'auto' && promptImages.length === 2)
      )) || (
        isRankingMode && promptImages.length === 2
      );

    const isSingleHero =
      imageLayout === 'single_top' ||
      (imageLayout === 'auto' && promptImages.length === 1);

    return (
      <div className={`my-4 ${isRankingMode ? 'max-w-3xl' : 'max-w-4xl'} mx-auto`}>
        {isComparison ? (
          /* 2-Column Comparison Layout (Picture A & Picture B) */
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {promptImages.map((img, idx) => {
              const defaultLabel = idx === 0 ? 'Picture A' : (idx === 1 ? 'Picture B' : `Picture ${String.fromCharCode(65 + idx)}`);
              const displayLabel = img.label || defaultLabel;
              return (
                <div
                  key={img.id || idx}
                  className="flex flex-col h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs hover:border-indigo-400 dark:hover:border-indigo-500/60 transition-colors student-assessment-image-card"
                >
                  <div className="flex items-center justify-between px-3.5 py-2 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200">
                    <span className="flex items-center gap-1.5 font-mono text-indigo-600 dark:text-indigo-400 font-bold truncate">
                      <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                      {displayLabel}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => openZoomImage(img, e.currentTarget)}
                      aria-label={`Enlarge ${displayLabel}`}
                      className="min-w-11 min-h-11 inline-flex items-center justify-center rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer"
                      title="Click to enlarge"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    aria-label={`Enlarge ${displayLabel}`}
                    onClick={(e) => openZoomImage(img, e.currentTarget)}
                    className="flex-1 w-full p-3 bg-slate-100/60 dark:bg-slate-950/40 flex items-center justify-center cursor-pointer min-h-[180px] max-h-[300px] overflow-hidden group focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"
                  >
                    <img
                      src={img.url}
                      alt={displayLabel}
                      className="max-h-[260px] w-auto max-w-full object-contain rounded-md transition-transform duration-200 group-hover:scale-[1.02]"
                      loading="lazy"
                    />
                  </button>
                  {img.caption && (
                    <div className="px-3.5 py-2 text-xs text-slate-600 dark:text-slate-400 bg-white dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800">
                      {img.caption}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : isSingleHero ? (
          /* Single Main Illustration Layout */
            <div className="max-w-2xl mx-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs student-assessment-image-card">
            {promptImages[0].label && (
              <div className="flex items-center justify-between px-4 py-2 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200">
                <span className="flex items-center gap-1.5 font-mono text-indigo-600 dark:text-indigo-400 font-bold">
                  <ImageIcon className="w-3.5 h-3.5" />
                  {promptImages[0].label}
                </span>
                <button
                  type="button"
                  onClick={(e) => openZoomImage(promptImages[0], e.currentTarget)}
                  aria-label={`Enlarge ${promptImages[0].label}`}
                  className="min-w-11 min-h-11 inline-flex items-center justify-center rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer"
                  title="Click to enlarge"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <button
              type="button"
              aria-label={`Enlarge ${promptImages[0].label || 'illustration'}`}
              onClick={(e) => openZoomImage(promptImages[0], e.currentTarget)}
              className="w-full p-4 bg-slate-100/60 dark:bg-slate-950/40 flex items-center justify-center cursor-pointer min-h-[200px] max-h-[360px] overflow-hidden group relative focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"
            >
              <img
                src={promptImages[0].url}
                alt={promptImages[0].label || 'Illustration'}
                className="max-h-[320px] w-auto max-w-full object-contain rounded-md transition-transform duration-200 group-hover:scale-[1.01]"
                loading="lazy"
              />
              <div className="absolute bottom-2 right-2 px-2 py-1 rounded bg-black/60 text-white text-[11px] font-medium opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1 pointer-events-none">
                <Maximize2 className="w-3 h-3" />
                <span>Click to enlarge</span>
              </div>
            </button>
            {promptImages[0].caption && (
              <div className="px-4 py-2 text-xs text-slate-600 dark:text-slate-400 bg-white dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 text-center">
                {promptImages[0].caption}
              </div>
            )}
          </div>
        ) : (
          /* Multi-Image Grid Layout (3+ Images, or 2x2 for Ranking) */
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${isRankingMode ? '' : 'lg:grid-cols-3'} gap-3 sm:gap-4`}>
            {promptImages.map((img, idx) => {
              const defaultLabel = isRankingMode ? `Picture ${String.fromCharCode(65 + idx)}` : `Figure ${idx + 1}`;
              const displayLabel = img.label || defaultLabel;
              return (
                <div
                  key={img.id || idx}
                  className="flex flex-col h-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs hover:border-indigo-400 dark:hover:border-indigo-500/60 transition-colors student-assessment-image-card"
                >
                  <div className="flex items-center justify-between px-3.5 py-2 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200">
                    <span className="flex items-center gap-1.5 font-mono text-indigo-600 dark:text-indigo-400 font-bold truncate">
                      <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                      {displayLabel}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => openZoomImage(img, e.currentTarget)}
                      aria-label={`Enlarge ${displayLabel}`}
                      className="min-w-11 min-h-11 inline-flex items-center justify-center rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer"
                      title="Click to enlarge"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    aria-label={`Enlarge ${displayLabel}`}
                    onClick={(e) => openZoomImage(img, e.currentTarget)}
                    className={`w-full flex-1 ${isRankingMode ? 'p-3 min-h-[160px] sm:min-h-[180px] max-h-[240px]' : 'p-2 min-h-[140px] max-h-[200px]'} bg-slate-100/60 dark:bg-slate-950/40 flex items-center justify-center cursor-pointer overflow-hidden group focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500`}
                  >
                    <img
                      src={img.url}
                      alt={displayLabel}
                      className={`${isRankingMode ? 'max-h-[210px]' : 'max-h-[180px]'} w-auto max-w-full object-contain rounded transition-transform duration-200 group-hover:scale-[1.02]`}
                      loading="lazy"
                    />
                  </button>
                  {img.caption && (
                    <div className="px-3.5 py-2 text-[11px] sm:text-xs text-slate-600 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
                      {img.caption}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="relative w-full rounded-2xl overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm p-5 sm:p-7 text-slate-900 dark:text-white student-assessment-question">
      {/* Background Animated Canvas (Subtle focus field) */}
      <canvas
        ref={canvasRef}
        width={800}
        height={320}
        className="absolute inset-0 w-full h-full pointer-events-none opacity-40"
      />

      {/* Header bar inside puzzle arena */}
      <div className="relative z-10 flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80 pb-3 mb-5 student-assessment-question-meta">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
          <span className="font-semibold text-indigo-600 dark:text-indigo-400">Question</span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>
            {isRankingMode
              ? 'Ranking Challenge (Order by Priority)'
              : options.length === 0
              ? 'Written Answer'
              : answerType === 'multiple'
              ? 'Multiple Selection'
              : 'Single Choice'}
          </span>
        </div>
      </div>

      {/* Main Interactive Gameplay Area */}
      <div className="relative z-10 min-h-[220px] flex flex-col justify-center">
        {isRankingMode ? (
          /* Ranking / Priority Ordering Question */
          <div className="space-y-5">
            <div className="text-center py-1">
              <h3 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white mb-2 leading-relaxed text-balance student-assessment-question-title">
                {content}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                Use drag-and-drop or the Up/Down buttons to adjust the order. Use Tab, then Enter or Space to move a statement.
              </p>
            </div>

            {/* Pictorial Prompt Illustrations for Ranking Question */}
            {renderPromptImages()}

            <div
              role="list"
              aria-label="Statements to rank"
              className="space-y-2.5 max-w-2xl mx-auto w-full"
            >
              {rankingItems.map((item, idx) => {
                const rankNum = idx + 1;
                const isFirst = idx === 0;
                const isLast = idx === rankingItems.length - 1;
                const isDragged = draggedIndex === idx;

                return (
                  <div
                    key={item.id}
                    role="listitem"
                    draggable={!disabled}
                    onDragStart={(e) => handleDragStart(e, idx)}
                    onDragOver={handleDragOver}
                    onDrop={(e) => handleDrop(e, idx)}
                    className={`flex flex-wrap sm:flex-nowrap items-center gap-2.5 sm:gap-3.5 p-3 sm:p-3.5 rounded-xl border transition-colors min-w-0 student-assessment-rank-item ${
                      isDragged
                        ? 'opacity-40 border-dashed border-indigo-400 bg-indigo-50/50 dark:bg-indigo-950/30'
                        : 'bg-white dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 hover:border-indigo-300 dark:hover:border-indigo-600/60 shadow-2xs'
                    }`}
                  >
                    {/* Drag Handle */}
                    <div
                      title="Drag to reorder"
                      className="hidden sm:block cursor-grab active:cursor-grabbing p-1 text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300 select-none touch-none shrink-0"
                    >
                      <GripVertical className="w-4 h-4" />
                    </div>

                    {/* Rank Badge */}
                    <div
                      className={`px-2.5 py-1 rounded-md text-xs font-bold font-mono shrink-0 flex items-center justify-center border student-assessment-rank-badge ${
                        rankNum === 1
                          ? 'bg-amber-500 text-white border-amber-600 shadow-2xs'
                          : rankNum === 2
                          ? 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600'
                          : rankNum === 3
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <span>Rank {rankNum}</span>
                    </div>

                    {/* Statement Content */}
                    <span className="text-sm sm:text-base font-medium text-slate-900 dark:text-slate-100 flex-1 min-w-[7rem] break-words">
                      {item.text}
                    </span>

                    {/* Up / Down Controls (Accessible & Mobile Friendly) */}
                    <div className="flex items-center justify-end gap-2 w-full sm:w-auto shrink-0">
                      <button
                        type="button"
                        onClick={() => moveRankingItem(idx, idx - 1)}
                        disabled={disabled || isFirst}
                        aria-label={`Move ${item.text} up from rank ${rankNum}`}
                        title="Move up"
                        className="min-w-11 min-h-11 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer student-assessment-rank-control"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveRankingItem(idx, idx + 1)}
                        disabled={disabled || isLast}
                        aria-label={`Move ${item.text} down from rank ${rankNum}`}
                        title="Move down"
                        className="min-w-11 min-h-11 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer student-assessment-rank-control"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* Multiple Choice, Pictorial Questions, or Text Answer */
          <div className="space-y-6">
            <div className="text-center py-1">
              <h3 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white mb-2 leading-relaxed text-balance student-assessment-question-title">
                {content}
              </h3>
            </div>

            {/* Pictorial Prompt Illustrations (Single Hero, Comparison A/B, or Multi-Image Grid) */}
            {renderPromptImages()}

            {/* Answer Options (with optional per-option illustrations) */}
            {options && options.length > 0 ? (
              <div className="space-y-4 max-w-2xl mx-auto">
                {isMultiple && (
                  <div className="flex items-center justify-center">
                    <span className="text-xs font-semibold text-indigo-700 dark:text-indigo-400">
                      Select all choices that apply
                    </span>
                  </div>
                )}
                <div
                  role={isMultiple ? 'group' : 'radiogroup'}
                  aria-label={isMultiple ? 'Answer choices - multiple selection' : 'Answer choices - single choice'}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4"
                >
                  {options.map((opt, idx) => {
                    const isSelected = isMultiple ? selectedList.includes(opt) : selectedAnswer === opt;
                    const optLetter = String.fromCharCode(65 + idx);

                    // Check for an option-specific image (e.g. Option A, Option B, Picture A, or optionIndex matching idx)
                    const optionImages = (images || []).filter(
                      (img) => img.role === 'option' || img.optionIndex != null
                    );
                    const optImg = optionImages.find(
                      (img) =>
                        img.optionIndex === idx ||
                        (img.label &&
                          (img.label.trim().toLowerCase() === `option ${optLetter.toLowerCase()}` ||
                            img.label.trim().toLowerCase() === `picture ${optLetter.toLowerCase()}` ||
                            img.label.trim().toLowerCase() === optLetter.toLowerCase()))
                    );

                    return (
                      <div key={idx} className="relative min-w-0">
                        <button
                          type="button"
                          role={isMultiple ? 'checkbox' : 'radio'}
                          aria-checked={isSelected}
                          onClick={() => (isMultiple ? handleMultipleOptionToggle(opt) : handleOptionClick(opt))}
                          disabled={disabled}
                          className={`relative w-full h-full flex flex-col items-start gap-2.5 p-3.5 sm:p-4 rounded-xl border text-left font-medium transition-all cursor-pointer shadow-xs min-w-0 focus-visible:ring-2 focus-visible:ring-indigo-500 student-assessment-option ${
                          isSelected
                            ? 'bg-indigo-600 dark:bg-indigo-600 border-indigo-600 text-white selected-answer-option ring-2 ring-indigo-500/20'
                            : 'bg-white hover:bg-slate-50 dark:bg-slate-800/80 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700 hover:border-indigo-400 text-slate-900 dark:text-slate-100 unselected-answer-option'
                        }`}
                        >
                        {/* Option Picture if present */}
                        {optImg && (
                          <div className="w-full h-32 rounded-lg bg-slate-100 dark:bg-slate-900/60 p-1.5 flex items-center justify-center overflow-hidden border border-slate-200/60 dark:border-slate-700/60 relative group">
                            <img
                              src={optImg.url}
                              alt={`Option ${optLetter}`}
                              className="max-h-full max-w-full object-contain rounded"
                              loading="lazy"
                            />
                          </div>
                        )}

                        <div className="flex items-center gap-3 w-full">
                          {isMultiple && (
                            <div
                              aria-hidden="true"
                              className={`w-5 h-5 rounded flex items-center justify-center text-xs font-bold shrink-0 transition-all border ${
                                isSelected
                                  ? 'bg-white text-indigo-700 border-white shadow-xs'
                                  : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-slate-400'
                              }`}
                            >
                              {isSelected ? <Check className="w-3.5 h-3.5 text-indigo-700 stroke-[3]" /> : null}
                            </div>
                          )}
                          <span
                            aria-hidden="true"
                            className={`w-7 h-7 rounded-md flex items-center justify-center text-xs font-bold shrink-0 font-mono transition-colors ${
                              isSelected
                                ? 'bg-white text-indigo-700 font-bold shadow-xs'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            {optLetter}
                          </span>
                          <span
                            className={`text-sm sm:text-base flex-1 min-w-0 break-words student-assessment-option-label ${
                              isSelected
                                ? 'font-bold text-white'
                                : 'font-medium text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            {opt}
                          </span>
                        </div>
                        </button>
                        {optImg && (
                          <button
                            type="button"
                            onClick={(e) => openZoomImage(optImg, e.currentTarget)}
                            aria-label={`Enlarge option ${optLetter} image`}
                            className="absolute top-5 right-5 min-w-11 min-h-11 flex items-center justify-center rounded bg-black/60 text-white hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer"
                          >
                            <Maximize2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : defaultInput !== false ? (
              <div className="max-w-md mx-auto">
                <label htmlFor="student-text-answer" className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-2">
                  Your Answer
                </label>
                <input
                  id="student-text-answer"
                  type="text"
                  placeholder="Type your answer here..."
                  value={typeof selectedAnswer === 'string' || typeof selectedAnswer === 'number' ? selectedAnswer : ''}
                  onChange={(e) => onAnswerSubmit(e.target.value)}
                  disabled={disabled}
                  className="w-full px-4 py-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-indigo-600 dark:focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 shadow-xs student-assessment-text-input"
                />
              </div>
            ) : null}
          </div>
        )}

        {/* Lightbox Modal for Enlargeable Images */}
        {activeZoomImage && (
          <div
            ref={zoomDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Image preview: ${activeZoomImage.label || 'Illustration'}`}
            tabIndex={-1}
            className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4 student-assessment-zoom-dialog"
            onClick={() => setActiveZoomImage(null)}
          >
            <div
              className="relative max-w-4xl max-h-[90vh] bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col items-center gap-3 overflow-hidden student-assessment-zoom-panel"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between w-full border-b border-slate-100 dark:border-slate-800 pb-3">
                <span className="font-semibold text-sm sm:text-base text-slate-900 dark:text-white flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  {activeZoomImage.label || 'Illustration View'}
                </span>
                <button
                  ref={zoomCloseRef}
                  type="button"
                  onClick={() => setActiveZoomImage(null)}
                  aria-label="Close image preview"
                  className="min-w-11 min-h-11 flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors cursor-pointer"
                  title="Close (Esc)"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex items-center justify-center max-h-[70vh] overflow-auto w-full p-2">
                <img
                  src={activeZoomImage.url}
                  alt={activeZoomImage.label || 'Enlarged Illustration'}
                  className="max-h-[68vh] w-auto max-w-full object-contain rounded-lg shadow-sm"
                />
              </div>

              {activeZoomImage.caption && (
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 text-center mt-1">
                  {activeZoomImage.caption}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
import type { QuestionImage, StudentAnswerValue } from '../../shared/types/index.ts';
