import { Temporal } from '@js-temporal/polyfill';

// KTD3: the subset of RFC 5545 a Google Calendar export needs. No dependency, no network, no Node APIs.
export const RELEASE_TIME_ZONE = 'Asia/Tokyo';

export interface IcsEvent {
  uid: string;
  summary: string;
  description: string;
  url: string | null;
  /** STATUS:CANCELLED on the event itself. */
  cancelled: boolean;
  /** Civil date in Japan time (RSS-R25), whatever form DTSTART used. */
  date: string;
}
export interface IcsParseResult {
  events: IcsEvent[];
  skipped: { missingUid: number; missingDate: number; recurring: number; invalidDate: number };
}

interface Property { name: string; params: Record<string, string>; value: string }

/** Joins folded lines (a leading space or tab continues the previous line). */
function unfold(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && lines.length) lines[lines.length - 1] += raw.slice(1);
    else if (raw !== '') lines.push(raw);
  }
  return lines;
}

/** Splits `NAME;PARAM=a;PARAM="b:c":value`; colons inside quoted parameter values do not end the name part. */
function parseLine(line: string): Property | null {
  let quoted = false, split = -1;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') quoted = !quoted;
    else if (char === ':' && !quoted) { split = i; break; }
  }
  if (split <= 0) return null;
  const [name = '', ...rawParams] = line.slice(0, split).split(';');
  const params: Record<string, string> = {};
  for (const param of rawParams) {
    const eq = param.indexOf('=');
    if (eq > 0) params[param.slice(0, eq).toUpperCase()] = param.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(split + 1) };
}

const unescapeText = (value: string): string =>
  value.replace(/\\([\\;,nN])/g, (_, char: string) => (char === 'n' || char === 'N' ? '\n' : char));

/** All DTSTART forms resolve to the Japan-time civil date; floating times use the calendar's own zone. */
function japanDate(property: Property, calendarZone: string): string | null {
  const value = property.value.trim();
  try {
    if (property.params.VALUE === 'DATE' || /^\d{8}$/.test(value)) {
      const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
      return match ? Temporal.PlainDate.from(`${match[1]}-${match[2]}-${match[3]}`, { overflow: 'reject' }).toString() : null;
    }
    const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
    if (!match) return null;
    const local = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
    const zoned = match[7] === 'Z'
      ? Temporal.Instant.from(`${local}Z`).toZonedDateTimeISO(RELEASE_TIME_ZONE)
      : Temporal.PlainDateTime.from(local, { overflow: 'reject' }).toZonedDateTime(property.params.TZID ?? calendarZone)
        .withTimeZone(RELEASE_TIME_ZONE);
    return zoned.toPlainDate().toString();
  } catch { return null; }
}

export function parseReleaseIcs(text: string): IcsParseResult {
  const result: IcsParseResult = { events: [], skipped: { missingUid: 0, missingDate: 0, recurring: 0, invalidDate: 0 } };
  let calendarZone = RELEASE_TIME_ZONE;
  let current: Property[] | null = null, nested = 0;
  for (const line of unfold(text)) {
    const property = parseLine(line);
    if (!property) continue;
    if (property.name === 'BEGIN') {
      if (current) nested++;
      else if (property.value.toUpperCase() === 'VEVENT') current = [];
      continue;
    }
    if (property.name === 'END') {
      if (current && nested) { nested--; continue; }
      if (current && property.value.toUpperCase() === 'VEVENT') { collect(current); current = null; }
      continue;
    }
    if (current) { if (!nested) current.push(property); }
    else if (property.name === 'X-WR-TIMEZONE' && isZone(property.value.trim())) calendarZone = property.value.trim();
  }
  return result;

  function collect(properties: Property[]): void {
    const find = (name: string) => properties.find(item => item.name === name);
    const uid = find('UID')?.value.trim();
    if (!uid) { result.skipped.missingUid++; return; }
    // Release feeds hold single dates; a recurring rule has no meaning for a volume.
    if (find('RRULE') || find('RDATE')) { result.skipped.recurring++; return; }
    const start = find('DTSTART');
    if (!start) { result.skipped.missingDate++; return; }
    const date = japanDate(start, calendarZone);
    if (!date) { result.skipped.invalidDate++; return; }
    result.events.push({ uid, date,
      summary: unescapeText(find('SUMMARY')?.value ?? '').trim(),
      description: unescapeText(find('DESCRIPTION')?.value ?? ''),
      url: find('URL')?.value.trim() || null,
      cancelled: find('STATUS')?.value.trim().toUpperCase() === 'CANCELLED' });
  }
}

function isZone(zone: string): boolean {
  try { Temporal.Now.instant().toZonedDateTimeISO(zone); return true; } catch { return false; }
}
