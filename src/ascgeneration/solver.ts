import { encodeBitmask, masksOverlap } from './bitmask.ts';
import { normalizeDbiTables } from './parser.ts';
import type {
  AscCardRow,
  AscDbiAccessorRes,
  AscLessonRow,
  NormalizedTimetable,
} from './types.ts';
import type {
  ConflictReport,
  DayKey,
  LessonCard,
  PeriodSlot,
  ScheduledItem,
  SchoolClass,
  Subject,
  TahapPeriodConfig,
  Teacher,
} from '../types/timetable';
import {
  DAYS,
  areClassSlotsContinuousOrAdjacent,
  evaluateTimetableQuality,
  getCardClassIds,
  getClassPeriods,
  getMaxDailyPeriodsForSubject,
  getSubjectWeeklyPeriods,
  getTeacherConsecutiveWithCandidate,
  intervalsOverlap,
  isInTimeOff,
  isSinglePeriodPerDaySubject,
  sanitizeLessonCardsForZeroOverlap,
  timeToMinutes,
  validateTimetable,
} from '../utils/timetableEngine';

export interface AscGenerationProgress {
  status: 'running' | 'completed' | 'stopped' | 'impossible';
  phase: string;
  attempt: number;
  maxAttempts: number;
  repeatUntilComplete?: boolean;
  totalCards: number;
  placedCards: number;
  unplacedCards: number;
  totalPeriods: number;
  placedPeriods: number;
  overlapConflicts: number;
  unplacedBlockConflicts: number;
  sameClass3Plus: number;
  diffClass4Plus: number;
  diffClass3: number;
  progressPercent: number;
  elapsedMs: number;
  unplacedLabels: string[];
  ascAudit: {
    lessonsCount: number;
    cardsCount: number;
    unplacedAscLessons: number;
    bitmaskConflicts: number;
  };
  logs: string[];
}

export interface AscGenerationResult {
  items: ScheduledItem[];
  conflicts: ConflictReport[];
  ascTimetable: NormalizedTimetable;
  progress: AscGenerationProgress;
}

interface ClassWindow {
  startPeriodCode: string;
  periodCodes: string[];
  startTime: string;
  endTime: string;
  startIndex: number;
  segmentIndex: number;
  offsetInSegment: number;
  segmentLength: number;
}

interface AscSolverBundle {
  id: string;
  classId: string;
  classIds: string[];
  cards: LessonCard[];
  duration: number;
  blockIndex: number;
  parallelGroup?: string;
  fixedSlot?: { day: DayKey; periodCode: string };
  priorityScore: number;
  label: string;
}

interface PlacedAtomicRecord {
  bundle: AscSolverBundle;
  day: DayKey;
  dayMask: string;
  win: {
    startPeriodCode: string;
    periodCodes: string[];
    startTime: string;
    endTime: string;
  };
  isLocked: boolean;
  items: ScheduledItem[];
}

function createRng(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/**
 * Converts solved placements + app inputs into an official `AscDbiAccessorRes` relational payload
 * using binary day/week bitmasks so `normalizeDbiTables` audits card coverage & collisions.
 */
export function buildDbiFromSolvedState(
  lessonCards: LessonCard[],
  teachers: Teacher[],
  classes: SchoolClass[],
  subjects: Subject[],
  tahapConfigs: TahapPeriodConfig[],
  scheduledItems: ScheduledItem[]
): AscDbiAccessorRes {
  const maxPeriods = Math.max(
    12,
    ...tahapConfigs.map((c) => c.periods.filter((p) => !p.isBreak).length)
  );
  const refPeriods =
    tahapConfigs[0]?.periods.filter((p) => !p.isBreak) || [];

  const periodRows = Array.from({ length: maxPeriods }, (_, idx) => {
    const p = refPeriods[idx];
    return {
      id: String(idx + 1),
      period: idx + 1,
      name: `Waktu ${idx + 1}`,
      short: String(idx + 1),
      starttime: p?.startTime || '07:40',
      endtime: p?.endTime || '08:10',
    };
  });

  const daysDefRows = DAYS.map((d, idx) => ({
    id: d.key,
    name: d.label,
    short: d.label.slice(0, 3),
    vals: [encodeBitmask([idx], DAYS.length)],
  }));

  const weeksDefRows = [
    {
      id: 'w_all',
      name: 'Mingguan',
      short: 'M1',
      vals: ['1'],
    },
  ];

  const subjectRows = subjects.map((s) => ({
    id: s.id,
    name: s.fullName,
    short: s.shortName,
    color: s.color,
  }));

  const teacherRows = teachers.map((t) => ({
    id: t.id,
    name: t.fullName,
    short: t.shortName,
  }));

  const classRows = classes.map((c) => ({
    id: c.id,
    name: c.name,
    short: c.shortName,
    teacherid: c.classTeacherId,
    grade: String(c.tahap),
  }));

  // Each LessonCard maps to one AscLessonRow (count = card.blocks.length; joined classes stored in classids[])
  const lessonRows: AscLessonRow[] = lessonCards.map((c) => ({
    id: c.id,
    subjectid: c.subjectId,
    teacherids: [...c.teacherIds],
    classids: getCardClassIds(c),
    count: c.blocks.length,
    periodsperweek: c.blocks.reduce((a, b) => a + b, 0),
    durationperiods: Math.max(...c.blocks, 1),
    seminargroup: c.parallelGroup,
  }));

  // Collapse joined class items so each placed block corresponds to 1 AscCardRow (teacher does not double-book)
  const cardRows: AscCardRow[] = [];
  const seenJoinItemKeys = new Set<string>();

  for (const item of scheduledItems) {
    if (item.joinGroupId) {
      if (seenJoinItemKeys.has(item.joinGroupId)) continue;
      seenJoinItemKeys.add(item.joinGroupId);
    }
    const dayIdx = DAYS.findIndex((d) => d.key === item.day);
    const dayMask = encodeBitmask([dayIdx >= 0 ? dayIdx : 0], DAYS.length);
    const periodNum = Math.max(1, parseInt(item.startPeriodCode, 10) || 1);

    cardRows.push({
      id: item.id,
      lessonid: item.lessonCardId,
      period: String(periodNum),
      days: dayMask,
      weeks: '1',
      terms: '1',
      locked: Boolean(item.isLocked),
    });
  }

  return {
    dbi_timestamp: new Date().toISOString(),
    tables: [
      { id: 'periods', data_rows: periodRows },
      { id: 'daysdefs', data_rows: daysDefRows },
      { id: 'weeksdefs', data_rows: weeksDefRows },
      { id: 'termsdefs', data_rows: [{ id: 't1', name: 'Semua Penggal', short: 'T1', vals: ['1'] }] },
      { id: 'subjects', data_rows: subjectRows },
      { id: 'teachers', data_rows: teacherRows },
      { id: 'classes', data_rows: classRows },
      { id: 'classrooms', data_rows: [] },
      { id: 'groups', data_rows: [] },
      { id: 'lessons', data_rows: lessonRows as unknown as Record<string, unknown>[] },
      { id: 'cards', data_rows: cardRows as unknown as Record<string, unknown>[] },
    ],
  };
}

function buildBundles(
  lessonCards: LessonCard[],
  teachers: Teacher[],
  classes: SchoolClass[],
  subjects: Subject[],
  nextRand: () => number
): AscSolverBundle[] {
  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  const classMap = new Map(classes.map((c) => [c.id, c]));
  const subjectMap = new Map(subjects.map((s) => [s.id, s]));

  const classTotalPeriodsMap = new Map<string, number>();
  for (const cls of classes) {
    const classCards = lessonCards.filter((c) =>
      getCardClassIds(c).includes(cls.id)
    );
    const totalP = classCards.reduce(
      (sum, c) => sum + c.blocks.reduce((a, b) => a + b, 0),
      0
    );
    classTotalPeriodsMap.set(cls.id, totalP);
  }

  const bundles: AscSolverBundle[] = [];
  const processedCardBlocks = new Set<string>();

  for (const card of lessonCards) {
    for (let bIdx = 0; bIdx < card.blocks.length; bIdx++) {
      const cardBlockKey = `${card.id}_${bIdx}`;
      if (processedCardBlocks.has(cardBlockKey)) continue;

      const duration = card.blocks[bIdx];
      const cardClassIds = getCardClassIds(card);
      const classLoad = Math.max(
        ...cardClassIds.map((cid) => classTotalPeriodsMap.get(cid) || 0),
        0
      );
      const classLoadBonus = classLoad * 35;
      const subjectSpreadPriority = card.blocks.length * 140;
      const joinClassPriorityBonus =
        cardClassIds.length > 1 ? 14000 + cardClassIds.length * 1000 : 0;

      if (card.parallelGroup) {
        const groupCards: LessonCard[] = [card];
        const usedTeachers = new Set<string>(card.teacherIds);
        const bundleClassIdSet = new Set<string>(cardClassIds);
        processedCardBlocks.add(cardBlockKey);

        let addedMore = true;
        while (addedMore) {
          addedMore = false;
          for (const other of lessonCards) {
            if (other.blocks.length <= bIdx) continue;
            const otherKey = `${other.id}_${bIdx}`;
            if (processedCardBlocks.has(otherKey)) continue;
            const otherClassIds = getCardClassIds(other);
            const sharesAnyClass = otherClassIds.some((cid) =>
              bundleClassIdSet.has(cid)
            );
            if (
              sharesAnyClass &&
              other.parallelGroup === card.parallelGroup &&
              other.blocks[bIdx] === duration
            ) {
              const hasTeacherConflict = other.teacherIds.some((t) =>
                usedTeachers.has(t)
              );
              if (!hasTeacherConflict) {
                groupCards.push(other);
                processedCardBlocks.add(otherKey);
                other.teacherIds.forEach((t) => usedTeachers.add(t));
                otherClassIds.forEach((cid) => bundleClassIdSet.add(cid));
                addedMore = true;
              }
            }
          }
        }

        const bundleClassIds = Array.from(bundleClassIdSet);
        const fixedSlot =
          bIdx === 0
            ? groupCards.find((c) => c.fixedSlot)?.fixedSlot
            : undefined;

        const subjTimeOffBonus = groupCards.reduce(
          (sum, c) =>
            sum + (subjectMap.get(c.subjectId)?.timeOff.length || 0) * 45,
          0
        );
        const teacherTimeOffBonus = groupCards.reduce(
          (sum, c) =>
            sum +
            c.teacherIds.reduce(
              (tSum, tId) =>
                tSum + (teacherMap.get(tId)?.timeOff.length || 0) * 25,
              0
            ),
          0
        );
        const hasSinglePerDaySubj = groupCards.some((c) =>
          isSinglePeriodPerDaySubject(subjectMap.get(c.subjectId) || c.subjectId)
        );
        const bundleJoinBonus =
          bundleClassIds.length > 1 ? 14000 + bundleClassIds.length * 1000 : 0;
        const tierBase = fixedSlot
          ? 100000
          : hasSinglePerDaySubj
          ? 32000
          : duration >= 2
          ? 20000 + duration * 2000
          : 1000;

        const clsLabel = bundleClassIds
          .map((cid) => classMap.get(cid)?.shortName || cid)
          .join('+');
        const subjLabel = groupCards
          .map((c) => subjectMap.get(c.subjectId)?.shortName || c.subjectId)
          .join('/');

        bundles.push({
          id: `asc_bundle_p_${card.classId}_${card.parallelGroup}_${card.id}_${bIdx}`,
          classId: card.classId,
          classIds: bundleClassIds,
          cards: groupCards,
          duration,
          blockIndex: bIdx,
          parallelGroup: groupCards.length > 1 ? card.parallelGroup : undefined,
          fixedSlot,
          priorityScore:
            tierBase +
            bundleJoinBonus +
            classLoadBonus +
            subjectSpreadPriority +
            groupCards.length * 180 +
            subjTimeOffBonus +
            teacherTimeOffBonus +
            nextRand() * 35,
          label: `${clsLabel} · ${subjLabel} (${duration}w)`,
        });
      } else {
        processedCardBlocks.add(cardBlockKey);
        const fixedSlot = bIdx === 0 ? card.fixedSlot : undefined;
        const subj = subjectMap.get(card.subjectId);
        const subjTimeOffBonus = (subj?.timeOff.length || 0) * 45;
        const teacherTimeOffBonus = card.teacherIds.reduce(
          (sum, tId) => sum + (teacherMap.get(tId)?.timeOff.length || 0) * 25,
          0
        );
        const isSinglePerDay = isSinglePeriodPerDaySubject(
          subj || card.subjectId
        );
        const tierBase = fixedSlot
          ? 100000
          : isSinglePerDay
          ? 32000
          : duration >= 2
          ? 20000 + duration * 2000
          : 1000;

        const clsLabel = cardClassIds
          .map((cid) => classMap.get(cid)?.shortName || cid)
          .join('+');

        bundles.push({
          id: `asc_bundle_${card.id}_${bIdx}`,
          classId: card.classId,
          classIds: cardClassIds,
          cards: [card],
          duration,
          blockIndex: bIdx,
          fixedSlot,
          priorityScore:
            tierBase +
            joinClassPriorityBonus +
            classLoadBonus +
            subjectSpreadPriority +
            card.teacherIds.length * 90 +
            subjTimeOffBonus +
            teacherTimeOffBonus +
            nextRand() * 35,
          label: `${clsLabel} · ${subj?.shortName || card.subjectId} (${duration}w)`,
        });
      }
    }
  }

  return bundles;
}

/**
 * Runs a single high-strength aSc TimeTables solver pass with:
 * - Dynamic Minimum Remaining Values (MRV) + Difficulty-Weight learning
 * - Bitmask day tracking (`daysMask`)
 * - Atomic Ejection Chains (Depth 1 & Depth 2 across same-class and cross-class teacher blockers,
 *   including atomic relocation of joined-class & parallel-group placements)
 */
function runAscSolverAttempt(
  sanitizedCards: LessonCard[],
  teachers: Teacher[],
  classes: SchoolClass[],
  subjects: Subject[],
  tahapConfigs: TahapPeriodConfig[],
  seed: number,
  difficultyWeights: Map<string, number>,
  preferTightBreakSpacing = true
): {
  items: ScheduledItem[];
  unplacedBundles: AscSolverBundle[];
  totalBundles: number;
} {
  const nextRand = createRng(seed);
  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  const classMap = new Map(classes.map((c) => [c.id, c]));
  const subjectMap = new Map(subjects.map((s) => [s.id, s]));

  const bundles = buildBundles(
    sanitizedCards,
    teachers,
    classes,
    subjects,
    nextRand
  );

  // Cache class windows & daily capacities
  const windowsCache = new Map<string, ClassWindow[]>();
  const getValidClassWindows = (
    schoolClass: SchoolClass,
    duration: number
  ): ClassWindow[] => {
    const key = `${schoolClass.id}_${duration}`;
    const cached = windowsCache.get(key);
    if (cached) return cached;

    const periods = getClassPeriods(schoolClass, tahapConfigs);
    const windows: ClassWindow[] = [];
    const segments: { startIdx: number; slots: PeriodSlot[] }[] = [];
    let currentSlots: PeriodSlot[] = [];
    let currentStart = 0;

    periods.forEach((p, idx) => {
      if (p.isBreak) {
        if (currentSlots.length > 0) {
          segments.push({ startIdx: currentStart, slots: currentSlots });
          currentSlots = [];
        }
      } else {
        if (currentSlots.length === 0) currentStart = idx;
        currentSlots.push(p);
      }
    });
    if (currentSlots.length > 0) {
      segments.push({ startIdx: currentStart, slots: currentSlots });
    }

    segments.forEach((seg, segIdx) => {
      for (let offset = 0; offset <= seg.slots.length - duration; offset++) {
        const slice = seg.slots.slice(offset, offset + duration);
        windows.push({
          startPeriodCode: slice[0].code,
          periodCodes: slice.map((p) => p.code),
          startTime: slice[0].startTime,
          endTime: slice[slice.length - 1].endTime,
          startIndex: seg.startIdx + offset,
          segmentIndex: segIdx,
          offsetInSegment: offset,
          segmentLength: seg.slots.length,
        });
      }
    });

    windowsCache.set(key, windows);
    return windows;
  };

  const findMatchingClassWindow = (
    targetClass: SchoolClass,
    startTime: string,
    endTime: string,
    duration: number
  ): ClassWindow | undefined => {
    const targetWindows = getValidClassWindows(targetClass, duration);
    const sMin = timeToMinutes(startTime);
    const eMin = timeToMinutes(endTime);
    return targetWindows.find(
      (w) => timeToMinutes(w.startTime) === sMin && timeToMinutes(w.endTime) === eMin
    );
  };

  const classAvailableSlotsPerDay = new Map<string, number>();
  for (const cls of classes) {
    const teachingPeriods = getClassPeriods(cls, tahapConfigs).filter(
      (p) => !p.isBreak
    );
    for (const d of DAYS) {
      const avail = teachingPeriods.filter(
        (p) => !isInTimeOff(d.key, p.startTime, p.endTime, cls.timeOff)
      ).length;
      classAvailableSlotsPerDay.set(`${cls.id}_${d.key}`, Math.max(1, avail));
    }
  }

  // Active placements stored as atomic records + flat ScheduledItem list kept in sync
  const records: PlacedAtomicRecord[] = [];
  const scheduled: ScheduledItem[] = [];

  const getSubjectPeriodsOnDay = (
    classId: string,
    subjectId: string,
    day: DayKey
  ): number =>
    scheduled
      .filter(
        (item) =>
          item.classId === classId &&
          item.day === day &&
          item.subjectId === subjectId
      )
      .reduce((acc, item) => acc + item.duration, 0);

  const canPlaceBundle = (
    bundle: AscSolverBundle,
    day: DayKey,
    dayMask: string,
    win: {
      startPeriodCode: string;
      periodCodes: string[];
      startTime: string;
      endTime: string;
    },
    allowSameSubjectSameDay: boolean,
    relaxConsecutiveLimits = false
  ): boolean => {
    const classWindowMap = new Map<
      string,
      {
        startPeriodCode: string;
        periodCodes: string[];
        startTime: string;
        endTime: string;
      }
    >();

    for (const cid of bundle.classIds) {
      const cls = classMap.get(cid);
      if (!cls) return false;
      const clsWin =
        cid === bundle.classId
          ? win
          : findMatchingClassWindow(cls, win.startTime, win.endTime, bundle.duration);
      if (!clsWin) return false;
      classWindowMap.set(cid, clsWin);

      if (isInTimeOff(day, clsWin.startTime, clsWin.endTime, cls.timeOff)) {
        return false;
      }

      // Bitmask + interval check across scheduled records for this class
      const classBusy = records.some((rec) => {
        if (!masksOverlap(rec.dayMask, dayMask)) return false;
        return rec.items.some(
          (item) =>
            item.classId === cid &&
            intervalsOverlap(
              clsWin.startTime,
              clsWin.endTime,
              item.startTime,
              item.endTime
            )
        );
      });
      if (classBusy) return false;
    }

    for (const card of bundle.cards) {
      const cardClassIds = getCardClassIds(card);
      const subj = subjectMap.get(card.subjectId);

      for (const cid of cardClassIds) {
        const cls = classMap.get(cid);
        const clsWin = classWindowMap.get(cid) || win;
        if (!cls) return false;

        const existingToday = getSubjectPeriodsOnDay(cid, card.subjectId, day);
        if (!allowSameSubjectSameDay && existingToday > 0) {
          return false;
        }

        const weeklyPeriods = getSubjectWeeklyPeriods(
          cid,
          card.subjectId,
          sanitizedCards
        );
        const maxDaily = getMaxDailyPeriodsForSubject(
          weeklyPeriods,
          bundle.duration,
          subj || card.subjectId
        );
        if (existingToday + bundle.duration > maxDaily) {
          return false;
        }

        if (existingToday > 0) {
          const existingSameSubj = scheduled.filter(
            (item) =>
              item.classId === cid &&
              item.day === day &&
              item.subjectId === card.subjectId
          );
          for (const ex of existingSameSubj) {
            if (
              areClassSlotsContinuousOrAdjacent(
                cls,
                tahapConfigs,
                ex.periodCodes,
                ex.startTime,
                ex.endTime,
                clsWin.periodCodes,
                clsWin.startTime,
                clsWin.endTime
              )
            ) {
              return false;
            }
          }
        }
      }
    }

    const seenTeachers = new Set<string>();
    for (const card of bundle.cards) {
      for (const tId of card.teacherIds) {
        if (seenTeachers.has(tId)) return false;
        seenTeachers.add(tId);
      }
    }

    for (const card of bundle.cards) {
      const subject = subjectMap.get(card.subjectId);
      if (
        subject &&
        isInTimeOff(day, win.startTime, win.endTime, subject.timeOff)
      ) {
        return false;
      }

      const cardClassIds = getCardClassIds(card);
      const primaryCid = cardClassIds[0];
      const primaryWin = classWindowMap.get(primaryCid) || win;

      for (const tId of card.teacherIds) {
        const teacher = teacherMap.get(tId);
        if (
          teacher &&
          isInTimeOff(day, win.startTime, win.endTime, teacher.timeOff)
        ) {
          return false;
        }

        const teacherBusy = scheduled.some(
          (item) =>
            item.day === day &&
            item.teacherIds.includes(tId) &&
            intervalsOverlap(
              win.startTime,
              win.endTime,
              item.startTime,
              item.endTime
            )
        );
        if (teacherBusy) return false;

        if (!relaxConsecutiveLimits) {
          const consec = getTeacherConsecutiveWithCandidate(
            scheduled,
            classes,
            tahapConfigs,
            tId,
            day,
            primaryCid,
            primaryWin.startTime,
            primaryWin.endTime,
            primaryWin.periodCodes,
            bundle.duration,
            undefined,
            cardClassIds
          );
          if (
            consec.sameClassConsecutivePeriods >= 3 ||
            consec.diffClassConsecutivePeriods >= 4
          ) {
            return false;
          }
        }
      }
    }

    return true;
  };

  const commitRecord = (
    bundle: AscSolverBundle,
    day: DayKey,
    dayMask: string,
    win: {
      startPeriodCode: string;
      periodCodes: string[];
      startTime: string;
      endTime: string;
    },
    isLocked = false
  ): PlacedAtomicRecord => {
    const newItems: ScheduledItem[] = [];
    for (const card of bundle.cards) {
      const cardClassIds = getCardClassIds(card);
      const isJoined = cardClassIds.length > 1;
      const joinGroupId = isJoined
        ? `${card.id}_${bundle.blockIndex}`
        : undefined;

      for (const cid of cardClassIds) {
        const cls = classMap.get(cid);
        const clsWin =
          cid === bundle.classId || !cls
            ? win
            : findMatchingClassWindow(
                cls,
                win.startTime,
                win.endTime,
                bundle.duration
              ) || win;

        const item: ScheduledItem = {
          id: isJoined
            ? `sched_${card.id}_${bundle.blockIndex}_${cid}`
            : `sched_${card.id}_${bundle.blockIndex}`,
          lessonCardId: card.id,
          classId: cid,
          joinedClassIds: isJoined ? cardClassIds : undefined,
          joinGroupId,
          subjectId: card.subjectId,
          teacherIds: [...card.teacherIds],
          day,
          startPeriodCode: clsWin.startPeriodCode,
          duration: bundle.duration,
          periodCodes: clsWin.periodCodes,
          startTime: clsWin.startTime,
          endTime: clsWin.endTime,
          parallelGroup: bundle.parallelGroup,
          isLocked,
        };
        newItems.push(item);
        scheduled.push(item);
      }
    }

    const rec: PlacedAtomicRecord = {
      bundle,
      day,
      dayMask,
      win,
      isLocked,
      items: newItems,
    };
    records.push(rec);
    return rec;
  };

  const removeRecord = (rec: PlacedAtomicRecord) => {
    const recIdx = records.indexOf(rec);
    if (recIdx !== -1) records.splice(recIdx, 1);
    const idSet = new Set(rec.items.map((i) => i.id));
    for (let i = scheduled.length - 1; i >= 0; i--) {
      if (idSet.has(scheduled[i].id)) {
        scheduled.splice(i, 1);
      }
    }
  };

  const scoreCandidate = (
    bundle: AscSolverBundle,
    dIdx: number,
    day: DayKey,
    win: ClassWindow,
    windows: ClassWindow[]
  ): number => {
    let totalRatio = 0;
    for (const cid of bundle.classIds) {
      const occupiedCodesOnDay = new Set<string>();
      for (const s of scheduled) {
        if (s.classId === cid && s.day === day) {
          s.periodCodes.forEach((code) => occupiedCodesOnDay.add(code));
        }
      }
      const availableOnDay =
        classAvailableSlotsPerDay.get(`${cid}_${day}`) || 10;
      totalRatio += occupiedCodesOnDay.size / availableOnDay;
    }
    const utilizationRatio = totalRatio / Math.max(1, bundle.classIds.length);

    let existingSubjPeriodsToday = 0;
    for (const c of bundle.cards) {
      for (const cid of getCardClassIds(c)) {
        existingSubjPeriodsToday = Math.max(
          existingSubjPeriodsToday,
          getSubjectPeriodsOnDay(cid, c.subjectId, day)
        );
      }
    }

    const primaryCard = bundle.cards[0];
    let adjacentDayPenalty = 0;
    if (primaryCard && primaryCard.blocks.length <= 3) {
      const prevDay = dIdx > 0 ? DAYS[dIdx - 1].key : null;
      const nextDay = dIdx < DAYS.length - 1 ? DAYS[dIdx + 1].key : null;
      const hasAdjacent =
        (prevDay &&
          getSubjectPeriodsOnDay(
            bundle.classId,
            primaryCard.subjectId,
            prevDay
          ) > 0) ||
        (nextDay &&
          getSubjectPeriodsOnDay(
            bundle.classId,
            primaryCard.subjectId,
            nextDay
          ) > 0);
      if (hasAdjacent) adjacentDayPenalty = 35;
    }

    const seg0HasSingleAtStart = scheduled.some(
      (s) =>
        s.classId === bundle.classId &&
        s.day === day &&
        s.duration === 1 &&
        s.startPeriodCode === '1'
    );

    let parityPenalty = 0;
    if (bundle.duration === 2) {
      if (win.segmentIndex === 0 && seg0HasSingleAtStart) {
        parityPenalty = win.offsetInSegment === 2 ? 0 : 180;
      } else {
        parityPenalty = win.offsetInSegment % 2 === 0 ? 0 : 260;
      }
    } else if (bundle.duration === 1) {
      const companionOffset =
        win.offsetInSegment % 2 === 0
          ? win.offsetInSegment + 1
          : win.offsetInSegment - 1;
      const companionWin = windows.find(
        (w) =>
          w.segmentIndex === win.segmentIndex &&
          w.offsetInSegment === companionOffset
      );
      const companionHasSingle =
        companionWin &&
        scheduled.some(
          (s) =>
            s.classId === bundle.classId &&
            s.day === day &&
            s.duration === 1 &&
            s.startPeriodCode === companionWin.startPeriodCode
        );
      if (companionHasSingle) {
        parityPenalty = -80;
      } else if (
        isSinglePeriodPerDaySubject(
          subjectMap.get(primaryCard?.subjectId || '') || primaryCard?.subjectId
        )
      ) {
        parityPenalty =
          win.offsetInSegment === 1 ? 0 : win.offsetInSegment === 0 ? 15 : 90;
      }
    }

    let teacherRestPenalty = 0;
    if (preferTightBreakSpacing) {
      for (const card of bundle.cards) {
        const cardClassIds = getCardClassIds(card);
        for (const tId of card.teacherIds) {
          const consec = getTeacherConsecutiveWithCandidate(
            scheduled,
            classes,
            tahapConfigs,
            tId,
            day,
            cardClassIds[0],
            win.startTime,
            win.endTime,
            win.periodCodes,
            bundle.duration,
            undefined,
            cardClassIds
          );
          if (consec.sameClassConsecutivePeriods >= 3) {
            teacherRestPenalty += 8000;
          } else if (
            consec.sameClassConsecutivePeriods === 2 &&
            bundle.duration === 1
          ) {
            teacherRestPenalty += 480;
          }
          if (consec.diffClassConsecutivePeriods >= 4) {
            teacherRestPenalty += 6500;
          } else if (consec.diffClassConsecutivePeriods === 3) {
            teacherRestPenalty += 1450;
          } else if (consec.diffClassConsecutivePeriods === 2) {
            teacherRestPenalty += 320;
          }
        }
      }
    }

    let sameDaySegmentBonus = 0;
    if (existingSubjPeriodsToday > 0 && primaryCard) {
      const existingAcrossBreak = scheduled.some(
        (s) =>
          s.classId === bundle.classId &&
          s.day === day &&
          s.subjectId === primaryCard.subjectId &&
          ((win.segmentIndex === 0 && timeToMinutes(s.startTime) >= 600) ||
            (win.segmentIndex > 0 && timeToMinutes(s.endTime) <= 600))
      );
      if (existingAcrossBreak) sameDaySegmentBonus = -120;
    }

    return (
      existingSubjPeriodsToday * 500 +
      sameDaySegmentBonus +
      teacherRestPenalty +
      parityPenalty +
      adjacentDayPenalty +
      utilizationRatio * 120 +
      win.startIndex * 3 +
      nextRand() * 14
    );
  };

  const countValidSlots = (
    bundle: AscSolverBundle,
    allowSameDay: boolean
  ): number => {
    const cls = classMap.get(bundle.classId);
    if (!cls) return 0;
    const windows = getValidClassWindows(cls, bundle.duration);
    let count = 0;
    for (let dIdx = 0; dIdx < DAYS.length; dIdx++) {
      const day = DAYS[dIdx].key;
      const dayMask = encodeBitmask([dIdx], DAYS.length);
      for (const win of windows) {
        if (canPlaceBundle(bundle, day, dayMask, win, allowSameDay, false)) {
          count += 1;
        }
      }
    }
    return count;
  };

  const tryDirectPlacement = (
    bundle: AscSolverBundle,
    allowSameDay: boolean,
    relaxConsecutiveLimits = false
  ): boolean => {
    const schoolClass = classMap.get(bundle.classId);
    if (!schoolClass) return false;
    const windows = getValidClassWindows(schoolClass, bundle.duration);
    const candidates: {
      day: DayKey;
      dayMask: string;
      win: ClassWindow;
      score: number;
    }[] = [];

    for (let dIdx = 0; dIdx < DAYS.length; dIdx++) {
      const day = DAYS[dIdx].key;
      const dayMask = encodeBitmask([dIdx], DAYS.length);
      for (const win of windows) {
        if (
          canPlaceBundle(
            bundle,
            day,
            dayMask,
            win,
            allowSameDay,
            relaxConsecutiveLimits
          )
        ) {
          candidates.push({
            day,
            dayMask,
            win,
            score: scoreCandidate(bundle, dIdx, day, win, windows),
          });
        }
      }
    }

    if (candidates.length === 0) return false;
    candidates.sort((a, b) => a.score - b.score);
    const pickIdx =
      candidates.length > 1 && nextRand() < 0.08
        ? Math.min(1, candidates.length - 1)
        : 0;
    const chosen = candidates[pickIdx];
    commitRecord(bundle, chosen.day, chosen.dayMask, chosen.win, false);
    return true;
  };

  // Recursive Ejection Chain Solver (Depth up to 2, handles BOTH class blockers AND teacher blockers,
  // including atomic Joined Class & Parallel Group placements!)
  let ejectionBudget = 0;
  const findConflictingRecordsAtSlot = (
    bundle: AscSolverBundle,
    day: DayKey,
    dayMask: string,
    win: ClassWindow
  ): PlacedAtomicRecord[] => {
    const bundleTeachers = new Set<string>();
    for (const c of bundle.cards) {
      for (const tId of c.teacherIds) bundleTeachers.add(tId);
    }
    const bundleClassSet = new Set(bundle.classIds);
    const blockers: PlacedAtomicRecord[] = [];

    for (const rec of records) {
      if (!masksOverlap(rec.dayMask, dayMask)) continue;
      if (rec.day !== day) continue;

      const collides = rec.items.some((item) => {
        if (!intervalsOverlap(win.startTime, win.endTime, item.startTime, item.endTime)) {
          return false;
        }
        if (bundleClassSet.has(item.classId)) return true;
        return item.teacherIds.some((tId) => bundleTeachers.has(tId));
      });

      if (collides) blockers.push(rec);
    }
    return blockers;
  };

  const tryEjectionRelocate = (
    bundle: AscSolverBundle,
    depth: number,
    maxBlockersToEvict: number,
    relaxConsecutiveLimits: boolean,
    visitedBundleIds: Set<string>
  ): boolean => {
    if (ejectionBudget <= 0) return false;
    ejectionBudget -= 1;

    if (visitedBundleIds.has(bundle.id)) return false;
    visitedBundleIds.add(bundle.id);

    const schoolClass = classMap.get(bundle.classId);
    if (!schoolClass) return false;
    const windows = getValidClassWindows(schoolClass, bundle.duration);

    // First try direct placement in this recursive branch
    if (tryDirectPlacement(bundle, false, relaxConsecutiveLimits)) return true;
    if (tryDirectPlacement(bundle, true, relaxConsecutiveLimits)) return true;

    if (depth <= 0) return false;

    const candidateSlots: {
      day: DayKey;
      dayMask: string;
      win: ClassWindow;
      blockers: PlacedAtomicRecord[];
      orderScore: number;
    }[] = [];

    for (let dIdx = 0; dIdx < DAYS.length; dIdx++) {
      const day = DAYS[dIdx].key;
      const dayMask = encodeBitmask([dIdx], DAYS.length);
      for (const win of windows) {
        const blockers = findConflictingRecordsAtSlot(bundle, day, dayMask, win);
        if (blockers.length === 0 || blockers.length > maxBlockersToEvict) {
          continue;
        }
        if (blockers.some((b) => b.isLocked || visitedBundleIds.has(b.bundle.id))) {
          continue;
        }
        candidateSlots.push({
          day,
          dayMask,
          win,
          blockers,
          orderScore: blockers.length * 1000 + nextRand() * 100,
        });
      }
    }

    candidateSlots.sort((a, b) => a.orderScore - b.orderScore);

    for (const slot of candidateSlots.slice(0, 72)) {
      if (ejectionBudget <= 0) break;

      // Full atomic snapshot before speculative eviction + recursive relocation
      const recordsBackup = records.slice();
      const scheduledBackup = scheduled.slice();

      for (const rec of slot.blockers) removeRecord(rec);

      let placedTarget = false;
      for (const allowSame of [false, true]) {
        if (
          canPlaceBundle(
            bundle,
            slot.day,
            slot.dayMask,
            slot.win,
            allowSame,
            relaxConsecutiveLimits
          )
        ) {
          commitRecord(bundle, slot.day, slot.dayMask, slot.win, false);
          placedTarget = true;
          break;
        }
      }

      if (placedTarget) {
        let allRelocated = true;
        for (const blockerRec of slot.blockers) {
          const ok = tryEjectionRelocate(
            blockerRec.bundle,
            depth - 1,
            Math.max(1, blockerRec.bundle.duration),
            relaxConsecutiveLimits,
            new Set(visitedBundleIds)
          );
          if (!ok) {
            allRelocated = false;
            break;
          }
        }

        if (allRelocated) {
          return true;
        }
      }

      // Atomic restore so NO record can ever be lost across nested branches
      records.length = 0;
      records.push(...recordsBackup);
      scheduled.length = 0;
      scheduled.push(...scheduledBackup);
    }

    return false;
  };

  // STEP 1: Place fixedSlot bundles first
  const remaining: AscSolverBundle[] = [];
  for (const bundle of bundles) {
    if (bundle.fixedSlot) {
      const cls = classMap.get(bundle.classId);
      const dIdx = DAYS.findIndex((d) => d.key === bundle.fixedSlot?.day);
      const dayMask = encodeBitmask([dIdx >= 0 ? dIdx : 0], DAYS.length);
      if (cls) {
        const windows = getValidClassWindows(cls, bundle.duration);
        const fixedWin = windows.find(
          (w) => w.startPeriodCode === bundle.fixedSlot?.periodCode
        );
        if (
          fixedWin &&
          canPlaceBundle(bundle, bundle.fixedSlot.day, dayMask, fixedWin, true, false)
        ) {
          commitRecord(bundle, bundle.fixedSlot.day, dayMask, fixedWin, true);
          continue;
        }
      }
    }
    remaining.push(bundle);
  }

  // STEP 2: Dynamic MRV + Difficulty Weight Ordering
  // Alternate between strict Phase-A-first (spread 1 block/day before allowing same-day pairs) and immediate greedy Phase A+B
  const stubbornList: AscSolverBundle[] = [];
  const pool = [...remaining];
  const strictSpreadPassFirst = seed % 2 === 0;
  const phaseBQueue: AscSolverBundle[] = [];

  while (pool.length > 0) {
    let bestIdx = 0;
    let bestRank = -Infinity;

    for (let i = 0; i < pool.length; i++) {
      const b = pool[i];
      const weight = difficultyWeights.get(b.id) || 0;
      const domain = countValidSlots(b, false);
      const mrvBoost = domain === 0 ? 12000 : Math.max(0, 6000 - domain * 180);
      const rank = weight + mrvBoost + b.priorityScore;
      if (rank > bestRank) {
        bestRank = rank;
        bestIdx = i;
      }
    }

    const [nextBundle] = pool.splice(bestIdx, 1);

    if (tryDirectPlacement(nextBundle, false, false)) continue;
    if (strictSpreadPassFirst) {
      phaseBQueue.push(nextBundle);
    } else {
      if (tryDirectPlacement(nextBundle, true, false)) continue;
      stubbornList.push(nextBundle);
    }
  }

  for (const nextBundle of phaseBQueue) {
    if (tryDirectPlacement(nextBundle, true, false)) continue;
    stubbornList.push(nextBundle);
  }

  // STEP 3: Depth-1 & Depth-2 Ejection Chains for stubborn bundles
  const stillUnplaced: AscSolverBundle[] = [];
  stubbornList.sort(
    (a, b) =>
      (difficultyWeights.get(b.id) || 0) +
      b.priorityScore -
      ((difficultyWeights.get(a.id) || 0) + a.priorityScore)
  );

  for (const b of stubbornList) {
    ejectionBudget = 240;
    const ok = tryEjectionRelocate(b, 2, Math.max(2, b.duration), false, new Set());
    if (!ok) {
      stillUnplaced.push(b);
    }
  }

  // STEP 4: Final Ejection Pass allowing relaxed consecutive limits if strictly required to place 100% of cards
  let finalUnplaced: AscSolverBundle[] = [];
  for (const b of stillUnplaced) {
    if (tryDirectPlacement(b, false, true)) continue;
    if (tryDirectPlacement(b, true, true)) continue;
    ejectionBudget = 280;
    const ok = tryEjectionRelocate(b, 3, Math.max(2, b.duration), true, new Set());
    if (!ok) {
      finalUnplaced.push(b);
    }
  }

  // STEP 5: ALNS Ruin-and-Recreate Neighborhood Repair so zero cards remain unplaced
  if (finalUnplaced.length > 0) {
    const nextUnplaced: AscSolverBundle[] = [];

    for (const ub of finalUnplaced) {
      if (tryDirectPlacement(ub, false, true) || tryDirectPlacement(ub, true, true)) {
        continue;
      }

      const schoolClass = classMap.get(ub.classId);
      if (!schoolClass) {
        nextUnplaced.push(ub);
        continue;
      }

      const windows = getValidClassWindows(schoolClass, ub.duration);
      const dayIndices = DAYS.map((_, i) => i).sort(() => nextRand() - 0.5);
      const shuffledWindows = [...windows].sort(() => nextRand() - 0.5);
      let rescued = false;

      for (const dIdx of dayIndices) {
        if (rescued) break;
        const day = DAYS[dIdx].key;
        const dayMask = encodeBitmask([dIdx], DAYS.length);

        for (const win of shuffledWindows) {
          if (rescued) break;

          const recordsBackup = records.slice();
          const scheduledBackup = scheduled.slice();

          // Collect slot blockers AND any non-locked same-class same-day blockers if daily cap prevents placement
          const slotBlockers = findConflictingRecordsAtSlot(ub, day, dayMask, win);
          if (slotBlockers.some((r) => r.isLocked)) continue;

          const extraDisplaced: PlacedAtomicRecord[] = [];
          for (const rec of slotBlockers) removeRecord(rec);

          // Also clear same-subject same-day non-locked blockers if daily/adjacency blocks `ub`
          if (!canPlaceBundle(ub, day, dayMask, win, true, true)) {
            const ubSubjSet = new Set(ub.cards.map((c) => c.subjectId));
            const ubClassSet = new Set(ub.classIds);
            const sameSubjSameDay = records.filter(
              (rec) =>
                !rec.isLocked &&
                rec.day === day &&
                rec.items.some(
                  (it) => ubClassSet.has(it.classId) && ubSubjSet.has(it.subjectId)
                )
            );
            for (const rec of sameSubjSameDay) {
              removeRecord(rec);
              extraDisplaced.push(rec);
            }
          }

          if (canPlaceBundle(ub, day, dayMask, win, true, true)) {
            commitRecord(ub, day, dayMask, win, false);
            const allDisplaced = [...slotBlockers, ...extraDisplaced].sort(
              (a, b) => b.bundle.duration - a.bundle.duration
            );

            let allRestored = true;
            for (const disp of allDisplaced) {
              let ok =
                tryDirectPlacement(disp.bundle, false, false) ||
                tryDirectPlacement(disp.bundle, true, false);
              if (!ok) {
                ejectionBudget = 160;
                ok = tryEjectionRelocate(
                  disp.bundle,
                  2,
                  Math.max(2, disp.bundle.duration),
                  false,
                  new Set()
                );
              }
              if (!ok) {
                ok =
                  tryDirectPlacement(disp.bundle, false, true) ||
                  tryDirectPlacement(disp.bundle, true, true);
              }
              if (!ok) {
                ejectionBudget = 200;
                ok = tryEjectionRelocate(
                  disp.bundle,
                  2,
                  Math.max(2, disp.bundle.duration),
                  true,
                  new Set()
                );
              }
              if (!ok) {
                allRestored = false;
                break;
              }
            }

            if (allRestored) {
              rescued = true;
              break;
            }
          }

          records.length = 0;
          records.push(...recordsBackup);
          scheduled.length = 0;
          scheduled.push(...scheduledBackup);
        }
      }

      if (!rescued) {
        nextUnplaced.push(ub);
      }
    }

    finalUnplaced = nextUnplaced;
  }

  return {
    items: scheduled,
    unplacedBundles: finalUnplaced,
    totalBundles: bundles.length,
  };
}

/**
 * Progressive aSc TimeTables Auto-Generator:
 * Automatically repeats iterations using MRV + Difficulty-Weight Learning + Atomic Ejection Chains + ALNS Repair
 * until ALL lesson cards are placed (0 cards left, 0 UNPLACED_BLOCK conflicts) and 0 overlaps remain,
 * emitting real-time progress updates after each iteration so a centered progress modal can track generation live.
 */
export async function generateAscTimetableProgressive(
  lessonCards: LessonCard[],
  teachers: Teacher[],
  classes: SchoolClass[],
  subjects: Subject[],
  tahapConfigs: TahapPeriodConfig[],
  options: {
    baseSeed?: number;
    maxAttempts?: number;
    repeatUntilComplete?: boolean;
    shouldStop?: () => boolean;
    onProgress?: (progress: AscGenerationProgress) => void;
    onBestItems?: (items: ScheduledItem[]) => void;
  } = {}
): Promise<AscGenerationResult> {
  const startTime = Date.now();
  const baseSeed = options.baseSeed ?? ((Date.now() % 99991) + 1);
  const repeatUntilComplete = options.repeatUntilComplete ?? true;
  const maxAttempts = repeatUntilComplete
    ? Number.POSITIVE_INFINITY
    : options.maxAttempts ?? 120;

  const sanitizedCards = sanitizeLessonCardsForZeroOverlap(
    lessonCards,
    classes,
    tahapConfigs,
    subjects
  );

  const totalRequiredPeriods = sanitizedCards.reduce(
    (sum, c) =>
      sum + c.blocks.reduce((a, b) => a + b, 0) * getCardClassIds(c).length,
    0
  );
  const totalAtomicBundles = buildBundles(
    sanitizedCards,
    teachers,
    classes,
    subjects,
    createRng(baseSeed || 1)
  ).length;

  const difficultyWeights = new Map<string, number>();
  const logs: string[] = [
    `[aSc Engine] Memulakan penjana berulang sehingga semua ${totalAtomicBundles} blok kad (${totalRequiredPeriods} waktu) ditempatkan sepenuhnya.`,
  ];

  let bestItems: ScheduledItem[] = [];
  let bestConflicts: ConflictReport[] = [];
  let bestUnplacedBundles: AscSolverBundle[] = [];
  let bestUnplacedBlockConflicts = Infinity;
  let bestOverlapCount = Infinity;
  let bestSameClass3Plus = Infinity;
  let bestDiffClass4Plus = Infinity;
  let bestDiffClass3 = Infinity;
  let bestConsecutivePenalty = Infinity;
  let bestAscTimetable: NormalizedTimetable = normalizeDbiTables(
    buildDbiFromSolvedState(
      sanitizedCards,
      teachers,
      classes,
      subjects,
      tahapConfigs,
      []
    ),
    { sourceFormat: 'dbi-json', sourceLabel: 'aSc Solver Init' }
  );

  let polishRemaining = 0;
  let finalStatus: AscGenerationProgress['status'] = 'running';
  let lastProgress: AscGenerationProgress = {
    status: 'running',
    phase: 'Menyusun Jadual Bitmask aSc...',
    attempt: 0,
    maxAttempts: Number.isFinite(maxAttempts) ? maxAttempts : 0,
    repeatUntilComplete,
    totalCards: totalAtomicBundles,
    placedCards: 0,
    unplacedCards: totalAtomicBundles,
    totalPeriods: totalRequiredPeriods,
    placedPeriods: 0,
    overlapConflicts: 0,
    unplacedBlockConflicts: sanitizedCards.length,
    sameClass3Plus: 0,
    diffClass4Plus: 0,
    diffClass3: 0,
    progressPercent: 4,
    elapsedMs: 0,
    unplacedLabels: [],
    ascAudit: {
      lessonsCount: sanitizedCards.length,
      cardsCount: 0,
      unplacedAscLessons: sanitizedCards.length,
      bitmaskConflicts: 0,
    },
    logs: [...logs],
  };

  options.onProgress?.(lastProgress);
  await new Promise((resolve) => setTimeout(resolve, 16));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.shouldStop?.()) {
      finalStatus = 'stopped';
      logs.push(
        `[Henti] Penjanaan dihentikan oleh pengguna pada percubaan #${attempt}.`
      );
      break;
    }

    const currentSeed = baseSeed + attempt * 7919;
    const solverRes = runAscSolverAttempt(
      sanitizedCards,
      teachers,
      classes,
      subjects,
      tahapConfigs,
      currentSeed,
      difficultyWeights,
      true
    );

    const candidateConflicts = validateTimetable(
      solverRes.items,
      sanitizedCards,
      teachers,
      classes,
      subjects,
      tahapConfigs
    );
    const overlapConflicts = candidateConflicts.filter(
      (c) => c.type === 'TEACHER_OVERLAP' || c.type === 'CLASS_OVERLAP'
    );
    const unplacedBlockConflicts = candidateConflicts.filter(
      (c) => c.type === 'UNPLACED_BLOCK'
    );
    const quality = evaluateTimetableQuality(
      solverRes.items,
      teachers,
      classes,
      tahapConfigs
    );

    const dbi = buildDbiFromSolvedState(
      sanitizedCards,
      teachers,
      classes,
      subjects,
      tahapConfigs,
      solverRes.items
    );
    const ascTimetable = normalizeDbiTables(dbi, {
      sourceFormat: 'dbi-json',
      sourceLabel: `aSc Solver Pass #${attempt}`,
    });

    // Boost difficulty weights of any unplaced bundles so next iteration prioritizes them first
    for (const ub of solverRes.unplacedBundles) {
      difficultyWeights.set(ub.id, (difficultyWeights.get(ub.id) || 0) + 55000);
    }
    // Also boost bundles matching any remaining UNPLACED_BLOCK conflict cards
    if (unplacedBlockConflicts.length > 0) {
      const unplacedCardIds = new Set(
        unplacedBlockConflicts.flatMap((c) => c.lessonCardIds || [])
      );
      for (const [k, v] of difficultyWeights.entries()) {
        if (Array.from(unplacedCardIds).some((cid) => k.includes(cid))) {
          difficultyWeights.set(k, v + 30000);
        }
      }
    }

    const totalUnplacedCount = Math.max(
      solverRes.unplacedBundles.length,
      unplacedBlockConflicts.length
    );
    const bestTotalUnplacedCount = Math.max(
      bestUnplacedBundles.length,
      bestUnplacedBlockConflicts
    );

    const isBetter =
      bestItems.length === 0 ||
      totalUnplacedCount < bestTotalUnplacedCount ||
      (totalUnplacedCount === bestTotalUnplacedCount &&
        overlapConflicts.length < bestOverlapCount) ||
      (totalUnplacedCount === bestTotalUnplacedCount &&
        overlapConflicts.length === bestOverlapCount &&
        (quality.teachersWithSameClass3Plus < bestSameClass3Plus ||
          (quality.teachersWithSameClass3Plus === bestSameClass3Plus &&
            quality.teachersWithDiffClass4Plus < bestDiffClass4Plus) ||
          (quality.teachersWithSameClass3Plus === bestSameClass3Plus &&
            quality.teachersWithDiffClass4Plus === bestDiffClass4Plus &&
            quality.totalConsecutivePenalty < bestConsecutivePenalty)));

    if (isBetter) {
      bestItems = solverRes.items;
      bestConflicts = candidateConflicts;
      bestUnplacedBundles = solverRes.unplacedBundles;
      bestUnplacedBlockConflicts = unplacedBlockConflicts.length;
      bestOverlapCount = overlapConflicts.length;
      bestSameClass3Plus = quality.teachersWithSameClass3Plus;
      bestDiffClass4Plus = quality.teachersWithDiffClass4Plus;
      bestDiffClass3 = quality.teachersWithDiffClass3;
      bestConsecutivePenalty = quality.totalConsecutivePenalty;
      bestAscTimetable = ascTimetable;
      options.onBestItems?.(bestItems);
    }

    const effectiveUnplacedCards = Math.max(
      bestUnplacedBundles.length,
      bestUnplacedBlockConflicts
    );
    const bestPlacedCards = Math.max(
      0,
      solverRes.totalBundles - bestUnplacedBundles.length
    );
    const bestPlacedPeriods = bestItems.reduce((sum, i) => sum + i.duration, 0);
    const allPeriodsPlaced = bestPlacedPeriods >= totalRequiredPeriods;
    const allPlacedZeroOverlap =
      bestUnplacedBundles.length === 0 &&
      bestUnplacedBlockConflicts === 0 &&
      bestOverlapCount === 0 &&
      allPeriodsPlaced;

    let phaseLabel = 'Fasa 1: Penjadualan Bitmask & MRV aSc';
    if (!allPlacedZeroOverlap) {
      phaseLabel = `Fasa 2: Mengulang Penjanaan & Rantaian Penyingkiran (${effectiveUnplacedCards} kad tertinggal, ${bestPlacedPeriods}/${totalRequiredPeriods}w)`;
    } else if (bestSameClass3Plus > 0 || bestDiffClass4Plus > 0) {
      phaseLabel =
        'Fasa 3: Pengoptimuman Rehat Guru (<3 Kelas Sama, <4 Kelas Berbeza)';
    } else {
      phaseLabel =
        'Selesai: Semua 100% Kad Berjaya Dijadualkan (0 Kad Tertinggal)!';
    }

    if (
      attempt === 1 ||
      allPlacedZeroOverlap ||
      isBetter ||
      attempt % 3 === 0
    ) {
      logs.push(
        `[Percubaan #${attempt}] Kad: ${bestPlacedCards}/${solverRes.totalBundles} (${bestPlacedPeriods}/${totalRequiredPeriods}w) · Baki: ${effectiveUnplacedCards} · Pertindihan: ${bestOverlapCount}`
      );
      if (logs.length > 14) logs.shift();
    }

    const rawPct =
      totalRequiredPeriods > 0
        ? Math.round((bestPlacedPeriods / totalRequiredPeriods) * 100)
        : 100;

    if (allPlacedZeroOverlap) {
      if (bestSameClass3Plus === 0 && bestDiffClass4Plus === 0) {
        finalStatus = 'completed';
      } else if (polishRemaining === 0) {
        polishRemaining = 4;
      } else {
        polishRemaining -= 1;
        if (polishRemaining === 0) {
          finalStatus = 'completed';
        }
      }
    }

    lastProgress = {
      status: finalStatus === 'completed' ? 'completed' : 'running',
      phase:
        finalStatus === 'completed'
          ? 'Selesai: Semua Kad Sudah Dijadualkan (0 Kad Tertinggal)!'
          : phaseLabel,
      attempt,
      maxAttempts: Number.isFinite(maxAttempts) ? maxAttempts : 0,
      repeatUntilComplete,
      totalCards: solverRes.totalBundles,
      placedCards: bestPlacedCards,
      unplacedCards: effectiveUnplacedCards,
      totalPeriods: totalRequiredPeriods,
      placedPeriods: bestPlacedPeriods,
      overlapConflicts: bestOverlapCount,
      unplacedBlockConflicts: bestUnplacedBlockConflicts,
      sameClass3Plus: bestSameClass3Plus,
      diffClass4Plus: bestDiffClass4Plus,
      diffClass3: bestDiffClass3,
      progressPercent:
        finalStatus === 'completed' ? 100 : Math.min(98, Math.max(8, rawPct)),
      elapsedMs: Date.now() - startTime,
      unplacedLabels: bestUnplacedBundles.slice(0, 8).map((u) => u.label),
      ascAudit: {
        lessonsCount: bestAscTimetable.lessons.length,
        cardsCount: bestAscTimetable.cards.length,
        unplacedAscLessons: bestAscTimetable.unplacedLessons.length,
        bitmaskConflicts: bestOverlapCount,
      },
      logs: [...logs],
    };

    options.onProgress?.(lastProgress);

    if (finalStatus === 'completed') {
      break;
    }

    // Yield to browser paint loop so the centered progress popup animates smoothly and Stop button stays responsive
    await new Promise((resolve) => setTimeout(resolve, 16));
  }

  if (finalStatus === 'running') {
    finalStatus =
      bestUnplacedBundles.length === 0 && bestUnplacedBlockConflicts === 0
        ? 'completed'
        : 'impossible';
    lastProgress = {
      ...lastProgress,
      status: finalStatus,
      phase:
        finalStatus === 'completed'
          ? 'Selesai: Semua Kad Sudah Dijadualkan (0 Kad Tertinggal)!'
          : `Tamat ${maxAttempts} percubaan — masih ada ${Math.max(bestUnplacedBundles.length, bestUnplacedBlockConflicts)} kad sukar ditempatkan.`,
      progressPercent:
        finalStatus === 'completed' ? 100 : lastProgress.progressPercent,
      elapsedMs: Date.now() - startTime,
      logs: [...logs],
    };
    options.onProgress?.(lastProgress);
  } else if (finalStatus === 'stopped') {
    lastProgress = {
      ...lastProgress,
      status: 'stopped',
      phase: 'Penjanaan Dihentikan Oleh Pengguna',
      elapsedMs: Date.now() - startTime,
      logs: [...logs],
    };
    options.onProgress?.(lastProgress);
  }

  return {
    items: bestItems,
    conflicts: bestConflicts,
    ascTimetable: bestAscTimetable,
    progress: lastProgress,
  };
}
