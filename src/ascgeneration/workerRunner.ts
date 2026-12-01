import {
  generateAscTimetableProgressive,
  type AscGenerationProgress,
  type AscGenerationResult,
} from './solver.ts';
import type { SolverWorkerOutboundMessage } from './solverWorker.ts';
import type {
  LessonCard,
  ScheduledItem,
  SchoolClass,
  Subject,
  TahapPeriodConfig,
  Teacher,
} from '../types/timetable';

export interface AscWorkerRunHandle {
  promise: Promise<{
    items: ScheduledItem[];
    progress: AscGenerationProgress | null;
    stopped: boolean;
  }>;
  stop: () => void;
  terminate: () => void;
}

/**
 * Runs the progressive timetable solver inside a dedicated Web Worker so the browser main thread
 * NEVER freezes ("Page Unresponsive"), streaming real-time sub-attempt progress updates to the UI.
 * Falls back gracefully to main-thread execution if Web Workers are unavailable.
 */
export function runAscTimetableInWorker(
  lessonCards: LessonCard[],
  teachers: Teacher[],
  classes: SchoolClass[],
  subjects: Subject[],
  tahapConfigs: TahapPeriodConfig[],
  options: {
    repeatUntilComplete?: boolean;
    maxAttempts?: number;
    baseSeed?: number;
    onProgress?: (progress: AscGenerationProgress) => void;
    onBestItems?: (items: ScheduledItem[]) => void;
  } = {}
): AscWorkerRunHandle {
  let latestBestItems: ScheduledItem[] = [];
  let latestProgress: AscGenerationProgress | null = null;
  let fallbackAbort = false;
  let worker: Worker | null = null;
  let settled = false;
  let stopTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveOuter:
    | ((val: {
        items: ScheduledItem[];
        progress: AscGenerationProgress | null;
        stopped: boolean;
      }) => void)
    | null = null;

  const cleanup = () => {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (worker) {
      worker.terminate();
      worker = null;
    }
  };

  const finish = (
    items: ScheduledItem[],
    progress: AscGenerationProgress | null,
    stopped: boolean
  ) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolveOuter?.({ items, progress, stopped });
  };

  const promise = new Promise<{
    items: ScheduledItem[];
    progress: AscGenerationProgress | null;
    stopped: boolean;
  }>((resolve) => {
    resolveOuter = resolve;

    if (typeof Worker !== 'undefined') {
      try {
        worker = new Worker(new URL('./solverWorker.ts', import.meta.url), {
          type: 'module',
        });

        worker.onmessage = (
          event: MessageEvent<SolverWorkerOutboundMessage>
        ) => {
          const msg = event.data;
          if (!msg) return;

          if (msg.type === 'progress') {
            latestProgress = msg.progress;
            options.onProgress?.(msg.progress);
          } else if (msg.type === 'bestItems') {
            latestBestItems = msg.items;
            options.onBestItems?.(msg.items);
          } else if (msg.type === 'complete') {
            const res: AscGenerationResult = msg.result;
            latestBestItems =
              res.items.length > 0 ? res.items : latestBestItems;
            latestProgress = res.progress;
            options.onProgress?.(res.progress);
            finish(
              latestBestItems,
              res.progress,
              res.progress.status === 'stopped'
            );
          } else if (msg.type === 'error') {
            const errProgress: AscGenerationProgress | null = latestProgress
              ? {
                  ...latestProgress,
                  status: 'stopped',
                  stage: 'stopped',
                  phase: `Ralat enjin: ${msg.message}`,
                }
              : null;
            if (errProgress) options.onProgress?.(errProgress);
            finish(latestBestItems, errProgress, true);
          }
        };

        worker.onerror = () => {
          // Worker failed to initialize — fallback cleanly to async main-thread runner
          cleanup();
          void generateAscTimetableProgressive(
            lessonCards,
            teachers,
            classes,
            subjects,
            tahapConfigs,
            {
              repeatUntilComplete: options.repeatUntilComplete ?? true,
              maxAttempts: options.maxAttempts,
              baseSeed: options.baseSeed,
              shouldStop: () => fallbackAbort,
              onProgress: (prog) => {
                latestProgress = prog;
                options.onProgress?.(prog);
              },
              onBestItems: (items) => {
                latestBestItems = items;
                options.onBestItems?.(items);
              },
            }
          ).then((res) => {
            finish(
              res.items.length > 0 ? res.items : latestBestItems,
              res.progress,
              res.progress.status === 'stopped'
            );
          });
        };

        worker.postMessage({
          type: 'start',
          payload: {
            lessonCards,
            teachers,
            classes,
            subjects,
            tahapConfigs,
            repeatUntilComplete: options.repeatUntilComplete ?? true,
            maxAttempts: options.maxAttempts,
            baseSeed: options.baseSeed,
          },
        });
        return;
      } catch {
        cleanup();
      }
    }

    // Fallback when Worker is unavailable
    void generateAscTimetableProgressive(
      lessonCards,
      teachers,
      classes,
      subjects,
      tahapConfigs,
      {
        repeatUntilComplete: options.repeatUntilComplete ?? true,
        maxAttempts: options.maxAttempts,
        baseSeed: options.baseSeed,
        shouldStop: () => fallbackAbort,
        onProgress: (prog) => {
          latestProgress = prog;
          options.onProgress?.(prog);
        },
        onBestItems: (items) => {
          latestBestItems = items;
          options.onBestItems?.(items);
        },
      }
    ).then((res) => {
      finish(
        res.items.length > 0 ? res.items : latestBestItems,
        res.progress,
        res.progress.status === 'stopped'
      );
    });
  });

  const stop = () => {
    fallbackAbort = true;
    if (worker) {
      worker.postMessage({ type: 'stop' });
      // Guarantee immediate responsiveness: if worker is deep inside a step, force terminate after 150ms
      stopTimer = setTimeout(() => {
        const stoppedProg: AscGenerationProgress | null = latestProgress
          ? {
              ...latestProgress,
              status: 'stopped',
              stage: 'stopped',
              phase: 'Penjanaan Dihentikan Oleh Pengguna',
              logs: [
                ...latestProgress.logs,
                `[Henti] Penjanaan dihentikan serta-merta pada percubaan #${latestProgress.attempt}.`,
              ],
            }
          : null;
        if (stoppedProg) options.onProgress?.(stoppedProg);
        finish(latestBestItems, stoppedProg, true);
      }, 150);
    }
  };

  const terminate = () => {
    fallbackAbort = true;
    finish(latestBestItems, latestProgress, true);
  };

  return { promise, stop, terminate };
}
