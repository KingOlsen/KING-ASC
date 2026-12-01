import {
  generateAscTimetableProgressive,
  type AscGenerationProgress,
  type AscGenerationResult,
} from './solver.ts';
import type {
  LessonCard,
  ScheduledItem,
  SchoolClass,
  Subject,
  TahapPeriodConfig,
  Teacher,
} from '../types/timetable';

export interface SolverWorkerStartMessage {
  type: 'start';
  payload: {
    lessonCards: LessonCard[];
    teachers: Teacher[];
    classes: SchoolClass[];
    subjects: Subject[];
    tahapConfigs: TahapPeriodConfig[];
    repeatUntilComplete?: boolean;
    maxAttempts?: number;
    baseSeed?: number;
  };
}

export interface SolverWorkerStopMessage {
  type: 'stop';
}

export type SolverWorkerInboundMessage =
  | SolverWorkerStartMessage
  | SolverWorkerStopMessage;

export type SolverWorkerOutboundMessage =
  | { type: 'progress'; progress: AscGenerationProgress }
  | { type: 'bestItems'; items: ScheduledItem[] }
  | { type: 'complete'; result: AscGenerationResult }
  | { type: 'error'; message: string };

let stopRequested = false;

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<SolverWorkerInboundMessage>) => void) | null;
  postMessage: (message: SolverWorkerOutboundMessage) => void;
};

workerScope.onmessage = (event: MessageEvent<SolverWorkerInboundMessage>) => {
  const data = event.data;
  if (!data) return;

  if (data.type === 'stop') {
    stopRequested = true;
    return;
  }

  if (data.type === 'start') {
    stopRequested = false;
    const {
      lessonCards,
      teachers,
      classes,
      subjects,
      tahapConfigs,
      repeatUntilComplete = true,
      maxAttempts,
      baseSeed,
    } = data.payload;

    void generateAscTimetableProgressive(
      lessonCards,
      teachers,
      classes,
      subjects,
      tahapConfigs,
      {
        repeatUntilComplete,
        maxAttempts,
        baseSeed,
        shouldStop: () => stopRequested,
        onProgress: (progress) => {
          workerScope.postMessage({ type: 'progress', progress });
        },
        onBestItems: (items) => {
          workerScope.postMessage({ type: 'bestItems', items });
        },
      }
    )
      .then((result) => {
        workerScope.postMessage({ type: 'complete', result });
      })
      .catch((err) => {
        workerScope.postMessage({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Ralat semasa menjana jadual waktu.',
        });
      });
  }
};
