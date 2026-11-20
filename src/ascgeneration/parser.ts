import { decodeBitmask, formatMaskLabels, masksOverlap } from './bitmask.ts';
import type {
  AscCardRow,
  AscClassRow,
  AscClassroomRow,
  AscDaysDefRow,
  AscDbiAccessorRes,
  AscGroupRow,
  AscInputFormat,
  AscLessonRow,
  AscPeriodRow,
  AscRawTable,
  AscSubjectRow,
  AscTeacherRow,
  AscWeeksDefRow,
  BootstrapMetadata,
  HarDiscoveredEndpoint,
  NormalizedCard,
  NormalizedDay,
  NormalizedEntity,
  NormalizedGroup,
  NormalizedLesson,
  NormalizedPeriod,
  NormalizedTimetable,
  NormalizedWeek,
  ResourceConflict,
  UnplacedLessonDiagnostic,
} from './types.ts';

const DEFAULT_DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DEFAULT_DAY_SHORTS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function toStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return [];
    return trimmed.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  }
  if (val !== undefined && val !== null && val !== '') {
    return [String(val)];
  }
  return [];
}

function toNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function getTableRows(table: AscRawTable | undefined): Record<string, unknown>[] {
  if (!table) return [];
  if (Array.isArray(table.data_rows)) return table.data_rows;
  if (Array.isArray(table.rows)) return table.rows;
  return [];
}

function decodeBase64Utf8(b64: string): string {
  try {
    if (typeof atob === 'function') {
      const binary = atob(b64);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
  } catch {
    // Fallback below
  }
  return b64;
}

/**
 * Extracts balanced JSON starting from a key like `"dbiAccessorRes"` or `"tables"`.
 */
function extractJsonObjectAroundKey(source: string, markerRegex: RegExp): unknown | null {
  const match = markerRegex.exec(source);
  if (!match || match.index === undefined) return null;

  let start = match.index;
  while (start >= 0 && source[start] !== '{') {
    start--;
  }
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const candidate = source.slice(start, i + 1);
          try {
            return JSON.parse(candidate);
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Resolves a dbiAccessorRes object from various EduPage response envelopes.
 */
export function extractDbiAccessorRes(payload: unknown): AscDbiAccessorRes | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;

  if (Array.isArray(obj.tables)) {
    return obj as AscDbiAccessorRes;
  }

  if (obj.dbiAccessorRes && typeof obj.dbiAccessorRes === 'object') {
    const inner = obj.dbiAccessorRes as Record<string, unknown>;
    if (Array.isArray(inner.tables)) {
      return inner as AscDbiAccessorRes;
    }
  }

  if (obj.r && typeof obj.r === 'object') {
    const r = obj.r as Record<string, unknown>;
    if (r.dbiAccessorRes && typeof r.dbiAccessorRes === 'object') {
      const inner = r.dbiAccessorRes as Record<string, unknown>;
      if (Array.isArray(inner.tables)) {
        return inner as AscDbiAccessorRes;
      }
    }
    if (Array.isArray(r.tables)) {
      return r as AscDbiAccessorRes;
    }
  }

  if (obj.ttviewerData && typeof obj.ttviewerData === 'object') {
    return extractDbiAccessorRes(obj.ttviewerData);
  }

  return null;
}

/**
 * Extracts bootstrap secrets (`gsh`, `ttgpid`, `ttNum`) and embedded JSON from EduPage `online.php` HTML.
 */
export function extractOnlineHtmlBootstrap(html: string): {
  gsh?: string;
  ttgpid?: string;
  ttNum?: string;
  schoolName?: string;
  embeddedDbi?: AscDbiAccessorRes | null;
} {
  const gshMatch =
    /(?:gsechash|__gsh|ASC\.gsechash)\s*[:=]\s*["']([a-zA-Z0-9_-]{6,64})["']/i.exec(html) ??
    /"gsh"\s*:\s*"([a-zA-Z0-9_-]{6,64})"/i.exec(html);

  const ttgpidMatch =
    /(?:ttgpid|tt_gpid)\s*[:=]\s*["']?(\d{3,16})["']?/i.exec(html) ??
    /[?&]ttgpid=(\d{3,16})/i.exec(html);

  const ttNumMatch =
    /(?:tt_num|ttNum|def_tt_num)\s*[:=]\s*["']?(\d{1,12})["']?/i.exec(html);

  const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
  const schoolName = titleMatch ? titleMatch[1].replace(/\s*[-|].*$/, '').trim() : undefined;

  const embeddedObj =
    extractJsonObjectAroundKey(html, /"dbiAccessorRes"\s*:/) ??
    extractJsonObjectAroundKey(html, /"tables"\s*:\s*\[/);

  return {
    gsh: gshMatch?.[1],
    ttgpid: ttgpidMatch?.[1],
    ttNum: ttNumMatch?.[1],
    schoolName,
    embeddedDbi: extractDbiAccessorRes(embeddedObj),
  };
}

/**
 * Lightweight zero-dependency parser for aSc TimeTables `.xml` exports.
 */
export function parseAscXmlToDbi(xmlText: string): AscDbiAccessorRes {
  const parseAttrs = (attrText: string): Record<string, string> => {
    const attrs: Record<string, string> = {};
    const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
    let match: RegExpExecArray | null;
    while ((match = attrRegex.exec(attrText)) !== null) {
      attrs[match[1]] = match[2]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"');
    }
    return attrs;
  };

  const extractRows = (tagName: string): Record<string, unknown>[] => {
    const rows: Record<string, unknown>[] = [];
    const tagRegex = new RegExp(`<${tagName}\\b([^/>]*?)(?:/>|>[\\s\\S]*?</${tagName}>)`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(xmlText)) !== null) {
      const attrs = parseAttrs(match[1]);
      const row: Record<string, unknown> = { ...attrs };
      for (const arrayKey of ['teacherids', 'classids', 'groupids', 'classroomids', 'studentids', 'vals']) {
        if (typeof row[arrayKey] === 'string') {
          row[arrayKey] = (row[arrayKey] as string)
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);
        }
      }
      if (!row.id && row.period) {
        row.id = String(row.period);
      }
      if (row.daysdef && !row.days) row.days = row.daysdef;
      if (row.weeksdef && !row.weeks) row.weeks = row.weeksdef;
      if (row.termsdef && !row.terms) row.terms = row.termsdef;
      rows.push(row);
    }
    return rows;
  };

  return {
    tables: [
      { id: 'periods', data_rows: extractRows('period') },
      { id: 'daysdefs', data_rows: extractRows('daysdef') },
      { id: 'weeksdefs', data_rows: extractRows('weeksdef') },
      { id: 'termsdefs', data_rows: extractRows('termsdef') },
      { id: 'subjects', data_rows: extractRows('subject') },
      { id: 'teachers', data_rows: extractRows('teacher') },
      { id: 'classes', data_rows: extractRows('class') },
      { id: 'classrooms', data_rows: extractRows('classroom') },
      { id: 'groups', data_rows: extractRows('group') },
      { id: 'lessons', data_rows: extractRows('lesson') },
      { id: 'cards', data_rows: extractRows('card') },
    ],
  };
}

/**
 * Inspects a browser HAR capture to discover EduPage endpoints, tokens, and timetable payloads.
 */
export function parseHarCapture(harObj: Record<string, unknown>): {
  dbi: AscDbiAccessorRes | null;
  discoveredEndpoints: HarDiscoveredEndpoint[];
  ttgpid?: string;
  ttNum?: string;
  gsh?: string;
  schoolName?: string;
} {
  const log = harObj.log as Record<string, unknown> | undefined;
  const entries = Array.isArray(log?.entries) ? (log.entries as Record<string, unknown>[]) : [];

  const discoveredEndpoints: HarDiscoveredEndpoint[] = [];
  let bestDbi: AscDbiAccessorRes | null = null;
  let bestScore = -1;
  let discoveredTtgpid: string | undefined;
  let discoveredTtNum: string | undefined;
  let discoveredGsh: string | undefined;
  let discoveredSchoolName: string | undefined;

  for (const entry of entries) {
    const req = (entry.request ?? {}) as Record<string, unknown>;
    const res = (entry.response ?? {}) as Record<string, unknown>;
    const url = String(req.url ?? '');
    const method = String(req.method ?? 'GET');
    const status = Number(res.status ?? 0);
    const content = (res.content ?? {}) as Record<string, unknown>;
    const mimeType = String(content.mimeType ?? '');

    const isRelevant =
      /edupage|regulartt|maindbi|ttviewer|online\.php|ttgen|dbiAccessor/i.test(url) ||
      /regulartt|dbiAccessorRes/i.test(String(content.text ?? '').slice(0, 1200));

    if (!isRelevant) continue;

    let funcName: string | undefined;
    let entryTtgpid: string | undefined;
    let entryGsh: string | undefined;

    try {
      const parsedUrl = new URL(url);
      funcName = parsedUrl.searchParams.get('__func') ?? undefined;
      entryTtgpid = parsedUrl.searchParams.get('ttgpid') ?? undefined;
      if (entryTtgpid && !discoveredTtgpid) discoveredTtgpid = entryTtgpid;
    } catch {
      const ttgpidM = /[?&]ttgpid=(\d+)/i.exec(url);
      if (ttgpidM) {
        entryTtgpid = ttgpidM[1];
        if (!discoveredTtgpid) discoveredTtgpid = entryTtgpid;
      }
      const funcM = /[?&]__func=([^&]+)/i.exec(url);
      if (funcM) funcName = funcM[1];
    }

    const postData = (req.postData ?? {}) as Record<string, unknown>;
    const postText = String(postData.text ?? '');
    if (postText) {
      try {
        const postJson = JSON.parse(postText) as Record<string, unknown>;
        if (typeof postJson.__gsh === 'string') {
          entryGsh = postJson.__gsh;
          if (!discoveredGsh) discoveredGsh = entryGsh;
        }
        if (Array.isArray(postJson.__args) && postJson.__args[1] && !discoveredTtNum) {
          discoveredTtNum = String(postJson.__args[1]);
        }
      } catch {
        // Ignore non-JSON postData
      }
    }

    let rawText = String(content.text ?? '');
    if (rawText && content.encoding === 'base64') {
      rawText = decodeBase64Utf8(rawText);
    }

    let candidateDbi: AscDbiAccessorRes | null = null;

    if (rawText) {
      const trimmed = rawText.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsedJson = JSON.parse(trimmed);
          candidateDbi = extractDbiAccessorRes(parsedJson);
        } catch {
          // Ignore malformed JSON
        }
      } else if (/<html|<!doctype|<script/i.test(trimmed)) {
        const bootstrap = extractOnlineHtmlBootstrap(trimmed);
        if (bootstrap.gsh && !discoveredGsh) discoveredGsh = bootstrap.gsh;
        if (bootstrap.ttgpid && !discoveredTtgpid) discoveredTtgpid = bootstrap.ttgpid;
        if (bootstrap.ttNum && !discoveredTtNum) discoveredTtNum = bootstrap.ttNum;
        if (bootstrap.schoolName && !discoveredSchoolName) discoveredSchoolName = bootstrap.schoolName;
        candidateDbi = bootstrap.embeddedDbi ?? null;
      }
    }

    const tableCount = candidateDbi?.tables?.length ?? 0;
    const score = (candidateDbi?.tables ?? []).reduce((sum, t) => sum + getTableRows(t).length, 0);

    if (candidateDbi && score > bestScore) {
      bestScore = score;
      bestDbi = candidateDbi;
    }

    discoveredEndpoints.push({
      method,
      url,
      status,
      mimeType,
      funcName,
      ttgpid: entryTtgpid,
      gsh: entryGsh,
      hasTimetableData: Boolean(candidateDbi && tableCount > 0),
      tableCount,
    });
  }

  return {
    dbi: bestDbi,
    discoveredEndpoints,
    ttgpid: discoveredTtgpid,
    ttNum: discoveredTtNum,
    gsh: discoveredGsh,
    schoolName: discoveredSchoolName,
  };
}

/**
 * Normalizes a `dbiAccessorRes` payload into rich relational entities, decoded bitmasks,
 * unplaced lesson diagnostics, and resource collision reports.
 */
export function normalizeDbiTables(
  dbi: AscDbiAccessorRes,
  partialMeta: Partial<BootstrapMetadata> = {}
): NormalizedTimetable {
  const tableMap = new Map<string, Record<string, unknown>[]>();
  const tableCounts: Record<string, number> = {};

  for (const table of dbi.tables ?? []) {
    const id = String(table.id ?? table.def?.id ?? '').toLowerCase();
    if (!id) continue;
    const rows = getTableRows(table);
    tableMap.set(id, rows);
    tableCounts[id] = rows.length;
  }

  const rawPeriods = (tableMap.get('periods') ?? []) as unknown as AscPeriodRow[];
  const rawDaysDefs = (tableMap.get('daysdefs') ?? []) as unknown as AscDaysDefRow[];
  const rawWeeksDefs = (tableMap.get('weeksdefs') ?? []) as unknown as AscWeeksDefRow[];
  const rawSubjects = (tableMap.get('subjects') ?? []) as unknown as AscSubjectRow[];
  const rawTeachers = (tableMap.get('teachers') ?? []) as unknown as AscTeacherRow[];
  const rawClasses = (tableMap.get('classes') ?? []) as unknown as AscClassRow[];
  const rawClassrooms = (tableMap.get('classrooms') ?? []) as unknown as AscClassroomRow[];
  const rawGroups = (tableMap.get('groups') ?? []) as unknown as AscGroupRow[];
  const rawLessons = (tableMap.get('lessons') ?? []) as unknown as AscLessonRow[];
  const rawCards = (tableMap.get('cards') ?? []) as unknown as AscCardRow[];

  // 1. Normalize Periods
  const periods: NormalizedPeriod[] = rawPeriods
    .map((p, idx) => {
      const pNum = toNumber(p.period ?? p.id, idx + 1);
      return {
        id: String(p.id ?? p.period ?? idx + 1),
        index: pNum,
        name: String(p.name ?? `Period ${pNum}`),
        short: String(p.short ?? p.name ?? String(pNum)),
        startTime: String(p.starttime ?? ''),
        endTime: String(p.endtime ?? ''),
      };
    })
    .sort((a, b) => a.index - b.index);

  const periodById = new Map<string, NormalizedPeriod>();
  for (const p of periods) {
    periodById.set(p.id, p);
    periodById.set(String(p.index), p);
  }

  // 2. Normalize Days from daysdefs
  const singleDayDefs = rawDaysDefs.filter((d) => {
    const mask = d.vals?.[0] ?? d.val ?? '';
    return /^[01]+$/.test(mask) && mask.split('').filter((c) => c === '1').length === 1;
  });

  let days: NormalizedDay[] = [];
  if (singleDayDefs.length > 0) {
    days = singleDayDefs
      .map((d) => {
        const mask = d.vals?.[0] ?? d.val ?? '';
        const idx = mask.indexOf('1');
        return {
          index: idx,
          name: String(d.name ?? DEFAULT_DAY_NAMES[idx] ?? `Day ${idx + 1}`),
          short: String(d.short ?? DEFAULT_DAY_SHORTS[idx] ?? `D${idx + 1}`),
          mask,
        };
      })
      .sort((a, b) => a.index - b.index);
  } else {
    let maxDayBits = 5;
    for (const c of rawCards) {
      const decoded = decodeBitmask(c.days, 5);
      if (decoded.bitLength > maxDayBits) maxDayBits = decoded.bitLength;
    }
    days = Array.from({ length: maxDayBits }, (_, idx) => ({
      index: idx,
      name: DEFAULT_DAY_NAMES[idx] ?? `Day ${idx + 1}`,
      short: DEFAULT_DAY_SHORTS[idx] ?? `D${idx + 1}`,
      mask: Array.from({ length: maxDayBits }, (__, j) => (j === idx ? '1' : '0')).join(''),
    }));
  }

  // 3. Normalize Weeks from weeksdefs
  const singleWeekDefs = rawWeeksDefs.filter((w) => {
    const mask = w.vals?.[0] ?? w.val ?? '';
    return /^[01]+$/.test(mask) && mask.split('').filter((c) => c === '1').length === 1;
  });

  const weeks: NormalizedWeek[] =
    singleWeekDefs.length > 0
      ? singleWeekDefs
          .map((w) => {
            const mask = w.vals?.[0] ?? w.val ?? '';
            const idx = mask.indexOf('1');
            return {
              id: String(w.id),
              index: idx,
              name: String(w.name ?? `Week ${idx + 1}`),
              short: String(w.short ?? `W${idx + 1}`),
              mask,
            };
          })
          .sort((a, b) => a.index - b.index)
      : [
          {
            id: 'w1',
            index: 0,
            name: 'All Weeks',
            short: 'All',
            mask: '1',
          },
        ];

  // 4. Normalize Core Entities
  const subjects: NormalizedEntity[] = rawSubjects.map((s) => ({
    id: String(s.id),
    name: String(s.name ?? s.short ?? s.id),
    short: String(s.short ?? s.name ?? s.id),
    color: s.color,
  }));

  const teachers: NormalizedEntity[] = rawTeachers.map((t) => {
    const fullName =
      t.name || [t.firstname, t.lastname].filter(Boolean).join(' ').trim() || t.short || String(t.id);
    return {
      id: String(t.id),
      name: fullName,
      short: String(t.short ?? fullName),
      color: t.color,
      meta: { gender: t.gender },
    };
  });

  const classes: NormalizedEntity[] = rawClasses.map((c) => ({
    id: String(c.id),
    name: String(c.name ?? c.short ?? c.id),
    short: String(c.short ?? c.name ?? c.id),
    meta: { grade: c.grade, homeroomTeacherId: c.teacherid },
  }));

  const classrooms: NormalizedEntity[] = rawClassrooms.map((r) => ({
    id: String(r.id),
    name: String(r.name ?? r.short ?? r.id),
    short: String(r.short ?? r.name ?? r.id),
    meta: { capacity: r.capacity, buildingId: r.buildingid },
  }));

  const groups: NormalizedGroup[] = rawGroups.map((g) => ({
    id: String(g.id),
    name: String(g.name ?? g.id),
    classId: String(g.classid ?? ''),
    entireClass: g.entireclass === true || g.entireclass === '1' || g.entireclass === 'true',
  }));

  const subjectMap = new Map(subjects.map((s) => [s.id, s]));
  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  const classMap = new Map(classes.map((c) => [c.id, c]));
  const classroomMap = new Map(classrooms.map((r) => [r.id, r]));
  const groupMap = new Map(groups.map((g) => [g.id, g]));

  // 5. Normalize Lessons
  const lessonsMap = new Map<string, NormalizedLesson>();
  const lessons: NormalizedLesson[] = rawLessons.map((l) => {
    const subj = subjectMap.get(String(l.subjectid ?? ''));
    const teacherIds = toStringArray(l.teacherids);
    const classIds = toStringArray(l.classids);
    const groupIds = toStringArray(l.groupids);
    const classroomIds = toStringArray(l.classroomids);

    const durationPeriods = Math.max(
      1,
      toNumber(l.durationperiods ?? l.periodspercard, 1)
    );
    const targetWeeklyCount = Math.max(
      1,
      toNumber(l.count ?? l.periodsperweek, 1)
    );

    const normalized: NormalizedLesson = {
      id: String(l.id),
      subjectId: String(l.subjectid ?? ''),
      subjectName: subj?.name ?? String(l.subjectid ?? 'Unknown Subject'),
      subjectShort: subj?.short ?? subj?.name ?? String(l.subjectid ?? '?'),
      subjectColor: subj?.color,
      teacherIds,
      teacherNames: teacherIds.map((id) => teacherMap.get(id)?.name ?? id),
      teacherShorts: teacherIds.map((id) => teacherMap.get(id)?.short ?? id),
      classIds,
      classNames: classIds.map((id) => classMap.get(id)?.name ?? id),
      groupIds,
      groupNames: groupIds.map((id) => groupMap.get(id)?.name ?? id),
      classroomIds,
      classroomNames: classroomIds.map((id) => classroomMap.get(id)?.name ?? id),
      targetWeeklyCount,
      placedCardCount: 0,
      durationPeriods,
      raw: l,
    };

    lessonsMap.set(normalized.id, normalized);
    return normalized;
  });

  // 6. Normalize Cards & Decode Bitmasks
  const dayNamesLookup = days.map((d) => d.name);
  const weekNamesLookup = weeks.map((w) => w.name);

  const cards: NormalizedCard[] = rawCards.map((c) => {
    const lesson = lessonsMap.get(String(c.lessonid));
    if (lesson) {
      lesson.placedCardCount += 1;
    }

    const periodObj = periodById.get(String(c.period)) ?? {
      id: String(c.period),
      index: toNumber(c.period, 0),
      name: `Period ${c.period}`,
      short: String(c.period),
      startTime: '',
      endTime: '',
    };

    const dayInfo = formatMaskLabels(c.days, dayNamesLookup, 'Day');
    const weekInfo = formatMaskLabels(c.weeks, weekNamesLookup, 'Week');
    const termsInfo = decodeBitmask(c.terms, 1);

    const cardClassroomIds = toStringArray(c.classroomids);
    const effectiveClassroomIds =
      cardClassroomIds.length > 0 ? cardClassroomIds : lesson?.classroomIds ?? [];

    return {
      id: String(c.id),
      lessonId: String(c.lessonid),
      subjectId: lesson?.subjectId ?? '',
      subjectName: lesson?.subjectName ?? `Lesson ${c.lessonid}`,
      subjectShort: lesson?.subjectShort ?? `L${c.lessonid}`,
      subjectColor: lesson?.subjectColor,
      teacherIds: lesson?.teacherIds ?? [],
      teacherNames: lesson?.teacherNames ?? [],
      teacherShorts: lesson?.teacherShorts ?? [],
      classIds: lesson?.classIds ?? [],
      classNames: lesson?.classNames ?? [],
      groupIds: lesson?.groupIds ?? [],
      groupNames: lesson?.groupNames ?? [],
      classroomIds: effectiveClassroomIds,
      classroomNames: effectiveClassroomIds.map((id) => classroomMap.get(id)?.name ?? id),
      periodId: periodObj.id,
      periodIndex: periodObj.index,
      periodName: periodObj.name,
      startTime: periodObj.startTime,
      endTime: periodObj.endTime,
      durationPeriods: lesson?.durationPeriods ?? 1,
      daysMask: dayInfo.normalizedMask,
      dayIndices: dayInfo.indices,
      dayNames: dayInfo.names,
      weeksMask: weekInfo.normalizedMask,
      weekIndices: weekInfo.indices,
      weekNames: weekInfo.names,
      termsMask: termsInfo.normalizedMask,
      locked: c.locked === true || c.locked === '1' || c.locked === 'true',
      raw: c,
    };
  });

  // 7. Compute Unplaced Lesson Diagnostics
  const unplacedLessons: UnplacedLessonDiagnostic[] = lessons
    .filter((l) => l.placedCardCount < l.targetWeeklyCount)
    .map((l) => ({
      lessonId: l.id,
      subjectName: l.subjectName,
      classNames: l.classNames,
      teacherNames: l.teacherNames,
      targetCount: l.targetWeeklyCount,
      placedCount: l.placedCardCount,
      missingCount: l.targetWeeklyCount - l.placedCardCount,
    }));

  // 8. Compute Resource Conflicts
  const conflicts: ResourceConflict[] = [];
  const seenConflictKeys = new Set<string>();

  interface SlotOccupant {
    card: NormalizedCard;
    dayIdx: number;
    periodId: string;
  }

  const slotBuckets = new Map<string, SlotOccupant[]>();
  for (const card of cards) {
    for (const dayIdx of card.dayIndices) {
      for (let offset = 0; offset < card.durationPeriods; offset++) {
        const targetPeriod =
          periods.find((p) => p.index === card.periodIndex + offset) ??
          (offset === 0 ? { id: card.periodId, name: card.periodName } : undefined);
        if (!targetPeriod) continue;

        const key = `${dayIdx}::${targetPeriod.id}`;
        const list = slotBuckets.get(key) ?? [];
        list.push({ card, dayIdx, periodId: targetPeriod.id });
        slotBuckets.set(key, list);
      }
    }
  }

  for (const [, occupants] of slotBuckets.entries()) {
    if (occupants.length < 2) continue;

    for (let i = 0; i < occupants.length; i++) {
      for (let j = i + 1; j < occupants.length; j++) {
        const a = occupants[i].card;
        const b = occupants[j].card;
        if (a.id === b.id) continue;

        if (!masksOverlap(a.weeksMask, b.weeksMask)) continue;

        const dayIdx = occupants[i].dayIdx;
        const periodId = occupants[i].periodId;
        const dayName = days.find((d) => d.index === dayIdx)?.name ?? DEFAULT_DAY_NAMES[dayIdx] ?? `Day ${dayIdx + 1}`;
        const periodName = periodById.get(periodId)?.name ?? `Period ${periodId}`;

        for (const tId of a.teacherIds) {
          if (b.teacherIds.includes(tId)) {
            const pairKey = ['teacher', tId, dayIdx, periodId, [a.id, b.id].sort().join(',')].join(':');
            if (!seenConflictKeys.has(pairKey)) {
              seenConflictKeys.add(pairKey);
              const tName = teacherMap.get(tId)?.name ?? tId;
              conflicts.push({
                id: pairKey,
                resourceType: 'teacher',
                resourceId: tId,
                resourceName: tName,
                dayIndex: dayIdx,
                dayName,
                periodId,
                periodName,
                weekOverlap: a.weeksMask || b.weeksMask || 'all',
                cardIds: [a.id, b.id],
                summary: `Teacher ${tName} double-booked in ${a.subjectShort} (${a.classNames.join('/')}) and ${b.subjectShort} (${b.classNames.join('/')})`,
              });
            }
          }
        }

        for (const rId of a.classroomIds) {
          if (b.classroomIds.includes(rId)) {
            const pairKey = ['classroom', rId, dayIdx, periodId, [a.id, b.id].sort().join(',')].join(':');
            if (!seenConflictKeys.has(pairKey)) {
              seenConflictKeys.add(pairKey);
              const rName = classroomMap.get(rId)?.name ?? rId;
              conflicts.push({
                id: pairKey,
                resourceType: 'classroom',
                resourceId: rId,
                resourceName: rName,
                dayIndex: dayIdx,
                dayName,
                periodId,
                periodName,
                weekOverlap: a.weeksMask || b.weeksMask || 'all',
                cardIds: [a.id, b.id],
                summary: `Room ${rName} double-booked for ${a.subjectShort} (${a.classNames.join('/')}) and ${b.subjectShort} (${b.classNames.join('/')})`,
              });
            }
          }
        }
      }
    }
  }

  const rawTablesRecord: Record<string, Record<string, unknown>[]> = {};
  for (const [k, v] of tableMap.entries()) {
    rawTablesRecord[k] = v;
  }

  return {
    metadata: {
      sourceFormat: partialMeta.sourceFormat ?? 'dbi-json',
      sourceLabel: partialMeta.sourceLabel ?? 'Parsed dbiAccessorRes Payload',
      ttgpid: partialMeta.ttgpid,
      ttNum: partialMeta.ttNum,
      gsh: partialMeta.gsh,
      dbiTimestamp: dbi.dbi_timestamp,
      schoolName: partialMeta.schoolName,
      discoveredEndpoints: partialMeta.discoveredEndpoints ?? [],
      tableCounts,
    },
    periods,
    days,
    weeks,
    subjects,
    teachers,
    classes,
    classrooms,
    groups,
    lessons,
    cards,
    unplacedLessons,
    conflicts,
    rawTables: rawTablesRecord,
  };
}

/**
 * Universal auto-detecting parser for HAR captures, EduPage RPC JSON, online.php HTML, or aSc XML exports.
 */
export function parseAscPayload(
  rawInput: string,
  sourceLabel = 'Uploaded Capture'
): NormalizedTimetable {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Input payload is empty.');
  }

  if (trimmed.startsWith('<timetable') || (trimmed.startsWith('<?xml') && /<timetable/i.test(trimmed))) {
    const dbi = parseAscXmlToDbi(trimmed);
    return normalizeDbiTables(dbi, {
      sourceFormat: 'asc-xml',
      sourceLabel,
    });
  }

  if (!trimmed.startsWith('{') && !trimmed.startsWith('[') && /<!doctype|<html|<script/i.test(trimmed.slice(0, 1500))) {
    const bootstrap = extractOnlineHtmlBootstrap(trimmed);
    if (!bootstrap.embeddedDbi) {
      throw new Error(
        `Parsed online.php HTML (found gsh=${bootstrap.gsh ?? 'none'}, ttgpid=${bootstrap.ttgpid ?? 'none'}), but no inline dbiAccessorRes/tables JSON was embedded.`
      );
    }
    return normalizeDbiTables(bootstrap.embeddedDbi, {
      sourceFormat: 'online-html',
      sourceLabel,
      gsh: bootstrap.gsh,
      ttgpid: bootstrap.ttgpid,
      ttNum: bootstrap.ttNum,
      schoolName: bootstrap.schoolName,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Unable to parse input as JSON, HAR, HTML, or aSc XML: ${(err as Error).message}`
    );
  }

  const obj = parsedJson as Record<string, unknown>;

  if (obj && typeof obj === 'object' && obj.log && typeof obj.log === 'object') {
    const harResult = parseHarCapture(obj);
    if (!harResult.dbi) {
      const endpointCount = harResult.discoveredEndpoints.length;
      throw new Error(
        `Scanned HAR capture (${endpointCount} EduPage/timetable requests discovered, gsh=${harResult.gsh ?? 'none'}), but none contained a dbiAccessorRes tables payload.`
      );
    }
    return normalizeDbiTables(harResult.dbi, {
      sourceFormat: 'har-capture',
      sourceLabel,
      ttgpid: harResult.ttgpid,
      ttNum: harResult.ttNum,
      gsh: harResult.gsh,
      schoolName: harResult.schoolName,
      discoveredEndpoints: harResult.discoveredEndpoints,
    });
  }

  const dbi = extractDbiAccessorRes(parsedJson);
  if (!dbi) {
    throw new Error(
      'JSON parsed successfully, but no "tables" or "dbiAccessorRes.tables" array was found.'
    );
  }

  const format: AscInputFormat =
    obj && typeof obj === 'object' && 'r' in obj ? 'rpc-envelope' : 'dbi-json';

  return normalizeDbiTables(dbi, {
    sourceFormat: format,
    sourceLabel,
  });
}
