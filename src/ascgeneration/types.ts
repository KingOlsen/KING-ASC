export type AscEntityKind = 'class' | 'teacher' | 'classroom';

export type AscInputFormat =
  | 'dbi-json'
  | 'rpc-envelope'
  | 'har-capture'
  | 'online-html'
  | 'asc-xml'
  | 'unknown';

export interface AscTableColumn {
  id: string;
  name?: string;
  type?: string;
}

export interface AscRawTable<TRow = Record<string, unknown>> {
  id: string;
  def?: {
    id?: string;
    name?: string;
    columns?: AscTableColumn[];
  };
  data_rows?: TRow[];
  rows?: TRow[];
}

export interface AscDbiAccessorRes {
  tables: AscRawTable[];
  dbi_timestamp?: string;
  [key: string]: unknown;
}

export interface AscPeriodRow {
  id: string;
  period?: string | number;
  name?: string;
  short?: string;
  starttime?: string;
  endtime?: string;
  bell?: string;
}

export interface AscDaysDefRow {
  id: string;
  name?: string;
  short?: string;
  vals?: string[];
  val?: string;
}

export interface AscWeeksDefRow {
  id: string;
  name?: string;
  short?: string;
  vals?: string[];
  val?: string;
}

export interface AscTermsDefRow {
  id: string;
  name?: string;
  short?: string;
  vals?: string[];
  val?: string;
}

export interface AscSubjectRow {
  id: string;
  name?: string;
  short?: string;
  color?: string;
}

export interface AscTeacherRow {
  id: string;
  name?: string;
  short?: string;
  firstname?: string;
  lastname?: string;
  color?: string;
  gender?: string;
}

export interface AscClassRow {
  id: string;
  name?: string;
  short?: string;
  teacherid?: string;
  classroomids?: string[];
  grade?: string;
}

export interface AscClassroomRow {
  id: string;
  name?: string;
  short?: string;
  capacity?: number | string;
  buildingid?: string;
}

export interface AscGroupRow {
  id: string;
  name?: string;
  classid?: string;
  studentids?: string[];
  entireclass?: boolean | string;
  divisiontag?: string;
}

export interface AscStudentRow {
  id: string;
  name?: string;
  classid?: string;
  number?: string;
}

export interface AscLessonRow {
  id: string;
  subjectid?: string;
  teacherids?: string[];
  classids?: string[];
  groupids?: string[];
  classroomids?: string[];
  studentids?: string[];
  count?: number;
  periodsperweek?: number | string;
  periodspercard?: number | string;
  durationperiods?: number | string;
  daysdefid?: string;
  weeksdefid?: string;
  termsdefid?: string;
  seminargroup?: string;
}

export interface AscCardRow {
  id: string;
  lessonid: string;
  period: string | number;
  days?: string | number[];
  weeks?: string | number[];
  terms?: string | number[];
  classroomids?: string[];
  locked?: boolean | string;
}

export interface NormalizedPeriod {
  id: string;
  index: number;
  name: string;
  short: string;
  startTime: string;
  endTime: string;
}

export interface NormalizedDay {
  index: number;
  name: string;
  short: string;
  mask: string;
}

export interface NormalizedWeek {
  id: string;
  index: number;
  name: string;
  short: string;
  mask: string;
}

export interface NormalizedEntity {
  id: string;
  name: string;
  short: string;
  color?: string;
  meta?: Record<string, string | number | boolean | undefined>;
}

export interface NormalizedGroup {
  id: string;
  name: string;
  classId: string;
  entireClass: boolean;
}

export interface NormalizedLesson {
  id: string;
  subjectId: string;
  subjectName: string;
  subjectShort: string;
  subjectColor?: string;
  teacherIds: string[];
  teacherNames: string[];
  teacherShorts: string[];
  classIds: string[];
  classNames: string[];
  groupIds: string[];
  groupNames: string[];
  classroomIds: string[];
  classroomNames: string[];
  targetWeeklyCount: number;
  placedCardCount: number;
  durationPeriods: number;
  raw: AscLessonRow;
}

export interface NormalizedCard {
  id: string;
  lessonId: string;
  subjectId: string;
  subjectName: string;
  subjectShort: string;
  subjectColor?: string;
  teacherIds: string[];
  teacherNames: string[];
  teacherShorts: string[];
  classIds: string[];
  classNames: string[];
  groupIds: string[];
  groupNames: string[];
  classroomIds: string[];
  classroomNames: string[];
  periodId: string;
  periodIndex: number;
  periodName: string;
  startTime: string;
  endTime: string;
  durationPeriods: number;
  daysMask: string;
  dayIndices: number[];
  dayNames: string[];
  weeksMask: string;
  weekIndices: number[];
  weekNames: string[];
  termsMask: string;
  locked: boolean;
  raw: AscCardRow;
}

export interface UnplacedLessonDiagnostic {
  lessonId: string;
  subjectName: string;
  classNames: string[];
  teacherNames: string[];
  targetCount: number;
  placedCount: number;
  missingCount: number;
}

export interface ResourceConflict {
  id: string;
  resourceType: 'teacher' | 'classroom' | 'class';
  resourceId: string;
  resourceName: string;
  dayIndex: number;
  dayName: string;
  periodId: string;
  periodName: string;
  weekOverlap: string;
  cardIds: string[];
  summary: string;
}

export interface HarDiscoveredEndpoint {
  method: string;
  url: string;
  status: number;
  mimeType: string;
  funcName?: string;
  ttgpid?: string;
  gsh?: string;
  hasTimetableData: boolean;
  tableCount: number;
}

export interface BootstrapMetadata {
  sourceFormat: AscInputFormat;
  sourceLabel: string;
  ttgpid?: string;
  ttNum?: string;
  gsh?: string;
  dbiTimestamp?: string;
  schoolName?: string;
  discoveredEndpoints: HarDiscoveredEndpoint[];
  tableCounts: Record<string, number>;
}

export interface NormalizedTimetable {
  metadata: BootstrapMetadata;
  periods: NormalizedPeriod[];
  days: NormalizedDay[];
  weeks: NormalizedWeek[];
  subjects: NormalizedEntity[];
  teachers: NormalizedEntity[];
  classes: NormalizedEntity[];
  classrooms: NormalizedEntity[];
  groups: NormalizedGroup[];
  lessons: NormalizedLesson[];
  cards: NormalizedCard[];
  unplacedLessons: UnplacedLessonDiagnostic[];
  conflicts: ResourceConflict[];
  rawTables: Record<string, Record<string, unknown>[]>;
}

export interface AscClientConfig {
  baseUrl: string;
  ttgpid?: string;
  ttNum?: string;
  cookie?: string;
  gsh?: string;
  userAgent?: string;
}

export interface AscFetchResult {
  ok: boolean;
  status: number;
  stage: 'bootstrap' | 'rpc-regulartt' | 'rpc-maindbi';
  endpoint: string;
  gsh?: string;
  ttNum?: string;
  ttgpid?: string;
  rawHtmlSnippet?: string;
  rawPayload?: unknown;
  timetable?: NormalizedTimetable;
  error?: string;
}
