import {
  DayKey,
  LessonCard,
  PeriodSlot,
  ScheduledItem,
  SchoolClass,
  Subject,
  SubjectColorKey,
  TahapPeriodConfig,
  TahapType,
  Teacher,
} from '../types/timetable';
import { NormalizedTimetable } from './types';

const DAY_KEYS: DayKey[] = ['ISNIN', 'SELASA', 'RABU', 'KHAMIS', 'JUMAAT'];

const SUBJECT_COLOR_PALETTE: SubjectColorKey[] = [
  'amber',
  'emerald',
  'violet',
  'sky',
  'rose',
  'indigo',
  'lime',
  'teal',
  'orange',
  'cyan',
  'fuchsia',
  'slate',
];

export interface AscAppImportBundle {
  teachers: Teacher[];
  classes: SchoolClass[];
  subjects: Subject[];
  lessonCards: LessonCard[];
  scheduledItems: ScheduledItem[];
  tahapConfigs: TahapPeriodConfig[];
  summary: {
    sourceFormat: string;
    schoolName?: string;
    teacherCount: number;
    classCount: number;
    subjectCount: number;
    lessonCardCount: number;
    scheduledItemCount: number;
    totalWeeklyPeriods: number;
    unplacedCount: number;
    conflictCount: number;
  };
}

function inferTahapFromClass(shortName: string, fullName: string, grade?: unknown): TahapType {
  const probe = `${String(grade ?? '')} ${shortName} ${fullName}`.trim();
  const digitMatch = /\b([1-6])/.exec(probe) || /([1-6])/.exec(shortName);
  if (digitMatch) {
    const year = Number(digitMatch[1]);
    if (year <= 1) return 1;
    if (year <= 3) return 2;
    return 3;
  }
  return 1;
}

function sanitizeId(prefix: string, rawId: string, idx: number): string {
  const cleaned = rawId
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return cleaned ? `${prefix}_${cleaned}` : `${prefix}_${idx + 1}`;
}

function normalizeTimeHHMM(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const match = /^(\d{1,2}):(\d{2})/.exec(trimmed);
  if (!match) return fallback;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function buildTahapConfigsFromAscPeriods(
  normalized: NormalizedTimetable,
  existingTahapConfigs: TahapPeriodConfig[],
  useAscPeriodTimes: boolean
): TahapPeriodConfig[] {
  if (!useAscPeriodTimes || normalized.periods.length === 0) {
    return existingTahapConfigs;
  }

  const ascPeriods: PeriodSlot[] = normalized.periods
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((p, idx) => {
      const code = (p.short || p.name || String(idx + 1)).trim();
      const lower = `${p.name} ${p.short}`.toLowerCase();
      const isBreak = lower.includes('rehat') || lower.includes('break') || lower.includes('recess');
      const fallbackHour = 7 + Math.floor((idx * 30 + 30) / 60);
      const fallbackMin = (idx * 30 + 30) % 60;
      const endTotal = idx * 30 + 60;
      const fallbackEndHour = 7 + Math.floor(endTotal / 60);
      const fallbackEndMin = endTotal % 60;
      const startTime = normalizeTimeHHMM(
        p.startTime,
        `${String(fallbackHour).padStart(2, '0')}:${String(fallbackMin).padStart(2, '0')}`
      );
      const endTime = normalizeTimeHHMM(
        p.endTime,
        `${String(fallbackEndHour).padStart(2, '0')}:${String(fallbackEndMin).padStart(2, '0')}`
      );

      return {
        id: `asc_p_${idx + 1}`,
        code,
        label: p.name || `Waktu ${code}`,
        startTime,
        endTime,
        ...(isBreak ? { isBreak: true } : {}),
      };
    });

  if (ascPeriods.filter((p) => !p.isBreak).length === 0) {
    return existingTahapConfigs;
  }

  return existingTahapConfigs.map((cfg) => ({
    ...cfg,
    periods: ascPeriods.map((p) => ({
      ...p,
      id: `t${cfg.tahap}_${p.id}`,
    })),
  }));
}

/**
 * Converts a parsed aSc TimeTables NormalizedTimetable into the application's native state structures.
 */
export function convertAscTimetableToAppBundle(
  normalized: NormalizedTimetable,
  existingTahapConfigs: TahapPeriodConfig[],
  options?: { useAscPeriodTimes?: boolean }
): AscAppImportBundle {
  const useAscPeriodTimes = options?.useAscPeriodTimes ?? false;
  const targetTahapConfigs = buildTahapConfigsFromAscPeriods(
    normalized,
    existingTahapConfigs,
    useAscPeriodTimes
  );

  // 1. Teachers
  const teacherIdMap = new Map<string, string>();
  const teachers: Teacher[] = normalized.teachers.map((t, idx) => {
    const appId = sanitizeId('t_asc', t.id, idx);
    teacherIdMap.set(t.id, appId);
    const shortName = (t.short || t.name || `G${idx + 1}`).trim();
    const fullName = (t.name || t.short || `Guru ${idx + 1}`).trim();
    return {
      id: appId,
      fullName,
      shortName,
      timeOff: [],
    };
  });

  // 2. Subjects
  const subjectIdMap = new Map<string, string>();
  const subjects: Subject[] = normalized.subjects.map((s, idx) => {
    const appId = sanitizeId('s_asc', s.id, idx);
    subjectIdMap.set(s.id, appId);
    const shortName = (s.short || s.name || `SUB${idx + 1}`).trim();
    const fullName = (s.name || s.short || `Subjek ${idx + 1}`).trim();
    return {
      id: appId,
      shortName,
      fullName,
      color: SUBJECT_COLOR_PALETTE[idx % SUBJECT_COLOR_PALETTE.length],
      timeOff: [],
    };
  });

  // 3. Classes
  const classIdMap = new Map<string, string>();
  const classes: SchoolClass[] = normalized.classes.map((c, idx) => {
    const appId = sanitizeId('c_asc', c.id, idx);
    classIdMap.set(c.id, appId);
    const shortName = (c.short || c.name || `K${idx + 1}`).trim();
    const name = (c.name || c.short || `Kelas ${idx + 1}`).trim();
    const rawTeacherId = c.meta?.teacherId ? String(c.meta.teacherId) : '';
    const mappedTeacherId = teacherIdMap.get(rawTeacherId) || '';
    const tahap = inferTahapFromClass(shortName, name, c.meta?.grade);
    return {
      id: appId,
      shortName,
      name,
      tahap,
      classTeacherId: mappedTeacherId,
      timeOff: [],
    };
  });

  const classByAppId = new Map(classes.map((c) => [c.id, c]));
  const tahapConfigByTahap = new Map(targetTahapConfigs.map((cfg) => [cfg.tahap, cfg]));

  // Map aSc cards by lessonId for accurate block & schedule reconstruction
  const cardsByLessonId = new Map<string, NormalizedTimetable['cards']>();
  for (const card of normalized.cards) {
    const list = cardsByLessonId.get(card.lessonId) ?? [];
    list.push(card);
    cardsByLessonId.set(card.lessonId, list);
  }

  // 4. Lesson Cards (merge multiple aSc lessons with identical classIds + subjectId + teacherIds)
  interface MergedCardBucket {
    id: string;
    classIds: string[];
    subjectId: string;
    teacherIds: string[];
    blocks: number[];
    sourceLessonIds: string[];
  }

  const bucketByKey = new Map<string, MergedCardBucket>();
  const lessonToAppCardId = new Map<string, string>();
  let cardSeq = 1;

  for (const lesson of normalized.lessons) {
    const mappedSubjectId = subjectIdMap.get(lesson.subjectId);
    const mappedClassIds = lesson.classIds
      .map((cid) => classIdMap.get(cid))
      .filter((id): id is string => Boolean(id));
    const mappedTeacherIds = lesson.teacherIds
      .map((tid) => teacherIdMap.get(tid))
      .filter((id): id is string => Boolean(id));

    if (!mappedSubjectId || mappedClassIds.length === 0) continue;

    const lessonCardsPlaced = cardsByLessonId.get(lesson.id) ?? [];
    const duration = Math.max(1, lesson.durationPeriods || 1);

    // Derive session blocks for this aSc lesson
    const lessonBlocks: number[] = [];
    if (lessonCardsPlaced.length > 0) {
      for (const placedCard of lessonCardsPlaced) {
        const dayCount = Math.max(1, placedCard.dayIndices.length);
        for (let d = 0; d < dayCount; d++) {
          lessonBlocks.push(Math.max(1, placedCard.durationPeriods || duration));
        }
      }
    } else {
      const rawCount = Number(lesson.raw?.count);
      const rawPeriodsPerWeek = Number(lesson.raw?.periodsperweek);
      let sessionCount = 1;
      if (Number.isFinite(rawCount) && rawCount > 0) {
        sessionCount = Math.round(rawCount);
      } else if (Number.isFinite(rawPeriodsPerWeek) && rawPeriodsPerWeek > 0) {
        sessionCount = Math.max(1, Math.round(rawPeriodsPerWeek / duration));
      } else {
        sessionCount = Math.max(1, lesson.targetWeeklyCount);
      }
      for (let i = 0; i < sessionCount; i++) {
        lessonBlocks.push(duration);
      }
    }

    const bucketKey = [
      [...mappedClassIds].sort().join(','),
      mappedSubjectId,
      [...mappedTeacherIds].sort().join(','),
    ].join('::');

    let bucket = bucketByKey.get(bucketKey);
    if (!bucket) {
      bucket = {
        id: `lc_asc_${cardSeq++}`,
        classIds: mappedClassIds,
        subjectId: mappedSubjectId,
        teacherIds: mappedTeacherIds,
        blocks: [],
        sourceLessonIds: [],
      };
      bucketByKey.set(bucketKey, bucket);
    }

    bucket.blocks.push(...lessonBlocks);
    bucket.sourceLessonIds.push(lesson.id);
    lessonToAppCardId.set(lesson.id, bucket.id);
  }

  const lessonCards: LessonCard[] = Array.from(bucketByKey.values()).map((b) => ({
    id: b.id,
    classId: b.classIds[0],
    ...(b.classIds.length > 1 ? { joinedClassIds: b.classIds } : {}),
    subjectId: b.subjectId,
    teacherIds: b.teacherIds,
    blocks: b.blocks.sort((a, c) => c - a),
  }));

  // 5. Scheduled Items from aSc Cards
  const ascTeachingPeriodIds = normalized.periods
    .slice()
    .sort((a, b) => a.index - b.index)
    .filter((p) => {
      const lower = `${p.name} ${p.short}`.toLowerCase();
      return !lower.includes('rehat') && !lower.includes('break') && !lower.includes('recess');
    })
    .map((p) => p.id);

  const scheduledItems: ScheduledItem[] = [];
  let schedSeq = 1;

  for (const card of normalized.cards) {
    const appLessonCardId = lessonToAppCardId.get(card.lessonId);
    const mappedSubjectId = subjectIdMap.get(card.subjectId);
    const mappedClassIds = card.classIds
      .map((cid) => classIdMap.get(cid))
      .filter((id): id is string => Boolean(id));
    const mappedTeacherIds = card.teacherIds
      .map((tid) => teacherIdMap.get(tid))
      .filter((id): id is string => Boolean(id));

    if (!appLessonCardId || !mappedSubjectId || mappedClassIds.length === 0) continue;

    const teachingPosFromAsc = ascTeachingPeriodIds.indexOf(card.periodId);
    const fallbackPeriodIdx = Math.max(0, (card.periodIndex || 1) - 1);
    const duration = Math.max(1, card.durationPeriods || 1);

    for (const dayIdx of card.dayIndices) {
      if (dayIdx < 0 || dayIdx >= DAY_KEYS.length) continue;
      const day = DAY_KEYS[dayIdx];
      const joinGroupId =
        mappedClassIds.length > 1 ? `asc_jg_${card.id}_${day}` : undefined;

      for (const appClassId of mappedClassIds) {
        const cls = classByAppId.get(appClassId);
        if (!cls) continue;

        const cfg = tahapConfigByTahap.get(cls.tahap) ?? targetTahapConfigs[0];
        const teachingSlots = (cfg?.periods ?? []).filter((p) => !p.isBreak);
        if (teachingSlots.length === 0) continue;

        // Try direct code match first, else map by teaching period ordinal position
        let startIdx = teachingSlots.findIndex(
          (p) =>
            p.code.toLowerCase() === card.periodName.toLowerCase() ||
            p.code.toLowerCase() === card.periodId.toLowerCase()
        );
        if (startIdx === -1) {
          const ordinal = teachingPosFromAsc >= 0 ? teachingPosFromAsc : fallbackPeriodIdx;
          startIdx = Math.min(Math.max(0, ordinal), Math.max(0, teachingSlots.length - duration));
        }

        const spannedSlots = teachingSlots.slice(startIdx, startIdx + duration);
        if (spannedSlots.length === 0) continue;

        scheduledItems.push({
          id: `si_asc_${schedSeq++}`,
          lessonCardId: appLessonCardId,
          classId: appClassId,
          ...(mappedClassIds.length > 1 ? { joinedClassIds: mappedClassIds, joinGroupId } : {}),
          subjectId: mappedSubjectId,
          teacherIds: mappedTeacherIds,
          day,
          startPeriodCode: spannedSlots[0].code,
          duration: spannedSlots.length,
          periodCodes: spannedSlots.map((p) => p.code),
          startTime: spannedSlots[0].startTime,
          endTime: spannedSlots[spannedSlots.length - 1].endTime,
          ...(card.locked ? { isLocked: true } : {}),
        });
      }
    }
  }

  const totalWeeklyPeriods = lessonCards.reduce(
    (sum, c) => sum + c.blocks.reduce((a, b) => a + b, 0) * (c.joinedClassIds?.length || 1),
    0
  );

  return {
    teachers,
    classes,
    subjects,
    lessonCards,
    scheduledItems,
    tahapConfigs: targetTahapConfigs,
    summary: {
      sourceFormat: normalized.metadata.sourceFormat,
      schoolName: normalized.metadata.schoolName,
      teacherCount: teachers.length,
      classCount: classes.length,
      subjectCount: subjects.length,
      lessonCardCount: lessonCards.length,
      scheduledItemCount: scheduledItems.length,
      totalWeeklyPeriods,
      unplacedCount: normalized.unplacedLessons.length,
      conflictCount: normalized.conflicts.length,
    },
  };
}
