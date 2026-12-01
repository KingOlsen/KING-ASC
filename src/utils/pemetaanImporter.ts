import {
  LessonCard,
  SchoolClass,
  Subject,
  SubjectColorKey,
  TahapType,
  Teacher,
} from '../types/timetable';
import { isSinglePeriodPerDaySubject } from './timetableEngine';

// Public Firestore REST endpoint for https://kingnothing-pemetaan-jw.ai.studio
// Uses Firestore's unauthenticated REST runQuery endpoint directly (no API key required).
const PEMETAAN_FIRESTORE_RUN_QUERY_URL =
  'https://firestore.googleapis.com/v1/projects/true-current-50z9n/databases/ai-studio-sistempemetaanja-8ce11d50-09da-4614-a41c-824b7aa15304/documents:runQuery';

const MAX_JSON_FILE_BYTES = 15 * 1024 * 1024; // 15 MB safety limit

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
  'fuchsia',
  'cyan',
  'slate',
];

const PLACEHOLDER_EMPTY_VALUES = new Set([
  '',
  '-',
  '--',
  '—',
  '–',
  'n/a',
  'na',
  'none',
  'null',
  'undefined',
  'tiada',
  'kosong',
  'belum',
  'belum ditetapkan',
  'tbd',
]);

interface FirestoreValue {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  nullValue?: null;
}

interface FirestoreDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
}

interface FirestoreQueryRow {
  document?: FirestoreDocument;
  readTime?: string;
}

interface RawPemetaanRecord {
  id: string;
  type: string;
  name: string;
  username: string;
  role: string;
  subject: string;
  class_id: string;
  subject_id: string;
  teacher_id: string;
  level: string;
  maxHours: number;
  // Optional extra fields from flexible/categorized/matrix Pemetaan JSON exports
  extraClassHints?: string[];
  extraSubjectHints?: string[];
  extraTeacherRefs?: string[];
  explicitBlocks?: number[];
  explicitPeriods?: number;
  defaultPeriods?: number;
}

export interface PemetaanSchoolProfile {
  id: string;
  schoolCode: string;
  schoolName: string;
}

export interface PemetaanMigratedBundle {
  school: PemetaanSchoolProfile;
  teachers: Teacher[];
  classes: SchoolClass[];
  subjects: Subject[];
  lessonCards: LessonCard[];
  stats: {
    teacherCount: number;
    classCount: number;
    subjectCount: number;
    lessonCardCount: number;
    totalWeeklyPeriods: number;
    skippedAssignments: number;
  };
}

export type PemetaanMigrationMode = 'login' | 'json';

export type PemetaanMigrationStage =
  | 'idle'
  | 'auth'
  | 'fetch'
  | 'delete'
  | 'migrate'
  | 'completed'
  | 'error';

export interface PemetaanMigrationProgress {
  mode: PemetaanMigrationMode;
  stage: PemetaanMigrationStage;
  percent: number;
  phase: string;
  school?: PemetaanSchoolProfile;
  counts: {
    teachers: number;
    classes: number;
    subjects: number;
    lessonCards: number;
  };
  logs: string[];
  errorMessage?: string;
}

function readFsString(
  fields: Record<string, FirestoreValue> | undefined,
  key: string
): string {
  const v = fields?.[key];
  if (!v) return '';
  if (typeof v.stringValue === 'string') return v.stringValue.trim();
  if (typeof v.integerValue === 'string') return v.integerValue.trim();
  if (typeof v.doubleValue === 'number') return String(v.doubleValue);
  return '';
}

function readFsNumber(
  fields: Record<string, FirestoreValue> | undefined,
  key: string
): number {
  const v = fields?.[key];
  if (!v) return 0;
  if (typeof v.doubleValue === 'number') return v.doubleValue;
  if (typeof v.integerValue === 'string') {
    const n = Number(v.integerValue);
    return Number.isFinite(n) ? n : 0;
  }
  if (typeof v.stringValue === 'string') {
    const n = parseFloat(v.stringValue.replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function parseDocToRecord(doc: FirestoreDocument): RawPemetaanRecord {
  const f = doc.fields;
  const fallbackId = doc.name.split('/').pop() || '';
  return {
    id: readFsString(f, 'id') || fallbackId,
    type: readFsString(f, 'type'),
    name: readFsString(f, 'name'),
    username: readFsString(f, 'username'),
    role: readFsString(f, 'role'),
    subject: readFsString(f, 'subject'),
    class_id: readFsString(f, 'class_id'),
    subject_id: readFsString(f, 'subject_id'),
    teacher_id: readFsString(f, 'teacher_id'),
    level: readFsString(f, 'level'),
    maxHours: readFsNumber(f, 'maxHours'),
  };
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeLookupToken(val: string): string {
  return val
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

function isPlaceholderValue(val: string): boolean {
  return PLACEHOLDER_EMPTY_VALUES.has(val.trim().toLowerCase());
}

function stripHonorifics(name: string): string {
  return name
    .toUpperCase()
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(
      /^(CIKGU|CG\.?|USTAZAH|USTAZ|UST\.?|PUAN|PN\.?|ENCIK|EN\.?|CIK|DR\.?|HJ\.?|HJH\.?|DATO'?|DATIN|TN\.?|TUAN)\s+/g,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function stripPatronymic(name: string): string {
  return stripHonorifics(name)
    .replace(/\s+(BIN|BINTI|BT\.?|B\.?|A\/L|A\/P|ANAK)\s+.*$/i, '')
    .trim();
}

function safeString(val: unknown, maxLen = 200): string {
  if (typeof val === 'string') return val.trim().slice(0, maxLen);
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return '';
}

function safeNumber(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const match = val.replace(',', '.').match(/\d+(\.\d+)?/);
    if (!match) return 0;
    const n = parseFloat(match[0]);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Finds the first matching property value on an object using normalized keys
 * (case-insensitive, ignoring underscores/spaces/hyphens).
 */
function getByAliases(
  obj: Record<string, unknown>,
  aliases: string[]
): unknown {
  const aliasSet = new Set(aliases.map(normalizeKey));
  for (const [k, v] of Object.entries(obj)) {
    if (aliasSet.has(normalizeKey(k)) && v !== undefined && v !== null && v !== '') {
      return v;
    }
  }
  return undefined;
}

/**
 * Extracts string reference(s) from either a primitive value OR a nested object
 * (e.g. `{ id: "c1", name: "1 ARIF", shortName: "1A" }` -> `["c1", "1A", "1 ARIF"]`).
 */
function extractEntityRefs(val: unknown, preferredKeys: string[]): string[] {
  const refs: string[] = [];
  const push = (s: string) => {
    const clean = s.trim();
    if (!clean || isPlaceholderValue(clean)) return;
    if (!refs.includes(clean)) refs.push(clean);
  };

  if (typeof val === 'string' || typeof val === 'number') {
    push(String(val));
  } else if (isPlainObject(val)) {
    for (const key of preferredKeys) {
      const found = getByAliases(val, [key]);
      if (typeof found === 'string' || typeof found === 'number') {
        push(String(found));
      }
    }
  }
  return refs;
}

/**
 * Extracts optional period count embedded in a teacher cell like "PN SARIMAH (10)" or "ALI - 6w".
 */
function stripTrailingPeriodFromTeacherValue(raw: string): {
  teacherText: string;
  embeddedPeriods: number;
} {
  const trimmed = raw.trim();
  const parenMatch = trimmed.match(
    /^(.*?)\s*[\(\[]\s*(\d+(?:[.,]\d+)?)\s*(?:w|waktu|jam|masa|p|periods?)?\s*[\)\]]$/i
  );
  if (parenMatch) {
    return {
      teacherText: parenMatch[1].trim(),
      embeddedPeriods: parseFloat(parenMatch[2].replace(',', '.')) || 0,
    };
  }
  const dashMatch = trimmed.match(
    /^(.*?)\s*[-:]\s*(\d+(?:[.,]\d+)?)\s*(?:w|waktu|jam|masa)$/i
  );
  if (dashMatch) {
    return {
      teacherText: dashMatch[1].trim(),
      embeddedPeriods: parseFloat(dashMatch[2].replace(',', '.')) || 0,
    };
  }
  return { teacherText: trimmed, embeddedPeriods: 0 };
}

/**
 * Finds a property by normalized alias keys recursively up to `maxDepth` levels
 * (e.g. top-level `laporan_pemetaan_kelas` OR nested `laporan.pemetaan_kelas`).
 */
function findByAliasesDeep(
  root: Record<string, unknown>,
  aliases: string[],
  maxDepth = 3
): { keyPath: string; value: unknown } | undefined {
  const aliasSet = new Set(aliases.map(normalizeKey));

  const search = (
    obj: Record<string, unknown>,
    depth: number,
    prefix: string
  ): { keyPath: string; value: unknown } | undefined => {
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null || v === '') continue;
      if (aliasSet.has(normalizeKey(k))) {
        return { keyPath: prefix ? `${prefix}.${k}` : k, value: v };
      }
    }
    if (depth >= maxDepth) return undefined;
    for (const [k, v] of Object.entries(obj)) {
      if (isPlainObject(v)) {
        const hit = search(v, depth + 1, prefix ? `${prefix}.${k}` : k);
        if (hit) return hit;
      }
    }
    return undefined;
  };

  return search(root, 0, '');
}

/**
 * Splits a teacher value (string, string[], or object/object[]) into individual
 * teacher reference strings (IDs, shortNames, or fullNames).
 */
function extractTeacherRefsFromValue(val: unknown): string[] {
  if (!val) return [];
  const results: string[] = [];

  const pushSplit = (str: string) => {
    const { teacherText } = stripTrailingPeriodFromTeacherValue(str);
    const clean = teacherText.trim();
    if (!clean || isPlaceholderValue(clean)) return;
    const parts = clean
      .split(/[,/;&|\n+]+/)
      .map((p) => stripTrailingPeriodFromTeacherValue(p).teacherText.trim())
      .filter((p) => p && !isPlaceholderValue(p));
    for (const part of parts) {
      if (!results.includes(part)) {
        results.push(part);
      }
    }
  };

  if (typeof val === 'string') {
    pushSplit(val);
  } else if (typeof val === 'number' && Number.isFinite(val)) {
    results.push(String(val));
  } else if (Array.isArray(val)) {
    for (const item of val) {
      if (typeof item === 'string' || typeof item === 'number') {
        pushSplit(String(item));
      } else if (isPlainObject(item)) {
        const refs = extractEntityRefs(item, [
          'id',
          'teacher_id',
          'teacherId',
          'guru_id',
          'guruId',
          'shortName',
          'subject',
          'name',
          'fullName',
          'nama',
          'namaGuru',
          'guruMengajar',
          'pengajar',
        ]);
        for (const r of refs) pushSplit(r);
      }
    }
  } else if (isPlainObject(val)) {
    const refs = extractEntityRefs(val, [
      'id',
      'teacher_id',
      'teacherId',
      'guru_id',
      'guruId',
      'shortName',
      'name',
      'fullName',
      'nama',
      'namaGuru',
      'guruMengajar',
      'pengajar',
    ]);
    for (const r of refs) pushSplit(r);
  }

  return results;
}

/**
 * Extracts optional period count embedded in a subject label like "BM (10)", "MT - 6w", "SN [3]".
 */
function stripTrailingPeriodAnnotation(raw: string): {
  label: string;
  embeddedPeriods: number;
} {
  const trimmed = raw.trim();
  const parenMatch = trimmed.match(
    /^(.*?)\s*[\(\[]\s*(\d+(?:[.,]\d+)?)\s*(?:w|waktu|jam|masa|p|periods?)?\s*[\)\]]$/i
  );
  if (parenMatch) {
    return {
      label: parenMatch[1].trim(),
      embeddedPeriods: parseFloat(parenMatch[2].replace(',', '.')) || 0,
    };
  }
  const dashMatch = trimmed.match(
    /^(.*?)\s*[-:]\s*(\d+(?:[.,]\d+)?)\s*(?:w|waktu|jam|masa)$/i
  );
  if (dashMatch) {
    return {
      label: dashMatch[1].trim(),
      embeddedPeriods: parseFloat(dashMatch[2].replace(',', '.')) || 0,
    };
  }
  return { label: trimmed, embeddedPeriods: 0 };
}

async function runPemetaanQuery(
  where: Record<string, unknown>,
  signal?: AbortSignal,
  limit?: number
): Promise<RawPemetaanRecord[]> {
  const structuredQuery: Record<string, unknown> = {
    from: [{ collectionId: 'records' }],
    where,
  };
  if (typeof limit === 'number' && limit > 0) {
    structuredQuery.limit = limit;
  }

  const response = await fetch(PEMETAAN_FIRESTORE_RUN_QUERY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery }),
    signal,
  });

  if (response.status === 429) {
    throw new Error(
      'Had kuota bacaan harian pangkalan data Pemetaan (kingnothing-pemetaan-jw.ai.studio) telah penuh buat sementara waktu (HTTP 429). Anda boleh gunakan butang "Upload Data Pemetaan" dengan fail JSON eksport tanpa perlu log masuk.'
    );
  }

  if (!response.ok) {
    throw new Error(
      `Gagal menghubungi pelayan Pemetaan (HTTP ${response.status}). Sila cuba sebentar lagi.`
    );
  }

  const rows = (await response.json()) as FirestoreQueryRow[];
  if (!Array.isArray(rows)) return [];

  const records: RawPemetaanRecord[] = [];
  for (const row of rows) {
    if (row.document) {
      records.push(parseDocToRecord(row.document));
    }
  }
  return records;
}

async function fetchSchoolRecordsByType(
  schoolUserId: string,
  recordType: 'teacher' | 'class' | 'subject' | 'assignment' | 'level',
  signal?: AbortSignal
): Promise<RawPemetaanRecord[]> {
  return runPemetaanQuery(
    {
      compositeFilter: {
        op: 'AND',
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: 'type' },
              op: 'EQUAL',
              value: { stringValue: recordType },
            },
          },
          {
            fieldFilter: {
              field: { fieldPath: 'username' },
              op: 'EQUAL',
              value: { stringValue: schoolUserId },
            },
          },
        ],
      },
    },
    signal
  );
}

/**
 * Authenticates a school account from https://kingnothing-pemetaan-jw.ai.studio
 * using Kod Sekolah (schoolCode) and Kata Laluan (password).
 * Uses targeted composite queries (1-3 reads max) to conserve daily Firestore quota.
 */
export async function authenticatePemetaanSchool(
  schoolCodeInput: string,
  passwordInput: string,
  signal?: AbortSignal
): Promise<PemetaanSchoolProfile> {
  const cleanCode = schoolCodeInput.trim();
  const cleanPassword = passwordInput.trim();

  if (!cleanCode) {
    throw new Error('Sila masukkan Kod Sekolah terlebih dahulu.');
  }
  if (!cleanPassword) {
    throw new Error('Sila masukkan Kata Laluan sekolah.');
  }
  if (cleanCode.length > 120 || cleanPassword.length > 120) {
    throw new Error('Kod Sekolah atau Kata Laluan melebihi panjang dibenarkan.');
  }

  const codeUpper = cleanCode.toUpperCase();

  const queryUserByField = (fieldPath: 'name' | 'username', value: string) =>
    runPemetaanQuery(
      {
        compositeFilter: {
          op: 'AND',
          filters: [
            {
              fieldFilter: {
                field: { fieldPath: 'type' },
                op: 'EQUAL',
                value: { stringValue: 'user' },
              },
            },
            {
              fieldFilter: {
                field: { fieldPath },
                op: 'EQUAL',
                value: { stringValue: value },
              },
            },
          ],
        },
      },
      signal,
      5
    );

  // 1. Targeted exact uppercase Kod Sekolah lookup (1 read)
  let matchedUsers = await queryUserByField('name', codeUpper);

  // 2. Targeted exact-case fallback if user entered lowercase/mixed-case
  if (matchedUsers.length === 0 && cleanCode !== codeUpper) {
    matchedUsers = await queryUserByField('name', cleanCode);
  }

  // 3. Targeted lookup by school name (username) if user typed school name
  if (matchedUsers.length === 0) {
    matchedUsers = await queryUserByField('username', codeUpper);
  }

  if (matchedUsers.length === 0) {
    throw new Error(
      `Kod Sekolah "${codeUpper}" tidak ditemui dalam pangkalan data Pemetaan.`
    );
  }

  const verifiedUser = matchedUsers.find((u) => u.role === cleanPassword);
  if (!verifiedUser) {
    throw new Error(
      `Kata laluan tidak sah bagi Kod Sekolah "${matchedUsers[0].name || codeUpper}".`
    );
  }

  return {
    id: verifiedUser.id,
    schoolCode: verifiedUser.name || codeUpper,
    schoolName: verifiedUser.username || verifiedUser.name || codeUpper,
  };
}

function deriveTeacherShortName(fullName: string, providedShort: string): string {
  if (providedShort.trim() && !isPlaceholderValue(providedShort)) {
    return providedShort.trim().toUpperCase().slice(0, 24);
  }
  const stripped = stripHonorifics(fullName).replace(
    /^(MOHD\.?|MUHAMMAD|SITI|NUR|NOR)\s+/g,
    ''
  );
  const firstToken = (stripped || fullName.toUpperCase()).split(/\s+/)[0] || 'GURU';
  return firstToken.slice(0, 16);
}

function deriveClassShortName(className: string, providedShort: string): string {
  if (providedShort.trim() && !isPlaceholderValue(providedShort)) {
    return providedShort.trim().toUpperCase().slice(0, 14);
  }
  const tokens = className.trim().toUpperCase().split(/\s+/);
  if (tokens.length >= 2) {
    return `${tokens[0]} ${tokens[1].slice(0, 3)}`.slice(0, 12);
  }
  return className.trim().toUpperCase().slice(0, 12) || 'KELAS';
}

function resolveTahap(
  rawLevel: string,
  rawYear: string,
  className: string,
  levelLookupByYear: Map<string, string>
): TahapType {
  const candidates = [
    rawLevel,
    levelLookupByYear.get(rawYear.toUpperCase()) || '',
    rawYear,
    className,
  ];

  for (const text of candidates) {
    const upper = text.toUpperCase().trim();
    if (upper === '1' || /TAHAP\s*1\b/.test(upper)) return 1;
    if (upper === '2' || /TAHAP\s*2\b/.test(upper)) return 2;
    if (upper === '3' || /TAHAP\s*3\b/.test(upper)) return 3;
  }

  // Fallback: infer from Malaysian primary/secondary year digit
  const digitMatch = `${rawYear} ${className}`.match(/\b([1-6])\b/);
  if (digitMatch) {
    const yr = Number(digitMatch[1]);
    if (yr <= 2) return 1;
    if (yr <= 4) return 2;
    return 3;
  }

  return 1;
}

function pickSubjectColor(
  shortName: string,
  fullName: string,
  fallbackIndex: number
): SubjectColorKey {
  const code = shortName.trim().toUpperCase();
  const full = fullName.trim().toUpperCase();

  if (code.startsWith('PER') || code === 'PH' || full.includes('PERHIMPUNAN')) {
    return 'slate';
  }
  if (code.startsWith('BM') || full.includes('BAHASA MELAYU')) return 'amber';
  if (
    code.startsWith('BI') ||
    full.includes('BAHASA INGGERIS') ||
    full.includes('ENGLISH')
  ) {
    return 'emerald';
  }
  if (
    code.startsWith('MT') ||
    code.startsWith('MAT') ||
    full.includes('MATEMATIK') ||
    full.includes('MATH')
  ) {
    return 'violet';
  }
  if (
    code.startsWith('SN') ||
    code.startsWith('SC') ||
    full.includes('SAINS') ||
    full.includes('SCIENCE')
  ) {
    return 'rose';
  }
  if (
    code.startsWith('PI') ||
    code.includes('QURAN') ||
    code.includes('JAWI') ||
    code.includes('ULUM') ||
    full.includes('PENDIDIKAN ISLAM')
  ) {
    return 'teal';
  }
  if (code.startsWith('PMZ') || code === 'MZ' || full.includes('MUZIK')) {
    return 'cyan';
  }
  if (code.startsWith('PM') || full.includes('MORAL')) return 'lime';
  if (code.startsWith('PJ') || full.includes('JASMANI')) return 'orange';
  if (code.startsWith('PK') || full.includes('KESIHATAN')) return 'rose';
  if (code.startsWith('PSV') || full.includes('SENI')) return 'sky';
  if (
    code.startsWith('BA') ||
    code.startsWith('TAS') ||
    full.includes('ARAB') ||
    full.includes('TASMIK')
  ) {
    return 'indigo';
  }
  if (
    code.startsWith('BT') ||
    code.startsWith('BC') ||
    full.includes('TAMIL') ||
    full.includes('CINA')
  ) {
    return 'fuchsia';
  }
  if (code.startsWith('SEJ') || full.includes('SEJARAH')) return 'orange';
  if (code.startsWith('RBT') || full.includes('REKA BENTUK')) return 'sky';

  return SUBJECT_COLOR_PALETTE[fallbackIndex % SUBJECT_COLOR_PALETTE.length];
}

function buildLessonBlocks(weeklyPeriods: number, subject: Subject): number[] {
  const total = Math.max(1, Math.round(weeklyPeriods));

  // PJ (Pendidikan Jasmani) is strictly 1 period per day
  if (isSinglePeriodPerDaySubject(subject)) {
    return Array.from({ length: total }, () => 1);
  }

  if (total === 1) return [1];

  // For subjects > 10 periods/week (e.g. BM 11-12w), use 5 blocks of 2 + remaining 1s
  // so each day receives at most 2+1 (non-consecutive) periods.
  if (total > 10) {
    const twos = [2, 2, 2, 2, 2];
    const ones = Array.from({ length: total - 10 }, () => 1);
    return [...twos, ...ones];
  }

  const blocks: number[] = [];
  let rem = total;
  while (rem >= 2) {
    blocks.push(2);
    rem -= 2;
  }
  if (rem === 1) {
    blocks.push(1);
  }
  return blocks;
}

function parsePeriodCount(val: string): number {
  const n = parseFloat((val || '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function isPerhimpunanSubject(subject: Subject): boolean {
  const code = subject.shortName.trim().toUpperCase();
  const full = subject.fullName.trim().toUpperCase();
  return code === 'PER' || code === 'PH' || full.includes('PERHIMPUNAN');
}

function waitTick(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function formatLogTime(): string {
  const now = new Date();
  return now.toLocaleTimeString('ms-MY', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

interface ExtractedPemetaanDataset {
  school: PemetaanSchoolProfile;
  rawTeachers: RawPemetaanRecord[];
  rawClasses: RawPemetaanRecord[];
  rawSubjects: RawPemetaanRecord[];
  rawAssignments: RawPemetaanRecord[];
  rawLevels: RawPemetaanRecord[];
  detectedKeysSummary?: string;
  assignmentSourceLabel?: string;
}

/**
 * Parses a raw Firestore document object from `kingnothing-pemetaan-jw.ai.studio`'s
 * `rawRecords` JSON export using the EXACT SAME 11-field mapping as `parseDocToRecord`
 * in the online Firestore migration flow.
 */
function parseRawFirestoreJsonRecord(
  item: Record<string, unknown>,
  fallbackType: string,
  idx: number
): RawPemetaanRecord {
  const type = safeString(item.type).toLowerCase() || fallbackType;
  const id = safeString(item.id) || `${type || 'rec'}_${idx + 1}`;
  return {
    id,
    type,
    name: safeString(item.name),
    username: safeString(item.username),
    role: safeString(item.role),
    subject: safeString(item.subject),
    class_id: safeString(item.class_id),
    subject_id: safeString(item.subject_id),
    teacher_id: safeString(item.teacher_id),
    level: safeString(item.level),
    maxHours: safeNumber(item.maxHours),
  };
}

function normalizeGenericRecord(
  item: Record<string, unknown>,
  inferredType: string,
  idx: number
): RawPemetaanRecord {
  const rawType = safeString(item.type || inferredType).toLowerCase();
  const normType = normalizeKey(rawType);
  const type =
    normType === 'teacher' || normType === 'guru'
      ? 'teacher'
      : normType === 'class' || normType === 'kelas'
      ? 'class'
      : normType === 'subject' ||
        normType === 'subjek' ||
        normType === 'matapelajaran'
      ? 'subject'
      : normType === 'level' || normType === 'tahap'
      ? 'level'
      : normType === 'user' || normType === 'school' || normType === 'sekolah'
      ? 'user'
      : normType === 'assignment' ||
        normType === 'pemetaan' ||
        normType === 'pemetaankelas' ||
        normType === 'mapping' ||
        normType === 'lessoncard' ||
        normType === 'kadpengajaran' ||
        normType === 'agihan'
      ? 'assignment'
      : rawType;

  const id = safeString(item.id) || `${type || 'rec'}_${idx + 1}`;

  if (type === 'teacher') {
    return {
      id,
      type: 'teacher',
      name: safeString(
        getByAliases(item, [
          'name',
          'fullName',
          'nama',
          'namaGuru',
          'namaPenuh',
          'guru',
        ])
      ),
      username: safeString(item.username),
      role: safeString(getByAliases(item, ['role', 'jawatan'])),
      subject: safeString(
        getByAliases(item, [
          'subject',
          'shortName',
          'namaPendek',
          'namaSingkatan',
          'singkatan',
          'kod',
          'kodGuru',
          'nickname',
        ])
      ),
      class_id: '',
      subject_id: '',
      teacher_id: '',
      level: '',
      maxHours: safeNumber(
        getByAliases(item, [
          'maxHours',
          'max_hours',
          'hadWaktu',
          'hadMasa',
          'hadJam',
          'hours',
          'waktuMaksimum',
        ])
      ),
    };
  }

  if (type === 'class') {
    const rawTahap = getByAliases(item, ['level', 'tahap', 'peringkat']);
    return {
      id,
      type: 'class',
      name: safeString(
        getByAliases(item, ['name', 'className', 'nama', 'namaKelas', 'kelas'])
      ),
      username: safeString(item.username),
      role: safeString(
        getByAliases(item, [
          'role',
          'classTeacherId',
          'guruKelasId',
          'guruKelas',
          'classTeacher',
          'teacher_id',
        ])
      ),
      subject: safeString(
        getByAliases(item, [
          'subject',
          'shortName',
          'kod',
          'kodKelas',
          'singkatan',
          'namaPendek',
        ])
      ),
      class_id: safeString(
        getByAliases(item, ['class_id', 'year', 'tahun', 'darjah', 'tingkatan'])
      ),
      subject_id: '',
      teacher_id: '',
      level:
        typeof rawTahap === 'number'
          ? `Tahap ${rawTahap}`
          : safeString(rawTahap),
      maxHours: 0,
    };
  }

  if (type === 'subject') {
    const nestedPeriods = isPlainObject(item.waktu)
      ? item.waktu
      : isPlainObject(item.periods)
      ? item.periods
      : null;

    const t1Val =
      getByAliases(item, [
        'role',
        'periodsTahap1',
        'periods_tahap_1',
        'periods_tahap1',
        'tahap1',
        't1',
        'periodsT1',
        'waktuTahap1',
        'masaTahap1',
        'jamTahap1',
      ]) ??
      (nestedPeriods
        ? getByAliases(nestedPeriods, ['tahap1', 't1', '1'])
        : undefined);

    const t2Val =
      getByAliases(item, [
        'subject',
        'periodsTahap2',
        'periods_tahap_2',
        'periods_tahap2',
        'tahap2',
        't2',
        'periodsT2',
        'waktuTahap2',
        'masaTahap2',
        'jamTahap2',
      ]) ??
      (nestedPeriods
        ? getByAliases(nestedPeriods, ['tahap2', 't2', '2'])
        : undefined);

    const t3Val =
      getByAliases(item, [
        'subject_id',
        'periodsTahap3',
        'periods_tahap_3',
        'periods_tahap3',
        'tahap3',
        't3',
        'periodsT3',
        'waktuTahap3',
        'masaTahap3',
        'jamTahap3',
      ]) ??
      (nestedPeriods
        ? getByAliases(nestedPeriods, ['tahap3', 't3', '3'])
        : undefined);

    const generalPeriods = safeNumber(
      getByAliases(item, [
        'waktu',
        'masa',
        'jam',
        'periods',
        'weeklyPeriods',
        'hours',
        'bilWaktu',
        'jumlahWaktu',
        'waktuSeminggu',
        'jamSeminggu',
        'kredit',
      ])
    );

    return {
      id,
      type: 'subject',
      name: safeString(
        getByAliases(item, [
          'name',
          'fullName',
          'nama',
          'namaSubjek',
          'matapelajaran',
          'mataPelajaran',
        ])
      ),
      username: safeString(item.username),
      role:
        safeString(t1Val) ||
        (generalPeriods > 0 ? String(generalPeriods) : ''),
      subject:
        safeString(t2Val) ||
        (generalPeriods > 0 ? String(generalPeriods) : ''),
      class_id: safeString(
        getByAliases(item, [
          'class_id',
          'shortName',
          'code',
          'kod',
          'kodSubjek',
          'singkatan',
        ])
      ),
      subject_id:
        safeString(t3Val) ||
        (generalPeriods > 0 ? String(generalPeriods) : ''),
      teacher_id: '',
      level: '',
      maxHours: 0,
      defaultPeriods: generalPeriods > 0 ? generalPeriods : undefined,
    };
  }

  if (type === 'assignment') {
    const classHints: string[] = [];
    const addClassHints = (v: unknown) => {
      for (const r of extractEntityRefs(v, [
        'id',
        'class_id',
        'classId',
        'shortName',
        'kod',
        'name',
        'nama',
        'namaKelas',
      ])) {
        if (!classHints.includes(r)) classHints.push(r);
      }
    };

    for (const k of [
      'class_id',
      'classId',
      'kelas_id',
      'kelasId',
      'kelas',
      'class',
      'className',
      'namaKelas',
      'kodKelas',
      'classShortName',
    ]) {
      addClassHints(getByAliases(item, [k]));
    }

    const hasExplicitSubjectId =
      item.subject_id !== undefined && safeString(item.subject_id) !== '';

    const subjectHints: string[] = [];
    let embeddedPeriods = 0;
    const addSubjectHints = (v: unknown) => {
      if (isPlainObject(v)) {
        const objPeriods = safeNumber(
          getByAliases(v, ['waktu', 'masa', 'jam', 'periods', 'weeklyPeriods', 'jumlahWaktu', 'bilWaktu'])
        );
        if (objPeriods > 0 && embeddedPeriods === 0) embeddedPeriods = objPeriods;
      }
      for (const r of extractEntityRefs(v, [
        'id',
        'subject_id',
        'subjectId',
        'code',
        'kod',
        'shortName',
        'kodSubjek',
        'name',
        'fullName',
        'nama',
        'namaSubjek',
      ])) {
        const parsed = stripTrailingPeriodAnnotation(r);
        if (parsed.embeddedPeriods > 0 && embeddedPeriods === 0) {
          embeddedPeriods = parsed.embeddedPeriods;
        }
        if (parsed.label && !subjectHints.includes(parsed.label)) {
          subjectHints.push(parsed.label);
        }
      }
    };

    for (const k of [
      'subject_id',
      'subjectId',
      'subjek_id',
      'subjekId',
      'subjek',
      'subjectShortName',
      'subjectCode',
      'kodSubjek',
      'kodMp',
      'subjectName',
      'namaSubjek',
      'namaMp',
      'matapelajaran',
      'mataPelajaran',
      'mp',
      // Only treat `subject` as the subject reference if `subject_id` is NOT used
      ...(hasExplicitSubjectId ? [] : ['subject']),
    ]) {
      addSubjectHints(getByAliases(item, [k]));
    }

    const extraTeacherRefs: string[] = [];
    let teacherEmbeddedPeriods = 0;
    const addRefs = (v: unknown) => {
      if (typeof v === 'string') {
        const parsedT = stripTrailingPeriodFromTeacherValue(v);
        if (parsedT.embeddedPeriods > 0 && teacherEmbeddedPeriods === 0) {
          teacherEmbeddedPeriods = parsedT.embeddedPeriods;
        }
      }
      for (const r of extractTeacherRefsFromValue(v)) {
        if (!extraTeacherRefs.includes(r)) extraTeacherRefs.push(r);
      }
    };

    addRefs(
      getByAliases(item, [
        'teacherIds',
        'guruIds',
        'teachers',
        'senaraiGuru',
        'gurus',
        'coTeachers',
        'guruTambahan',
      ])
    );
    addRefs(
      getByAliases(item, [
        'teacher_id',
        'teacherId',
        'guru_id',
        'guruId',
        'guru',
        'guruMengajar',
        'pengajar',
        'teacher',
        'teacherName',
        'namaGuru',
        'namaGuru1',
        'guru1',
        'teacher1',
        'guruUtama',
      ])
    );
    addRefs(
      getByAliases(item, [
        'role',
        'teacher2_id',
        'teacher2Id',
        'teacher2',
        'guru2',
        'namaGuru2',
        'coTeacher1',
        'guruKedua',
      ])
    );
    addRefs(
      getByAliases(item, [
        ...(hasExplicitSubjectId ? ['subject'] : []),
        'teacher3_id',
        'teacher3Id',
        'teacher3',
        'guru3',
        'namaGuru3',
        'coTeacher2',
        'guruKetiga',
      ])
    );

    const rawBlocks = getByAliases(item, ['blocks', 'blok']);
    const explicitBlocks = Array.isArray(rawBlocks)
      ? rawBlocks
          .map((b) => Math.round(safeNumber(b)))
          .filter((b) => b > 0 && b <= 4)
      : undefined;

    const explicitPeriods =
      safeNumber(
        getByAliases(item, [
          'jumlahWaktu',
          'bilWaktu',
          'bilanganWaktu',
          'peruntukanWaktu',
          'waktuSeminggu',
          'waktuMingguan',
          'waktuSubjek',
          'waktuKelas',
          'waktuTahap',
          'totalWaktu',
          'periods',
          'weeklyPeriods',
          'waktu',
          'masa',
          'masaSeminggu',
          'jam',
          'jamSeminggu',
          'jamMingguan',
          'hours',
          'kredit',
          'count',
        ])
      ) ||
      embeddedPeriods ||
      teacherEmbeddedPeriods;

    return {
      id,
      type: 'assignment',
      name: safeString(item.name),
      username: safeString(item.username),
      role: safeString(item.role),
      subject: hasExplicitSubjectId ? safeString(item.subject) : '',
      class_id: classHints[0] || '',
      subject_id: subjectHints[0] || '',
      teacher_id: extraTeacherRefs[0] || '',
      level: '',
      maxHours: 0,
      extraClassHints: classHints,
      extraSubjectHints: subjectHints,
      extraTeacherRefs,
      explicitBlocks:
        explicitBlocks && explicitBlocks.length > 0 ? explicitBlocks : undefined,
      explicitPeriods: explicitPeriods > 0 ? explicitPeriods : undefined,
    };
  }

  if (type === 'level') {
    return {
      id,
      type: 'level',
      name: safeString(getByAliases(item, ['name', 'level', 'tahap'])),
      username: safeString(item.username),
      role: safeString(getByAliases(item, ['role', 'year', 'tahun', 'darjah'])),
      subject: '',
      class_id: '',
      subject_id: '',
      teacher_id: '',
      level: safeString(getByAliases(item, ['level', 'tahap', 'name'])),
      maxHours: 0,
    };
  }

  return {
    id,
    type,
    name: safeString(item.name),
    username: safeString(item.username),
    role: safeString(item.role),
    subject: safeString(item.subject),
    class_id: safeString(item.class_id),
    subject_id: safeString(item.subject_id),
    teacher_id: safeString(item.teacher_id),
    level: safeString(item.level),
    maxHours: safeNumber(item.maxHours),
  };
}

const META_ROW_KEYS = new Set([
  'id',
  'type',
  'username',
  'kelas',
  'class',
  'classid',
  'kelasid',
  'classname',
  'namakelas',
  'kodkelas',
  'classshortname',
  'shortname',
  'name',
  'nama',
  'tahap',
  'level',
  'tahun',
  'year',
  'darjah',
  'tingkatan',
  'gurukelas',
  'gurukelasid',
  'classteacher',
  'classteacherid',
  'jumlah',
  'jumlahwaktu',
  'total',
  'totalperiods',
  'totalhours',
  'bil',
  'no',
  'index',
  'catatan',
  'notes',
  'status',
  'timeoff',
]);

/**
 * Extracts RawPemetaanRecord assignment rows from ANY flexible `pemetaan_kelas` / `pemetaanKelas`
 * structure:
 * - Flat array of assignment rows (`[{ class_id, subject_id, teacher_id }]` or `[{ kelas, subjek, guru, waktu }]`)
 * - Array of class objects with nested subject lists (`[{ kelas, subjek/subjects/butiran/items: [...] }]`)
 * - Array of class objects with nested subject map (`[{ kelas, pemetaan: { BM: "ALI" } }]`)
 * - Matrix/spreadsheet class rows (`[{ kelas: "1A", BM: "ALI", BI: "SITI", MT: "ABU" }]`)
 * - Table headers+rows (`{ headers: ["Kelas", "BM", "BI"], rows: [["1A", "ALI", "SITI"]] }`)
 * - Object keyed by class (`{ "1 ARIF": { BM: "ALI", BI: "SITI" } }` or `{ "1 ARIF": [{ subjek, guru }] }`)
 */
function extractAssignmentsFromFlexibleSource(
  source: unknown,
  idPrefix: string
): RawPemetaanRecord[] {
  const out: RawPemetaanRecord[] = [];
  let seq = 1;

  const pushMapping = (
    classHints: string[],
    subjectHintsRaw: string[],
    teacherRefs: string[],
    explicitPeriods?: number,
    explicitBlocks?: number[],
    customId?: string
  ) => {
    const cleanClassHints = classHints
      .map((s) => s.trim())
      .filter((s) => s && !isPlaceholderValue(s));
    const cleanSubjectHints: string[] = [];
    let embeddedPeriods = 0;

    for (const s of subjectHintsRaw) {
      const parsed = stripTrailingPeriodAnnotation(s);
      if (parsed.embeddedPeriods > 0 && embeddedPeriods === 0) {
        embeddedPeriods = parsed.embeddedPeriods;
      }
      if (
        parsed.label &&
        !isPlaceholderValue(parsed.label) &&
        !cleanSubjectHints.includes(parsed.label)
      ) {
        cleanSubjectHints.push(parsed.label);
      }
    }

    if (cleanClassHints.length === 0 || cleanSubjectHints.length === 0) return;

    const periods =
      explicitPeriods && explicitPeriods > 0
        ? explicitPeriods
        : embeddedPeriods > 0
        ? embeddedPeriods
        : undefined;

    out.push({
      id: customId || `${idPrefix}_${seq++}`,
      type: 'assignment',
      name: '',
      username: '',
      role: '',
      subject: '',
      class_id: cleanClassHints[0],
      subject_id: cleanSubjectHints[0],
      teacher_id: teacherRefs[0] || '',
      level: '',
      maxHours: 0,
      extraClassHints: cleanClassHints,
      extraSubjectHints: cleanSubjectHints,
      extraTeacherRefs: teacherRefs,
      explicitPeriods: periods,
      explicitBlocks:
        explicitBlocks && explicitBlocks.length > 0 ? explicitBlocks : undefined,
    });
  };

  const extractFromClassSubjectMap = (
    classHints: string[],
    subjectMap: Record<string, unknown>
  ) => {
    for (const [subjKey, cellVal] of Object.entries(subjectMap)) {
      if (META_ROW_KEYS.has(normalizeKey(subjKey))) continue;
      if (
        cellVal === null ||
        cellVal === undefined ||
        cellVal === '' ||
        cellVal === false
      ) {
        continue;
      }

      if (isPlainObject(cellVal)) {
        const subHints = extractEntityRefs(cellVal, [
          'subject_id',
          'subjectId',
          'subjek_id',
          'subjekId',
          'subjek',
          'subject',
          'subjectCode',
          'kodSubjek',
          'kodMp',
          'kod',
          'shortName',
          'code',
          'namaSubjek',
          'namaMp',
          'matapelajaran',
          'mataPelajaran',
          'fullName',
          'name',
          'nama',
        ]);
        if (!subHints.includes(subjKey)) subHints.unshift(subjKey);

        const tRefs: string[] = [];
        let cellEmbeddedPeriods = 0;
        const add = (v: unknown) => {
          if (typeof v === 'string') {
            const parsedT = stripTrailingPeriodFromTeacherValue(v);
            if (parsedT.embeddedPeriods > 0 && cellEmbeddedPeriods === 0) {
              cellEmbeddedPeriods = parsedT.embeddedPeriods;
            }
          }
          for (const r of extractTeacherRefsFromValue(v)) {
            if (!tRefs.includes(r)) tRefs.push(r);
          }
        };
        add(
          getByAliases(cellVal, [
            'teacherIds',
            'guruIds',
            'teachers',
            'senaraiGuru',
            'gurus',
            'coTeachers',
            'guruTambahan',
          ])
        );
        add(
          getByAliases(cellVal, [
            'teacher_id',
            'teacherId',
            'guru_id',
            'guruId',
            'guru',
            'guruMengajar',
            'pengajar',
            'teacher',
            'teacherName',
            'namaGuru',
            'namaGuru1',
            'guru1',
            'teacher1',
            'guruUtama',
          ])
        );
        add(
          getByAliases(cellVal, [
            'role',
            'teacher2_id',
            'teacher2',
            'guru2',
            'namaGuru2',
            'coTeacher1',
            'guruKedua',
          ])
        );
        add(
          getByAliases(cellVal, [
            'teacher3_id',
            'teacher3',
            'guru3',
            'namaGuru3',
            'coTeacher2',
            'guruKetiga',
          ])
        );

        const periods =
          safeNumber(
            getByAliases(cellVal, [
              'jumlahWaktu',
              'bilWaktu',
              'bilanganWaktu',
              'peruntukanWaktu',
              'waktuSeminggu',
              'waktuMingguan',
              'waktuSubjek',
              'waktuKelas',
              'waktuTahap',
              'totalWaktu',
              'periods',
              'weeklyPeriods',
              'waktu',
              'masa',
              'masaSeminggu',
              'jam',
              'jamSeminggu',
              'jamMingguan',
              'hours',
              'jumlah',
              'total',
              'bil',
            ])
          ) || cellEmbeddedPeriods;
        const rawBlocks = getByAliases(cellVal, ['blocks', 'blok']);
        const blocks = Array.isArray(rawBlocks)
          ? rawBlocks
              .map((b) => Math.round(safeNumber(b)))
              .filter((b) => b > 0 && b <= 4)
          : undefined;

        pushMapping(
          classHints,
          subHints,
          tRefs,
          periods,
          blocks,
          safeString(cellVal.id) || undefined
        );
      } else {
        const cellPeriods =
          typeof cellVal === 'string'
            ? stripTrailingPeriodFromTeacherValue(cellVal).embeddedPeriods
            : 0;
        const tRefs = extractTeacherRefsFromValue(cellVal);
        if (tRefs.length > 0 || cellPeriods > 0) {
          pushMapping(
            classHints,
            [subjKey],
            tRefs,
            cellPeriods > 0 ? cellPeriods : undefined
          );
        }
      }
    }
  };

  const extractFromClassSubjectList = (
    classHints: string[],
    list: unknown[]
  ) => {
    for (const entry of list) {
      if (!isPlainObject(entry)) continue;
      const rec = normalizeGenericRecord(
        {
          ...entry,
          class_id:
            getByAliases(entry, [
              'class_id',
              'classId',
              'kelas_id',
              'kelasId',
              'kelas',
              'class',
              'className',
              'namaKelas',
            ]) || classHints[0],
        },
        'assignment',
        seq++
      );
      const mergedClassHints = Array.from(
        new Set([...(rec.extraClassHints || []), ...classHints])
      );
      rec.extraClassHints = mergedClassHints;
      rec.class_id = mergedClassHints[0] || rec.class_id;

      // Inside a class's nested subject list, short keys like kod/code/shortName/nama/name refer to the subject
      const mergedSubjectHints = [...(rec.extraSubjectHints || [])];
      let nestedEmbeddedPeriods = 0;
      for (const fallbackSubjKey of [
        'kod',
        'code',
        'shortName',
        'nama',
        'name',
        'fullName',
        'label',
        'title',
      ]) {
        const rawVal = getByAliases(entry, [fallbackSubjKey]);
        for (const r of extractEntityRefs(rawVal, [
          'id',
          'code',
          'kod',
          'shortName',
          'name',
          'nama',
        ])) {
          const parsed = stripTrailingPeriodAnnotation(r);
          if (parsed.embeddedPeriods > 0 && nestedEmbeddedPeriods === 0) {
            nestedEmbeddedPeriods = parsed.embeddedPeriods;
          }
          if (
            parsed.label &&
            !isPlaceholderValue(parsed.label) &&
            !mergedSubjectHints.includes(parsed.label)
          ) {
            mergedSubjectHints.push(parsed.label);
          }
        }
      }
      rec.extraSubjectHints = mergedSubjectHints;
      rec.subject_id = mergedSubjectHints[0] || rec.subject_id;

      if (!rec.explicitPeriods || rec.explicitPeriods <= 0) {
        const fallbackPeriods =
          safeNumber(
            getByAliases(entry, ['jumlah', 'total', 'bil', 'w'])
          ) || nestedEmbeddedPeriods;
        if (fallbackPeriods > 0) {
          rec.explicitPeriods = fallbackPeriods;
        }
      }

      if (rec.class_id && rec.subject_id) {
        out.push(rec);
      }
    }
  };

  // Support `{ headers: [...], rows: [[...]] }` table export
  if (
    isPlainObject(source) &&
    Array.isArray(source.headers) &&
    Array.isArray(source.rows)
  ) {
    const headers = source.headers.map((h) => safeString(h));
    for (const row of source.rows) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const rowObj: Record<string, unknown> = {};
      headers.forEach((h, i) => {
        if (h) rowObj[h] = row[i];
      });
      const clsRef = safeString(
        getByAliases(rowObj, ['kelas', 'class', 'namaKelas', 'kodKelas']) ||
          row[0]
      );
      if (clsRef) {
        extractFromClassSubjectMap([clsRef], rowObj);
      }
    }
    return out;
  }

  if (Array.isArray(source)) {
    for (const item of source) {
      if (!isPlainObject(item)) continue;

      const classHints: string[] = [];
      for (const k of [
        'class_id',
        'classId',
        'kelas_id',
        'kelasId',
        'kelas',
        'class',
        'className',
        'namaKelas',
        'kodKelas',
        'classShortName',
        'shortName',
        'name',
        'nama',
        'id',
      ]) {
        for (const r of extractEntityRefs(getByAliases(item, [k]), [
          'id',
          'shortName',
          'kod',
          'name',
          'nama',
        ])) {
          if (!classHints.includes(r)) classHints.push(r);
        }
      }

      // Check known nested subject/mapping keys first
      let nestedEntries = getByAliases(item, [
        'subjek',
        'subjects',
        'senaraiSubjek',
        'senaraiMataPelajaran',
        'matapelajaran',
        'mataPelajaran',
        'pemetaan',
        'senaraiPemetaan',
        'pemetaanSubjek',
        'assignments',
        'mappings',
        'agihan',
        'gandingan',
        'guruSubjek',
        'subjekDiajar',
        'jadual',
        'kadPengajaran',
        'lessonCards',
        'kad',
        'cards',
        'butiran',
        'details',
        'items',
        'records',
        'entries',
        'rows',
        'data',
        'list',
      ]);

      if (Array.isArray(nestedEntries) && classHints.length > 0) {
        extractFromClassSubjectList(classHints, nestedEntries);
        continue;
      }

      if (isPlainObject(nestedEntries) && classHints.length > 0) {
        extractFromClassSubjectMap(classHints, nestedEntries);
        continue;
      }

      // Check if it's a standard flat assignment row (has class ref AND single subject ref)
      // BEFORE scanning arbitrary nested arrays (e.g. `teachers: [{ id, name, shortName }]`
      // from kingnothing-pemetaan-jw.ai.studio JSON exports must NOT be treated as nested subjects!)
      const directRec = normalizeGenericRecord(item, 'assignment', seq++);
      if (directRec.class_id && directRec.subject_id) {
        out.push(directRec);
        continue;
      }

      // Loose fallback: if class row has ANY nested array of objects (excluding metadata & teacher arrays), treat it as subject mappings
      if (nestedEntries === undefined && classHints.length > 0) {
        for (const [k, v] of Object.entries(item)) {
          const nk = normalizeKey(k);
          if (
            META_ROW_KEYS.has(nk) ||
            nk === 'teachers' ||
            nk === 'teacherids' ||
            nk === 'guru' ||
            nk === 'gurus' ||
            nk === 'senaiguru' ||
            nk === 'senaraiguru' ||
            nk === 'coteachers'
          ) {
            continue;
          }
          if (Array.isArray(v) && v.length > 0 && isPlainObject(v[0])) {
            nestedEntries = v;
            break;
          }
        }
        if (Array.isArray(nestedEntries)) {
          extractFromClassSubjectList(classHints, nestedEntries);
          continue;
        }
      }

      // Otherwise treat as a matrix/spreadsheet class row where columns are subject codes/names!
      if (classHints.length > 0) {
        extractFromClassSubjectMap(classHints, item);
      }
    }
    return out;
  }

  if (isPlainObject(source)) {
    for (const [classKey, classVal] of Object.entries(source)) {
      if (Array.isArray(classVal)) {
        extractFromClassSubjectList([classKey], classVal);
      } else if (isPlainObject(classVal)) {
        const classHints = [
          classKey,
          ...extractEntityRefs(classVal, [
            'id',
            'class_id',
            'classId',
            'kelas',
            'shortName',
            'name',
            'namaKelas',
          ]),
        ];
        let nestedList = getByAliases(classVal, [
          'subjek',
          'subjects',
          'senaraiSubjek',
          'senaraiMataPelajaran',
          'pemetaan',
          'senaraiPemetaan',
          'pemetaanSubjek',
          'assignments',
          'mappings',
          'agihan',
          'gandingan',
          'guruSubjek',
          'subjekDiajar',
          'matapelajaran',
          'mataPelajaran',
          'jadual',
          'kadPengajaran',
          'lessonCards',
          'kad',
          'cards',
          'items',
          'butiran',
          'details',
          'records',
          'entries',
          'rows',
          'data',
          'list',
        ]);
        if (nestedList === undefined) {
          for (const [k, v] of Object.entries(classVal)) {
            if (META_ROW_KEYS.has(normalizeKey(k))) continue;
            if (Array.isArray(v) && v.length > 0 && isPlainObject(v[0])) {
              nestedList = v;
              break;
            }
          }
        }
        if (Array.isArray(nestedList)) {
          extractFromClassSubjectList(classHints, nestedList);
        } else if (isPlainObject(nestedList)) {
          extractFromClassSubjectMap(classHints, nestedList);
        } else {
          extractFromClassSubjectMap(classHints, classVal);
        }
      }
    }
  }

  return out;
}

/**
 * Parses an exported Pemetaan JSON file into a unified raw dataset.
 * Supports flat arrays, wrapped objects, categorized objects, nested class mappings,
 * and spreadsheet/matrix `pemetaan_kelas` formats.
 */
export function parsePemetaanJsonPayload(
  rawJsonText: string,
  fileName: string,
  preferredSchoolCode?: string
): ExtractedPemetaanDataset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    throw new Error(
      'Fail yang dimuat naik bukan format JSON yang sah. Sila pastikan anda memuat naik fail .json yang dieksport daripada sistem Pemetaan.'
    );
  }

  const fallbackLabel =
    fileName.replace(/\.json$/i, '').trim() || 'DATA PEMETAAN JSON';
  const prefUpper = (preferredSchoolCode || '').trim().toUpperCase();

  // Helper to split a flat array of Pemetaan records
  const extractFromFlatRecords = (
    items: unknown[],
    explicitSchool?: Partial<PemetaanSchoolProfile>
  ): ExtractedPemetaanDataset => {
    const records: RawPemetaanRecord[] = [];
    items.forEach((entry, idx) => {
      if (!isPlainObject(entry)) return;
      const t = safeString(entry.type).toLowerCase();
      if (t) {
        records.push(normalizeGenericRecord(entry, t, idx));
      } else {
        const maybeAssign = normalizeGenericRecord(entry, 'assignment', idx);
        if (maybeAssign.class_id && maybeAssign.subject_id) {
          records.push(maybeAssign);
        }
      }
    });

    const users = records.filter((r) => r.type === 'user');
    const nonUsers = records.filter((r) => r.type !== 'user');

    let selectedUser: RawPemetaanRecord | undefined;
    if (users.length > 0 && prefUpper) {
      selectedUser = users.find(
        (u) =>
          u.name.toUpperCase() === prefUpper ||
          u.username.toUpperCase() === prefUpper
      );
    }

    if (!selectedUser && users.length === 1) {
      selectedUser = users[0];
    } else if (!selectedUser && users.length > 1) {
      const countByUid = new Map<string, number>();
      for (const r of nonUsers) {
        if (r.username) {
          countByUid.set(r.username, (countByUid.get(r.username) || 0) + 1);
        }
      }
      selectedUser = [...users].sort(
        (a, b) => (countByUid.get(b.id) || 0) - (countByUid.get(a.id) || 0)
      )[0];
    }

    const filterUid = selectedUser?.id;
    const scopedRecords =
      filterUid && users.length > 1
        ? nonUsers.filter((r) => !r.username || r.username === filterUid)
        : nonUsers;

    const school: PemetaanSchoolProfile = {
      id: explicitSchool?.id || selectedUser?.id || 'json_import',
      schoolCode:
        explicitSchool?.schoolCode || selectedUser?.name || prefUpper || 'JSON',
      schoolName:
        explicitSchool?.schoolName ||
        selectedUser?.username ||
        selectedUser?.name ||
        fallbackLabel,
    };

    return {
      school,
      rawTeachers: scopedRecords.filter((r) => r.type === 'teacher'),
      rawClasses: scopedRecords.filter((r) => r.type === 'class'),
      rawSubjects: scopedRecords.filter((r) => r.type === 'subject'),
      rawAssignments: scopedRecords.filter((r) => r.type === 'assignment'),
      rawLevels: scopedRecords.filter((r) => r.type === 'level'),
    };
  };

  // Format 1: Top-level flat array
  if (Array.isArray(parsed)) {
    const hasTypedRecords = parsed.some(
      (item) => isPlainObject(item) && Boolean(safeString(item.type))
    );
    if (hasTypedRecords) {
      return extractFromFlatRecords(parsed);
    }
    const extracted = extractAssignmentsFromFlexibleSource(parsed, 'root_pm');
    return {
      school: {
        id: 'json_import',
        schoolCode: prefUpper || 'JSON',
        schoolName: fallbackLabel,
      },
      rawTeachers: [],
      rawClasses: [],
      rawSubjects: [],
      rawAssignments: extracted,
      rawLevels: [],
    };
  }

  if (!isPlainObject(parsed)) {
    throw new Error(
      'Struktur fail JSON tidak dikenali. Fail mestilah mengandungi senarai rekod atau objek data Pemetaan.'
    );
  }

  // Extract optional school metadata from top-level object
  const schoolObj =
    (isPlainObject(parsed.school) && parsed.school) ||
    (isPlainObject(parsed.user) && parsed.user) ||
    (isPlainObject(parsed.sekolah) && parsed.sekolah) ||
    (isPlainObject(parsed.maklumatSekolah) && parsed.maklumatSekolah) ||
    (isPlainObject(parsed.schoolInfo) && parsed.schoolInfo) ||
    null;

  const metaSchool: Partial<PemetaanSchoolProfile> = {
    id: safeString(schoolObj?.id || parsed.schoolId || parsed.userId),
    schoolCode: safeString(
      getByAliases(schoolObj || parsed, [
        'schoolCode',
        'kodSekolah',
        'code',
        'kod',
        'name',
      ])
    ),
    schoolName: safeString(
      getByAliases(schoolObj || parsed, [
        'schoolName',
        'namaSekolah',
        'username',
        'nama',
        'name',
      ])
    ),
  };

  // Format 0 (PRIORITY — Exact Official kingnothing-pemetaan-jw.ai.studio JSON Export):
  // The official export embeds `rawRecords: { teachers, levels, classes, subjects, assignments }`
  // containing the EXACT SAME raw Firestore documents used by online `runPemetaanMigration`.
  const rawRecordsNode =
    parsed.rawRecords !== undefined
      ? parsed.rawRecords
      : isPlainObject(parsed.data)
      ? parsed.data.rawRecords
      : undefined;
  if (isPlainObject(rawRecordsNode)) {
    const pickRawArr = (key: string): Record<string, unknown>[] => {
      const val = rawRecordsNode[key];
      return Array.isArray(val) ? val.filter(isPlainObject) : [];
    };

    const rawTeachersArr = pickRawArr('teachers');
    const rawLevelsArr = pickRawArr('levels');
    const rawClassesArr = pickRawArr('classes');
    const rawSubjectsArr = pickRawArr('subjects');
    const rawAssignmentsArr = pickRawArr('assignments');

    const totalRawCount =
      rawTeachersArr.length +
      rawLevelsArr.length +
      rawClassesArr.length +
      rawSubjectsArr.length +
      rawAssignmentsArr.length;

    if (totalRawCount > 0) {
      const school: PemetaanSchoolProfile = {
        id: metaSchool.id || 'json_import',
        schoolCode: metaSchool.schoolCode || prefUpper || 'JSON',
        schoolName: metaSchool.schoolName || fallbackLabel,
      };

      return {
        school,
        rawTeachers: rawTeachersArr.map((item, idx) =>
          parseRawFirestoreJsonRecord(item, 'teacher', idx)
        ),
        rawClasses: rawClassesArr.map((item, idx) =>
          parseRawFirestoreJsonRecord(item, 'class', idx)
        ),
        rawSubjects: rawSubjectsArr.map((item, idx) =>
          parseRawFirestoreJsonRecord(item, 'subject', idx)
        ),
        rawAssignments: rawAssignmentsArr.map((item, idx) =>
          parseRawFirestoreJsonRecord(item, 'assignment', idx)
        ),
        rawLevels: rawLevelsArr.map((item, idx) =>
          parseRawFirestoreJsonRecord(item, 'level', idx)
        ),
        assignmentSourceLabel: 'rawRecords (Eksport Rasmi Pemetaan)',
      };
    }
  } else if (Array.isArray(rawRecordsNode) && rawRecordsNode.length > 0) {
    return extractFromFlatRecords(rawRecordsNode, metaSchool);
  }

  // Format 2: Wrapped object containing flat records array (`records`, `data`, `items`, `allData`)
  const flatCandidate =
    (Array.isArray(parsed.records) && parsed.records) ||
    (Array.isArray(parsed.data) && parsed.data) ||
    (Array.isArray(parsed.items) && parsed.items) ||
    (Array.isArray(parsed.allData) && parsed.allData) ||
    null;

  if (flatCandidate) {
    return extractFromFlatRecords(flatCandidate, metaSchool);
  }

  // Format 3: Categorized object (unwrap common wrapper keys like `data`, `backup`, `payload`, `exportData`, `schoolData`)
  const unwrapCandidate = getByAliases(parsed, [
    'data',
    'backup',
    'payload',
    'exportData',
    'schoolData',
    'state',
  ]);
  const container = isPlainObject(unwrapCandidate) ? unwrapCandidate : parsed;
  const detectedKeysSummary = Object.keys(container).slice(0, 12).join(', ');

  const pickArrByAliases = (aliases: string[]): unknown[] => {
    const val = getByAliases(container, aliases);
    return Array.isArray(val) ? val : [];
  };

  const teachersArr = pickArrByAliases([
    'teachers',
    'guru',
    'senaraiGuru',
    'dataGuru',
    'rekodGuru',
  ]);
  const classesArr = pickArrByAliases([
    'classes',
    'kelas',
    'senaraiKelas',
    'dataKelas',
    'rekodKelas',
  ]);
  const subjectsArr = pickArrByAliases([
    'subjects',
    'subjek',
    'senaraiSubjek',
    'dataSubjek',
    'matapelajaran',
    'mataPelajaran',
    'senaraiMataPelajaran',
  ]);
  const levelsArr = pickArrByAliases([
    'levels',
    'tahap',
    'senaraiTahap',
    'tetapanTahap',
  ]);

  // Priority 1: Use `laporan pemetaan kelas` (top-level or nested under `laporan` / `reports` / `rumusan`) for Kad Pengajaran
  let rawAssignments: RawPemetaanRecord[] = [];
  let assignmentSourceLabel: string | undefined;

  const laporanKelasHit = findByAliasesDeep(
    parsed,
    [
      'laporanPemetaanKelas',
      'laporan_pemetaan_kelas',
      'laporan pemetaan kelas',
      'laporanPemetaanMengikutKelas',
      'rumusanPemetaanKelas',
      'rumusanPemetaanMengikutKelas',
      'laporanKelas',
      'rumusanKelas',
      'pemetaanKelasReport',
      'classMappingReport',
      'classReport',
    ],
    3
  );

  if (laporanKelasHit) {
    const extracted = extractAssignmentsFromFlexibleSource(
      laporanKelasHit.value,
      'lap_kelas'
    );
    if (extracted.length > 0) {
      rawAssignments = extracted;
      assignmentSourceLabel = laporanKelasHit.keyPath;
    }
  }

  // Priority 1b: Check nested `laporan.pemetaan_kelas` / `laporan.kelas` / `reports.kelas`
  if (rawAssignments.length === 0) {
    const reportContainer = getByAliases(parsed, [
      'laporan',
      'reports',
      'report',
      'rumusan',
    ]);
    if (isPlainObject(reportContainer)) {
      const innerHit = findByAliasesDeep(
        reportContainer,
        [
          'pemetaanKelas',
          'pemetaan_kelas',
          'pemetaan kelas',
          'kelas',
          'classes',
          'byClass',
          'mengikutKelas',
        ],
        2
      );
      if (innerHit) {
        const extracted = extractAssignmentsFromFlexibleSource(
          innerHit.value,
          'lap_inner'
        );
        if (extracted.length > 0) {
          rawAssignments = extracted;
          assignmentSourceLabel = `laporan.${innerHit.keyPath}`;
        }
      }
    }
  }

  // Priority 2: General `pemetaan kelas` / `assignments` / `lessonCards` keys
  if (rawAssignments.length === 0) {
    const generalHit = findByAliasesDeep(
      container,
      [
        'pemetaanKelas',
        'pemetaan_kelas',
        'pemetaan kelas',
        'dataPemetaanKelas',
        'pemetaan',
        'dataPemetaan',
        'rekodPemetaan',
        'jadualPemetaan',
        'rumusanPemetaan',
        'assignments',
        'assignment',
        'classAssignments',
        'subjectAssignments',
        'classMappings',
        'classSubjects',
        'mappings',
        'mapping',
        'lessonCards',
        'kadPengajaran',
        'cards',
        'agihan',
        'agihanKelas',
        'agihanSubjek',
        'tugasMengajar',
        'gandingan',
        'matriks',
        'matrix',
      ],
      2
    );
    if (generalHit) {
      const extracted = extractAssignmentsFromFlexibleSource(
        generalHit.value,
        'pm_src'
      );
      if (extracted.length > 0) {
        rawAssignments = extracted;
        assignmentSourceLabel = generalHit.keyPath;
      }
    }
  }

  // Priority 3: Loose fallback scan — explicitly prioritize keys containing `kelas` and SKIP teacher-centric reports (`guru`/`teacher`)
  if (rawAssignments.length === 0) {
    const entries = Object.entries(container).sort(([a], [b]) => {
      const na = normalizeKey(a);
      const nb = normalizeKey(b);
      const score = (n: string) =>
        (n.includes('laporankelas') || n.includes('pemetaankelas') ? 3 : 0) +
        (n.includes('kelas') || n.includes('class') ? 2 : 0) +
        (n.includes('pemetaan') || n.includes('laporan') ? 1 : 0);
      return score(nb) - score(na);
    });

    for (const [k, v] of entries) {
      const nk = normalizeKey(k);
      if (nk.includes('guru') || nk.includes('teacher')) continue;
      if (
        nk.includes('pemetaan') ||
        nk.includes('laporan') ||
        nk.includes('rumusan') ||
        nk.includes('assign') ||
        nk.includes('map') ||
        nk.includes('agihan') ||
        nk.includes('kad') ||
        nk.includes('matrik') ||
        nk.includes('matrix')
      ) {
        const candidate = extractAssignmentsFromFlexibleSource(v, `scan_${nk}`);
        if (candidate.length > 0) {
          rawAssignments = candidate;
          assignmentSourceLabel = k;
          break;
        }
      }
    }
  }

  // Priority 4: Check if individual class items inside `classes`/`kelas` carry nested pemetaan/subjects!
  if (rawAssignments.length === 0 && classesArr.length > 0) {
    const nestedFromClasses = extractAssignmentsFromFlexibleSource(
      classesArr,
      'cls_pm'
    );
    if (nestedFromClasses.length > 0) {
      rawAssignments = nestedFromClasses;
      assignmentSourceLabel = 'kelas (bersarang)';
    }
  }

  const mapList = (arr: unknown[], type: string): RawPemetaanRecord[] =>
    arr
      .filter(isPlainObject)
      .map((item, idx) => normalizeGenericRecord(item, type, idx));

  const school: PemetaanSchoolProfile = {
    id: metaSchool.id || 'json_import',
    schoolCode: metaSchool.schoolCode || prefUpper || 'JSON',
    schoolName: metaSchool.schoolName || fallbackLabel,
  };

  return {
    school,
    rawTeachers: mapList(teachersArr, 'teacher'),
    rawClasses: mapList(classesArr, 'class'),
    rawSubjects: mapList(subjectsArr, 'subject'),
    rawAssignments,
    rawLevels: mapList(levelsArr, 'level'),
    detectedKeysSummary,
    assignmentSourceLabel,
  };
}

interface SharedMigrationCallbacks {
  mode: PemetaanMigrationMode;
  previousCounts: {
    teachers: number;
    classes: number;
    subjects: number;
    lessonCards: number;
    scheduledItems: number;
  };
  onDeleteAllPreviousData: () => void;
  onCommitMigratedData: (bundle: PemetaanMigratedBundle) => void;
  emit: (
    stage: PemetaanMigrationStage,
    percent: number,
    phase: string,
    logLine?: string,
    errorMessage?: string
  ) => void;
  counts: {
    teachers: number;
    classes: number;
    subjects: number;
    lessonCards: number;
  };
}

const COMMON_SUBJECT_SYNONYMS: Record<string, string[]> = {
  BM: ['BAHASA MELAYU', 'BM'],
  BI: ['BAHASA INGGERIS', 'ENGLISH', 'BI'],
  MT: ['MATEMATIK', 'MATHEMATICS', 'MATH', 'MT'],
  SN: ['SAINS', 'SCIENCE', 'SC', 'SN'],
  PI: ['PENDIDIKAN ISLAM', 'PI', 'PAI'],
  PM: ['PENDIDIKAN MORAL', 'PM'],
  PJ: ['PENDIDIKAN JASMANI', 'PJ', 'PJK'],
  PK: ['PENDIDIKAN KESIHATAN', 'PK'],
  PSV: ['PENDIDIKAN SENI VISUAL', 'PSV', 'SENI'],
  PMZ: ['PENDIDIKAN MUZIK', 'MUZIK', 'MZ', 'PMZ'],
  BA: ['BAHASA ARAB', 'BA'],
  BT: ['BAHASA TAMIL', 'BT'],
  BC: ['BAHASA CINA', 'BC'],
  SEJ: ['SEJARAH', 'SEJ'],
  RBT: ['REKA BENTUK DAN TEKNOLOGI', 'REKA BENTUK & TEKNOLOGI', 'RBT'],
  PER: ['PERHIMPUNAN', 'PERHIMPUNAN RASMI', 'PER', 'PH'],
};

async function executeDeleteAndMigratePipeline(
  dataset: ExtractedPemetaanDataset,
  cb: SharedMigrationCallbacks
): Promise<PemetaanMigratedBundle> {
  const {
    school,
    rawTeachers,
    rawClasses,
    rawSubjects,
    rawAssignments,
    rawLevels,
  } = dataset;
  const {
    previousCounts,
    onDeleteAllPreviousData,
    onCommitMigratedData,
    emit,
    counts,
  } = cb;

  if (
    rawTeachers.length === 0 &&
    rawClasses.length === 0 &&
    rawSubjects.length === 0 &&
    rawAssignments.length === 0
  ) {
    throw new Error(
      `Tiada data Guru, Kelas, Subjek, atau Pemetaan Kelas ditemui bagi "${school.schoolName}". Sila semak fail atau akaun Pemetaan anda.`
    );
  }

  // Stage 3: Delete ALL previous data before migrating new records
  emit(
    'delete',
    70,
    'Memadam semua data lama sebelum import...',
    `Memadam data sedia ada (${previousCounts.teachers} Guru, ${previousCounts.classes} Kelas, ${previousCounts.subjects} Subjek, ${previousCounts.lessonCards} Kad Pengajaran, ${previousCounts.scheduledItems} Slot Jadual)...`
  );
  onDeleteAllPreviousData();
  await waitTick(240);

  emit(
    'delete',
    76,
    'Semua data lama telah dipadam sepenuhnya.',
    'Pembersihan selesai: semua rekod Guru, Kelas, Subjek, Kad Pengajaran & Jadual lama telah dipadam.'
  );

  // Stage 4: Migrate & transform into Teacher, SchoolClass, Subject, LessonCard
  // Loose multi-index Teacher resolver
  const teacherLookup = new Map<string, string>();
  const migratedTeachers: Teacher[] = [];
  const seenTeacherIds = new Set<string>();

  const registerTeacherLookup = (rawId: string, t: Teacher) => {
    const keys = [
      rawId,
      t.id,
      normalizeLookupToken(rawId),
      normalizeLookupToken(t.fullName),
      normalizeLookupToken(t.shortName),
      stripHonorifics(t.fullName),
      stripHonorifics(t.shortName),
      stripPatronymic(t.fullName),
    ];
    for (const k of keys) {
      if (k && !teacherLookup.has(k)) {
        teacherLookup.set(k, t.id);
      }
    }
  };

  const resolveTeacherId = (ref: string): string | undefined => {
    const trimmed = ref.trim();
    if (!trimmed || isPlaceholderValue(trimmed)) return undefined;
    const norm = normalizeLookupToken(trimmed);
    const stripped = stripHonorifics(trimmed);
    const noPatr = stripPatronymic(trimmed);

    const direct =
      teacherLookup.get(trimmed) ||
      teacherLookup.get(norm) ||
      teacherLookup.get(stripped) ||
      teacherLookup.get(noPatr);
    if (direct) return direct;

    // Loose partial / word match against existing teachers (minimum 3 chars)
    if (stripped.length >= 3) {
      const partialMatches = migratedTeachers.filter((t) => {
        const tf = stripHonorifics(t.fullName);
        const ts = stripHonorifics(t.shortName);
        return (
          (ts.length >= 3 && (stripped === ts || stripped.includes(ts) || ts.includes(stripped))) ||
          (tf.length >= 3 && (tf.includes(stripped) || stripped.includes(tf))) ||
          (noPatr.length >= 3 && (tf.includes(noPatr) || noPatr.includes(ts)))
        );
      });
      if (partialMatches.length === 1) {
        return partialMatches[0].id;
      }
    }
    return undefined;
  };

  // 4a. Teachers
  emit(
    'migrate',
    81,
    'Memigrasi rekod Guru...',
    `Memproses & mengimport ${rawTeachers.length} rekod Guru...`
  );

  const sortedRawTeachers = [...rawTeachers].sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  for (const rt of sortedRawTeachers) {
    if (!rt.name) continue;
    const newId = `pm_t_${rt.id}`;
    if (seenTeacherIds.has(newId)) continue;
    seenTeacherIds.add(newId);

    const teacher: Teacher = {
      id: newId,
      fullName: rt.name.toUpperCase(),
      shortName: deriveTeacherShortName(rt.name, rt.subject),
      role:
        rt.maxHours > 0
          ? `Guru Akademik · Had ${rt.maxHours}w/minggu`
          : rt.role || 'Guru Akademik',
      timeOff: [],
    };
    migratedTeachers.push(teacher);
    registerTeacherLookup(rt.id, teacher);
  }

  counts.teachers = migratedTeachers.length;
  await waitTick(120);

  // 4b. Classes
  emit(
    'migrate',
    86,
    `Memigrasi rekod Kelas (${migratedTeachers.length} guru selesai)...`,
    `Berjaya migrasi ${migratedTeachers.length} Guru. Memproses ${rawClasses.length} Kelas...`
  );

  const levelLookupByYear = new Map<string, string>();
  for (const lv of rawLevels) {
    if (lv.role && (lv.level || lv.name)) {
      levelLookupByYear.set(lv.role.toUpperCase(), lv.level || lv.name);
    }
  }

  const classLookup = new Map<string, string>();
  const migratedClasses: SchoolClass[] = [];
  const seenClassIds = new Set<string>();

  const registerClassLookup = (rawId: string, cls: SchoolClass) => {
    const keys = [
      rawId,
      cls.id,
      normalizeLookupToken(rawId),
      normalizeLookupToken(cls.name),
      normalizeLookupToken(cls.shortName),
      normalizeLookupToken(cls.name).replace(/\s+/g, ''),
      normalizeLookupToken(cls.shortName).replace(/\s+/g, ''),
    ];
    for (const k of keys) {
      if (k && !classLookup.has(k)) {
        classLookup.set(k, cls.id);
      }
    }
  };

  const resolveClassIdLoose = (hints: string[]): string | undefined => {
    for (const rawRef of hints) {
      const trimmed = rawRef.trim();
      if (!trimmed || isPlaceholderValue(trimmed)) continue;
      const norm = normalizeLookupToken(trimmed);
      const compact = norm.replace(/\s+/g, '');

      const direct =
        classLookup.get(trimmed) ||
        classLookup.get(norm) ||
        classLookup.get(compact);
      if (direct) return direct;

      // Strip wrappers like "KELAS 1 ARIF", "1 ARIF (TAHAP 1)", "TAHUN 1 - 1 ARIF"
      const cleaned = norm
        .replace(/^KELAS\s+/i, '')
        .replace(/^TAHUN\s+\d+\s*[-:]\s*/i, '')
        .replace(/\s*\([^)]*\)\s*/g, ' ')
        .replace(/\s*-\s*TAHAP\s*\d+$/i, '')
        .trim();
      if (cleaned) {
        const cleanedHit =
          classLookup.get(cleaned) ||
          classLookup.get(cleaned.replace(/\s+/g, ''));
        if (cleanedHit) return cleanedHit;
      }

      // Split compound labels like "1A - 1 ARIF" or "1 ARIF | 1A"
      const segments = cleaned
        .split(/[-|:/]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const seg of segments) {
        const segHit =
          classLookup.get(seg) || classLookup.get(seg.replace(/\s+/g, ''));
        if (segHit) return segHit;
      }

      // Substring match if unambiguous
      const fuzzyMatches = migratedClasses.filter((c) => {
        const cn = normalizeLookupToken(c.name);
        const cs = normalizeLookupToken(c.shortName);
        return (
          (cn.length >= 2 && (cleaned.includes(cn) || cn.includes(cleaned))) ||
          (cs.length >= 2 && cleaned === cs)
        );
      });
      if (fuzzyMatches.length === 1) return fuzzyMatches[0].id;
    }
    return undefined;
  };

  const sortedRawClasses = [...rawClasses].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true })
  );

  for (const rc of sortedRawClasses) {
    if (!rc.name) continue;
    const newId = `pm_c_${rc.id}`;
    if (seenClassIds.has(newId)) continue;
    seenClassIds.add(newId);

    const tahap = resolveTahap(
      rc.level,
      rc.class_id,
      rc.name,
      levelLookupByYear
    );
    const mappedClassTeacherId = rc.role ? resolveTeacherId(rc.role) || '' : '';

    const cls: SchoolClass = {
      id: newId,
      name: rc.name.toUpperCase(),
      shortName: deriveClassShortName(rc.name, rc.subject),
      tahap,
      classTeacherId: mappedClassTeacherId,
      timeOff: [],
    };
    migratedClasses.push(cls);
    registerClassLookup(rc.id, cls);
  }

  counts.classes = migratedClasses.length;
  await waitTick(120);

  // 4c. Subjects
  emit(
    'migrate',
    91,
    `Memigrasi rekod Subjek (${migratedClasses.length} kelas selesai)...`,
    `Berjaya migrasi ${migratedClasses.length} Kelas. Memproses ${rawSubjects.length} Subjek...`
  );

  const subjectLookup = new Map<string, string>();
  const migratedSubjects: Subject[] = [];
  const seenSubjectIds = new Set<string>();

  const registerSubjectLookup = (rawId: string, subj: Subject) => {
    const keys = [
      rawId,
      subj.id,
      normalizeLookupToken(rawId),
      normalizeLookupToken(subj.shortName),
      normalizeLookupToken(subj.fullName),
      normalizeLookupToken(subj.shortName).replace(/\s+/g, ''),
      normalizeLookupToken(subj.fullName).replace(/\s+/g, ''),
    ];
    for (const k of keys) {
      if (k && !subjectLookup.has(k)) {
        subjectLookup.set(k, subj.id);
      }
    }
  };

  const resolveSubjectIdLoose = (hints: string[]): string | undefined => {
    for (const rawRef of hints) {
      const trimmed = rawRef.trim();
      if (!trimmed || isPlaceholderValue(trimmed)) continue;
      const norm = normalizeLookupToken(trimmed);
      const compact = norm.replace(/\s+/g, '');

      const direct =
        subjectLookup.get(trimmed) ||
        subjectLookup.get(norm) ||
        subjectLookup.get(compact);
      if (direct) return direct;

      // Split compound forms like "BM - BAHASA MELAYU" or "BAHASA MELAYU (BM)"
      const parenCode = norm.match(/\(([^)]+)\)/)?.[1]?.trim();
      const withoutParens = norm.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
      const segments = [
        parenCode,
        withoutParens,
        ...withoutParens.split(/[-|:/]+/).map((s) => s.trim()),
      ].filter((s): s is string => Boolean(s));

      for (const seg of segments) {
        const hit =
          subjectLookup.get(seg) ||
          subjectLookup.get(seg.replace(/\s+/g, ''));
        if (hit) return hit;
      }

      // Common Malaysian subject synonyms (MT <-> MATH <-> MATEMATIK, SN <-> SC <-> SAINS, etc.)
      for (const synonyms of Object.values(COMMON_SUBJECT_SYNONYMS)) {
        if (segments.some((seg) => synonyms.includes(seg))) {
          for (const syn of synonyms) {
            const synHit =
              subjectLookup.get(syn) ||
              subjectLookup.get(syn.replace(/\s+/g, ''));
            if (synHit) return synHit;
          }
        }
      }

      // Unambiguous substring match
      const fuzzy = migratedSubjects.filter((s) => {
        const sn = normalizeLookupToken(s.fullName);
        const sc = normalizeLookupToken(s.shortName);
        return (
          (sc.length >= 2 && (withoutParens === sc || sc.startsWith(`${withoutParens} `))) ||
          (sn.length >= 4 && (withoutParens.includes(sn) || sn.includes(withoutParens)))
        );
      });
      if (fuzzy.length === 1) return fuzzy[0].id;
    }
    return undefined;
  };

  const subjectRawPeriodsMap = new Map<
    string,
    { t1: number; t2: number; t3: number; fallback: number }
  >();

  const sortedRawSubjects = [...rawSubjects].sort((a, b) =>
    (a.class_id || a.name).localeCompare(b.class_id || b.name)
  );

  sortedRawSubjects.forEach((rs, idx) => {
    if (!rs.name && !rs.class_id) return;
    const newId = `pm_s_${rs.id}`;
    if (seenSubjectIds.has(newId)) return;
    seenSubjectIds.add(newId);

    const fullName = (rs.name || rs.class_id).trim();
    const shortName = (rs.class_id || rs.name.slice(0, 6)).trim().toUpperCase();

    subjectRawPeriodsMap.set(newId, {
      t1: parsePeriodCount(rs.role),
      t2: parsePeriodCount(rs.subject),
      t3: parsePeriodCount(rs.subject_id),
      fallback: rs.defaultPeriods || 0,
    });

    const subj: Subject = {
      id: newId,
      shortName,
      fullName,
      color: pickSubjectColor(shortName, fullName, idx),
      timeOff: [],
    };
    migratedSubjects.push(subj);
    registerSubjectLookup(rs.id, subj);
  });

  counts.subjects = migratedSubjects.length;
  await waitTick(120);

  // 4d. Lesson Cards (Kad Pengajaran) by Kelas — loose matching, ignoring incomplete auxiliary fields
  emit(
    'migrate',
    96,
    `Membina Kad Pengajaran mengikut Kelas (${rawAssignments.length} rekod Pemetaan)...`,
    `Berjaya migrasi ${migratedSubjects.length} Subjek. Memadankan Kad Pengajaran mengikut Kelas, Guru, Subjek & Jumlah Waktu...`
  );

  const classObjMap = new Map(migratedClasses.map((c) => [c.id, c]));
  const subjectObjMap = new Map(migratedSubjects.map((s) => [s.id, s]));

  const groupedAssignments = new Map<
    string,
    {
      classId: string;
      subjectId: string;
      teacherIds: string[];
      firstRawId: string;
      explicitBlocks?: number[];
      explicitPeriods?: number;
    }
  >();

  let skippedAssignments = 0;
  let orphanedSubjectAssignments = 0;
  let autoCreatedEntities = 0;
  let defaultedPeriodCards = 0;

  for (const ra of rawAssignments) {
    const classHints = Array.from(
      new Set([ra.class_id, ...(ra.extraClassHints || [])].filter(Boolean))
    );
    const subjectHints = Array.from(
      new Set([ra.subject_id, ...(ra.extraSubjectHints || [])].filter(Boolean))
    );

    let mappedClassId = resolveClassIdLoose(classHints);
    let mappedSubjectId = resolveSubjectIdLoose(subjectHints);

    // Loose auto-create for readable class names found in Pemetaan Kelas
    const primaryClassLabel = classHints.find(
      (h) => !isPlaceholderValue(h) && !/^\d{8,}$/.test(h)
    );
    if (!mappedClassId && primaryClassLabel) {
      const autoClsId = `pm_c_auto_${migratedClasses.length + 1}`;
      const autoCls: SchoolClass = {
        id: autoClsId,
        name: primaryClassLabel.toUpperCase(),
        shortName: deriveClassShortName(primaryClassLabel, ''),
        tahap: resolveTahap('', '', primaryClassLabel, levelLookupByYear),
        classTeacherId: '',
        timeOff: [],
      };
      migratedClasses.push(autoCls);
      classObjMap.set(autoClsId, autoCls);
      registerClassLookup(primaryClassLabel, autoCls);
      mappedClassId = autoClsId;
      autoCreatedEntities++;
    }

    // Loose auto-create for readable subject names/codes found in Pemetaan Kelas
    const primarySubjectLabel = subjectHints.find(
      (h) => !isPlaceholderValue(h) && !/^\d{8,}$/.test(h)
    );
    if (!mappedSubjectId && primarySubjectLabel) {
      const autoSubjId = `pm_s_auto_${migratedSubjects.length + 1}`;
      const cleanLabel = primarySubjectLabel.trim();
      const shortName = cleanLabel.toUpperCase().slice(0, 14);
      const autoSubj: Subject = {
        id: autoSubjId,
        shortName,
        fullName: cleanLabel,
        color: pickSubjectColor(shortName, cleanLabel, migratedSubjects.length),
        timeOff: [],
      };
      migratedSubjects.push(autoSubj);
      subjectObjMap.set(autoSubjId, autoSubj);
      registerSubjectLookup(cleanLabel, autoSubj);
      mappedSubjectId = autoSubjId;
      autoCreatedEntities++;
    }

    if (!mappedClassId || !mappedSubjectId) {
      if (mappedClassId && !mappedSubjectId && subjectHints.length > 0) {
        orphanedSubjectAssignments++;
      }
      skippedAssignments++;
      continue;
    }

    const rawTeacherRefs = [
      ...(ra.extraTeacherRefs || []),
      ra.teacher_id,
      ra.role,
      ra.subject,
    ].filter((r) => Boolean(r) && !isPlaceholderValue(r));

    const validTeachers: string[] = [];
    for (const ref of rawTeacherRefs) {
      let mappedT = resolveTeacherId(ref);
      // Auto-add readable teacher name if not already listed in teachers
      if (!mappedT && !/^\d{8,}$/.test(ref.trim())) {
        const autoTId = `pm_t_auto_${migratedTeachers.length + 1}`;
        const autoT: Teacher = {
          id: autoTId,
          fullName: ref.trim().toUpperCase(),
          shortName: deriveTeacherShortName(ref.trim(), ''),
          role: 'Guru Akademik',
          timeOff: [],
        };
        migratedTeachers.push(autoT);
        registerTeacherLookup(ref.trim(), autoT);
        mappedT = autoTId;
        autoCreatedEntities++;
      }
      if (mappedT && !validTeachers.includes(mappedT)) {
        validTeachers.push(mappedT);
      }
    }

    const key = `${mappedClassId}::${mappedSubjectId}`;
    const existing = groupedAssignments.get(key);
    if (existing) {
      for (const tid of validTeachers) {
        if (!existing.teacherIds.includes(tid)) {
          existing.teacherIds.push(tid);
        }
      }
      if (!existing.explicitPeriods && ra.explicitPeriods) {
        existing.explicitPeriods = ra.explicitPeriods;
      }
      if (!existing.explicitBlocks && ra.explicitBlocks) {
        existing.explicitBlocks = ra.explicitBlocks;
      }
    } else {
      groupedAssignments.set(key, {
        classId: mappedClassId,
        subjectId: mappedSubjectId,
        teacherIds: validTeachers,
        firstRawId: ra.id,
        explicitBlocks: ra.explicitBlocks,
        explicitPeriods: ra.explicitPeriods,
      });
    }
  }

  // Update counts in case loose matching auto-created missing class/subject/teacher entries
  counts.teachers = migratedTeachers.length;
  counts.classes = migratedClasses.length;
  counts.subjects = migratedSubjects.length;

  const migratedLessonCards: LessonCard[] = [];
  let totalWeeklyPeriods = 0;

  for (const entry of groupedAssignments.values()) {
    const cls = classObjMap.get(entry.classId);
    const subj = subjectObjMap.get(entry.subjectId);
    if (!cls || !subj) {
      skippedAssignments++;
      continue;
    }

    let blocks: number[];
    if (entry.explicitBlocks && entry.explicitBlocks.length > 0) {
      blocks = isSinglePeriodPerDaySubject(subj)
        ? Array.from(
            { length: entry.explicitBlocks.reduce((a, b) => a + b, 0) },
            () => 1
          )
        : entry.explicitBlocks;
    } else {
      const periodsCfg = subjectRawPeriodsMap.get(entry.subjectId) || {
        t1: 0,
        t2: 0,
        t3: 0,
        fallback: 0,
      };
      let rawPeriods =
        entry.explicitPeriods && entry.explicitPeriods > 0
          ? entry.explicitPeriods
          : cls.tahap === 1
          ? periodsCfg.t1
          : cls.tahap === 3
          ? periodsCfg.t3
          : periodsCfg.t2;

      // Fallback across other Tahap columns or general subject period
      if (rawPeriods <= 0) {
        rawPeriods =
          periodsCfg.fallback ||
          periodsCfg.t2 ||
          periodsCfg.t1 ||
          periodsCfg.t3 ||
          0;
      }

      // Loose mode: never drop a valid (Kelas + Subjek) card even if periods or teacher were incomplete
      if (rawPeriods <= 0) {
        rawPeriods =
          isPerhimpunanSubject(subj) ||
          subj.shortName === 'PK' ||
          subj.shortName === 'MZ' ||
          subj.shortName === 'PMZ'
            ? 1
            : 2;
        defaultedPeriodCards++;
      }

      blocks = buildLessonBlocks(rawPeriods, subj);
    }

    const cardWeeklyPeriods = blocks.reduce((acc, b) => acc + b, 0);
    totalWeeklyPeriods += cardWeeklyPeriods;

    const isPerhimpunan = isPerhimpunanSubject(subj) && cardWeeklyPeriods === 1;

    migratedLessonCards.push({
      id: `pm_lc_${entry.firstRawId}`,
      classId: entry.classId,
      subjectId: entry.subjectId,
      teacherIds: entry.teacherIds,
      blocks,
      ...(isPerhimpunan
        ? { fixedSlot: { day: 'ISNIN', periodCode: '1' } }
        : {}),
    });
  }

  counts.lessonCards = migratedLessonCards.length;

  const bundle: PemetaanMigratedBundle = {
    school,
    teachers: migratedTeachers,
    classes: migratedClasses,
    subjects: migratedSubjects,
    lessonCards: migratedLessonCards,
    stats: {
      teacherCount: migratedTeachers.length,
      classCount: migratedClasses.length,
      subjectCount: migratedSubjects.length,
      lessonCardCount: migratedLessonCards.length,
      totalWeeklyPeriods,
      skippedAssignments,
    },
  };

  onCommitMigratedData(bundle);
  await waitTick(100);

  const extraNotes: string[] = [];
  if (autoCreatedEntities > 0) {
    extraNotes.push(`${autoCreatedEntities} entiti dipadankan secara longgar`);
  }
  if (defaultedPeriodCards > 0) {
    extraNotes.push(`${defaultedPeriodCards} kad guna waktu lalai`);
  }
  if (orphanedSubjectAssignments > 0) {
    extraNotes.push(
      `${orphanedSubjectAssignments} rekod subjek dipadam/tiada dalam senarai subjek diabaikan`
    );
  }
  const otherSkipped = skippedAssignments - orphanedSubjectAssignments;
  if (otherSkipped > 0) {
    extraNotes.push(`${otherSkipped} rekod kosong/tidak lengkap diabaikan`);
  }

  emit(
    'completed',
    100,
    `Import Pemetaan selesai bagi ${school.schoolName} (${school.schoolCode})!`,
    `MIGRASI SELESAI: ${migratedTeachers.length} Guru, ${migratedClasses.length} Kelas, ${migratedSubjects.length} Subjek, ${migratedLessonCards.length} Kad Pengajaran (${totalWeeklyPeriods} jumlah waktu/minggu)${
      extraNotes.length > 0 ? ` · ${extraNotes.join(' · ')}` : ''
    }.`
  );

  return bundle;
}

export interface RunPemetaanMigrationOptions {
  schoolCode: string;
  password: string;
  previousCounts: {
    teachers: number;
    classes: number;
    subjects: number;
    lessonCards: number;
    scheduledItems: number;
  };
  onProgress: (progress: PemetaanMigrationProgress) => void;
  onDeleteAllPreviousData: () => void;
  onCommitMigratedData: (bundle: PemetaanMigratedBundle) => void;
  signal?: AbortSignal;
}

/**
 * Full end-to-end live migration pipeline via school login:
 * 1. Authenticate school using Kod Sekolah & Kata Laluan against kingnothing-pemetaan-jw.ai.studio
 * 2. Download school-specific Guru, Kelas, Tahap, Subjek, and Pemetaan (Assignments)
 * 3. Delete ALL previous app data cleanly
 * 4. Transform & import Guru, Kelas, Subjek, and Kad Pengajaran with live progress updates
 */
export async function runPemetaanMigration(
  options: RunPemetaanMigrationOptions
): Promise<PemetaanMigratedBundle> {
  const {
    schoolCode,
    password,
    previousCounts,
    onProgress,
    onDeleteAllPreviousData,
    onCommitMigratedData,
    signal,
  } = options;

  const logs: string[] = [];
  const counts = {
    teachers: 0,
    classes: 0,
    subjects: 0,
    lessonCards: 0,
  };
  let schoolProfile: PemetaanSchoolProfile | undefined;

  const emit = (
    stage: PemetaanMigrationStage,
    percent: number,
    phase: string,
    logLine?: string,
    errorMessage?: string
  ) => {
    if (logLine) {
      logs.push(`[${formatLogTime()}] ${logLine}`);
    }
    onProgress({
      mode: 'login',
      stage,
      percent,
      phase,
      school: schoolProfile,
      counts: { ...counts },
      logs: [...logs],
      errorMessage,
    });
  };

  try {
    // Stage 1: Authenticate school
    emit(
      'auth',
      8,
      'Menghubungkan ke pangkalan data Pemetaan...',
      `Menyambung ke kingnothing-pemetaan-jw.ai.studio untuk Kod Sekolah "${schoolCode.trim().toUpperCase()}"...`
    );

    schoolProfile = await authenticatePemetaanSchool(
      schoolCode,
      password,
      signal
    );

    emit(
      'auth',
      18,
      `Pengesahan berjaya: ${schoolProfile.schoolName}`,
      `Log masuk disahkan: ${schoolProfile.schoolCode} — ${schoolProfile.schoolName}.`
    );

    // Stage 2: Download school records from Pemetaan
    emit(
      'fetch',
      26,
      'Memuat turun senarai Guru dari Pemetaan...',
      'Memuat turun rekod Guru sekolah...'
    );
    const rawTeachers = await fetchSchoolRecordsByType(
      schoolProfile.id,
      'teacher',
      signal
    );

    emit(
      'fetch',
      36,
      `Memuat turun senarai Kelas & Tahap (${rawTeachers.length} guru ditemui)...`,
      `Berjaya muat turun ${rawTeachers.length} rekod Guru. Memuat turun rekod Kelas & Tahap...`
    );
    const [rawClasses, rawLevels] = await Promise.all([
      fetchSchoolRecordsByType(schoolProfile.id, 'class', signal),
      fetchSchoolRecordsByType(schoolProfile.id, 'level', signal),
    ]);

    emit(
      'fetch',
      46,
      `Memuat turun senarai Subjek (${rawClasses.length} kelas ditemui)...`,
      `Berjaya muat turun ${rawClasses.length} rekod Kelas & ${rawLevels.length} tetapan Tahap. Memuat turun Subjek...`
    );
    const rawSubjects = await fetchSchoolRecordsByType(
      schoolProfile.id,
      'subject',
      signal
    );

    emit(
      'fetch',
      56,
      `Memuat turun rekod Pemetaan Kad Pengajaran (${rawSubjects.length} subjek ditemui)...`,
      `Berjaya muat turun ${rawSubjects.length} rekod Subjek. Memuat turun Pemetaan Tugas Mengajar...`
    );
    const rawAssignments = await fetchSchoolRecordsByType(
      schoolProfile.id,
      'assignment',
      signal
    );

    emit(
      'fetch',
      64,
      'Semua data sumber berjaya dimuat turun.',
      `Muat turun selesai: ${rawTeachers.length} Guru, ${rawClasses.length} Kelas, ${rawSubjects.length} Subjek, ${rawAssignments.length} Pemetaan.`
    );

    return await executeDeleteAndMigratePipeline(
      {
        school: schoolProfile,
        rawTeachers,
        rawClasses,
        rawSubjects,
        rawAssignments,
        rawLevels,
      },
      {
        mode: 'login',
        previousCounts,
        onDeleteAllPreviousData,
        onCommitMigratedData,
        emit,
        counts,
      }
    );
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Ralat tidak dijangka semasa mengimport data Pemetaan.';
    emit('error', 0, 'Proses import dihentikan.', `RALAT: ${message}`, message);
    throw err;
  }
}

export interface RunPemetaanJsonFileMigrationOptions {
  file: File;
  preferredSchoolCode?: string;
  previousCounts: {
    teachers: number;
    classes: number;
    subjects: number;
    lessonCards: number;
    scheduledItems: number;
  };
  onProgress: (progress: PemetaanMigrationProgress) => void;
  onDeleteAllPreviousData: () => void;
  onCommitMigratedData: (bundle: PemetaanMigratedBundle) => void;
}

/**
 * Full end-to-end live migration pipeline from an uploaded Pemetaan JSON file
 * (exported from https://kingnothing-pemetaan-jw.ai.studio) WITHOUT requiring login.
 */
export async function runPemetaanJsonFileMigration(
  options: RunPemetaanJsonFileMigrationOptions
): Promise<PemetaanMigratedBundle> {
  const {
    file,
    preferredSchoolCode,
    previousCounts,
    onProgress,
    onDeleteAllPreviousData,
    onCommitMigratedData,
  } = options;

  const logs: string[] = [];
  const counts = {
    teachers: 0,
    classes: 0,
    subjects: 0,
    lessonCards: 0,
  };
  let schoolProfile: PemetaanSchoolProfile | undefined;

  const emit = (
    stage: PemetaanMigrationStage,
    percent: number,
    phase: string,
    logLine?: string,
    errorMessage?: string
  ) => {
    if (logLine) {
      logs.push(`[${formatLogTime()}] ${logLine}`);
    }
    onProgress({
      mode: 'json',
      stage,
      percent,
      phase,
      school: schoolProfile,
      counts: { ...counts },
      logs: [...logs],
      errorMessage,
    });
  };

  try {
    // Stage 1: Validate & read JSON file (no login needed)
    emit(
      'auth',
      14,
      `Membaca fail JSON "${file.name}"...`,
      `Memuat naik fail Pemetaan JSON: ${file.name} (${(file.size / 1024).toFixed(1)} KB)...`
    );

    if (file.size === 0) {
      throw new Error('Fail JSON yang dipilih adalah kosong.');
    }
    if (file.size > MAX_JSON_FILE_BYTES) {
      throw new Error(
        'Saiz fail melebihi had maksimum 15 MB. Sila pilih fail eksport JSON Pemetaan yang sah.'
      );
    }

    const rawText = await file.text();
    await waitTick(120);

    // Stage 2: Parse & validate records before deleting old data
    emit(
      'fetch',
      40,
      'Menghurai & mengesahkan struktur data JSON Pemetaan...',
      'Menghurai rekod Guru, Kelas, Subjek, Tahap & Pemetaan Kelas daripada fail JSON...'
    );

    const dataset = parsePemetaanJsonPayload(
      rawText,
      file.name,
      preferredSchoolCode
    );
    schoolProfile = dataset.school;
    await waitTick(140);

    emit(
      'fetch',
      64,
      `Fail disahkan: ${dataset.rawTeachers.length} Guru, ${dataset.rawClasses.length} Kelas, ${dataset.rawSubjects.length} Subjek, ${dataset.rawAssignments.length} Pemetaan.`,
      `Data JSON disahkan (${dataset.school.schoolCode} — ${dataset.school.schoolName}): ${dataset.rawTeachers.length} Guru, ${dataset.rawClasses.length} Kelas, ${dataset.rawSubjects.length} Subjek, ${dataset.rawAssignments.length} Pemetaan${
        dataset.assignmentSourceLabel
          ? ` [${dataset.assignmentSourceLabel}]`
          : dataset.detectedKeysSummary
          ? ` [Kunci: ${dataset.detectedKeysSummary}]`
          : ''
      }.`
    );

    return await executeDeleteAndMigratePipeline(dataset, {
      mode: 'json',
      previousCounts,
      onDeleteAllPreviousData,
      onCommitMigratedData,
      emit,
      counts,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Gagal membaca atau memigrasi fail JSON Pemetaan.';
    emit(
      'error',
      0,
      'Proses import fail dihentikan.',
      `RALAT: ${message}`,
      message
    );
    throw err;
  }
}
