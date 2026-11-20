import type { NormalizedCard, NormalizedTimetable } from './types.ts';

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Exports a normalized timetable into flat RFC 4180 CSV rows (one row per placed card occurrence per day).
 */
export function exportToCsv(timetable: NormalizedTimetable): string {
  const header = [
    'card_id',
    'lesson_id',
    'day',
    'period',
    'start_time',
    'end_time',
    'duration_periods',
    'subject',
    'classes',
    'groups',
    'teachers',
    'classrooms',
    'weeks',
    'days_mask',
    'weeks_mask',
    'locked',
  ];

  const rows: string[] = [header.join(',')];

  for (const card of timetable.cards) {
    const dayLabels = card.dayNames.length > 0 ? card.dayNames : ['Unassigned'];
    for (const dayName of dayLabels) {
      const cells = [
        card.id,
        card.lessonId,
        dayName,
        card.periodName,
        card.startTime,
        card.endTime,
        String(card.durationPeriods),
        card.subjectName,
        card.classNames.join(' / '),
        card.groupNames.join(' / '),
        card.teacherNames.join(' / '),
        card.classroomNames.join(' / '),
        card.weekNames.join(' / '),
        card.daysMask,
        card.weeksMask,
        card.locked ? 'true' : 'false',
      ].map(escapeCsvCell);
      rows.push(cells.join(','));
    }
  }

  return rows.join('\n');
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function formatIcsTime(hhmm: string): string {
  const cleaned = hhmm.replace(/[^0-9]/g, '').padEnd(4, '0').slice(0, 4);
  return `${cleaned}00`;
}

/**
 * Generates an RFC 5545 `.ics` calendar feed anchored to a reference Monday date (YYYY-MM-DD).
 */
export function exportToIcs(
  timetable: NormalizedTimetable,
  options: {
    mondayDate?: string;
    calendarName?: string;
    filterCards?: (card: NormalizedCard) => boolean;
  } = {}
): string {
  const baseMondayStr = options.mondayDate ?? '2026-11-23';
  const [y, m, d] = baseMondayStr.split('-').map(Number);
  const baseDate = new Date(Date.UTC(y || 2026, (m || 11) - 1, d || 23));
  const calName = options.calendarName ?? timetable.metadata.schoolName ?? 'aSc Timetable';

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ascgeneration//Timetable Exporter//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
  ];

  const cards = options.filterCards
    ? timetable.cards.filter(options.filterCards)
    : timetable.cards;

  for (const card of cards) {
    const endPeriod =
      timetable.periods.find((p) => p.index === card.periodIndex + card.durationPeriods - 1) ??
      timetable.periods.find((p) => p.id === card.periodId);

    const startTimeStr = formatIcsTime(card.startTime || '08:00');
    const endTimeStr = formatIcsTime(endPeriod?.endTime || card.endTime || '08:45');

    for (const dayIdx of card.dayIndices) {
      const eventDate = new Date(baseDate.getTime() + dayIdx * 86400_000);
      const yyyy = eventDate.getUTCFullYear();
      const mm = String(eventDate.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(eventDate.getUTCDate()).padStart(2, '0');
      const dateStamp = `${yyyy}${mm}${dd}`;

      const summary = `${card.subjectShort} — ${card.classNames.join(', ')}`.trim();
      const location = card.classroomNames.join(', ');
      const description = [
        `Subject: ${card.subjectName}`,
        card.teacherNames.length ? `Teacher: ${card.teacherNames.join(', ')}` : '',
        card.groupNames.length ? `Group: ${card.groupNames.join(', ')}` : '',
        card.weekNames.length ? `Weeks: ${card.weekNames.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\\n');

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:asc-${card.id}-d${dayIdx}@ascgeneration.local`);
      lines.push(`DTSTART:${dateStamp}T${startTimeStr}`);
      lines.push(`DTEND:${dateStamp}T${endTimeStr}`);
      lines.push('RRULE:FREQ=WEEKLY');
      lines.push(`SUMMARY:${escapeIcsText(summary)}`);
      if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
      if (description) lines.push(`DESCRIPTION:${description}`);
      lines.push('END:VEVENT');
    }
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

/**
 * Exports clean JSON summary of the normalized timetable (excluding raw redundant rows).
 */
export function exportToNormalizedJson(timetable: NormalizedTimetable): string {
  const { rawTables: _rawTables, ...rest } = timetable;
  return JSON.stringify(rest, null, 2);
}
