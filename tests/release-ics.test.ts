import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReleaseIcs } from '../src/core/release-ics';

const ics = (body: string, header = 'X-WR-TIMEZONE:Asia/Tokyo') => `﻿BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${header}\r\n${body}END:VCALENDAR\r\n`;
const event = (lines: string[]) => `BEGIN:VEVENT\r\n${lines.join('\r\n')}\r\nEND:VEVENT\r\n`;

test('folded and escaped text, all-day dates and event status are read as written', () => {
  const parsed = parseReleaseIcs(ics(event([
    'UID:a@bell', 'DTSTART;VALUE=DATE:20261106', 'SUMMARY:某作品 14\\, 特装版',
    'DESCRIPTION:作者: 某人\\n出版社: 某社\\n https://www.amazon.co.jp/dp/B0ABCDEFGH', ' 续行', 'STATUS:CANCELLED',
    'BEGIN:VALARM', 'DESCRIPTION:alarm text must not win', 'END:VALARM',
  ])));
  assert.deepEqual(parsed.events, [{ uid: 'a@bell', date: '2026-11-06', summary: '某作品 14, 特装版',
    description: '作者: 某人\n出版社: 某社\n https://www.amazon.co.jp/dp/B0ABCDEFGH续行', url: null, cancelled: true }]);
});

test('timed starts resolve to the Japan date regardless of how they are written (RSS-R25)', () => {
  const parsed = parseReleaseIcs(ics([
    event(['UID:utc', 'DTSTART:20261105T150000Z', 'SUMMARY:UTC']),
    event(['UID:taipei', 'DTSTART;TZID=Asia/Taipei:20261105T230000', 'SUMMARY:Taipei']),
    event(['UID:floating', 'DTSTART:20261106T000000', 'SUMMARY:Floating']),
  ].join('')));
  assert.deepEqual(parsed.events.map(item => [item.uid, item.date]), [['utc', '2026-11-06'], ['taipei', '2026-11-06'], ['floating', '2026-11-06']]);
  // Without a calendar zone, floating times are taken as Japan time; a zone header changes that.
  const shifted = parseReleaseIcs(ics(event(['UID:f', 'DTSTART:20261106T000000']), 'X-WR-TIMEZONE:America/Los_Angeles'));
  assert.equal(shifted.events[0]?.date, '2026-11-06');
  const late = parseReleaseIcs(ics(event(['UID:f', 'DTSTART:20261106T090000']), 'X-WR-TIMEZONE:America/Los_Angeles'));
  assert.equal(late.events[0]?.date, '2026-11-07');
});

test('events without identity, date or with recurrence are counted and skipped, never guessed', () => {
  const parsed = parseReleaseIcs(ics([
    event(['DTSTART;VALUE=DATE:20261106', 'SUMMARY:no uid']),
    event(['UID:nodate', 'SUMMARY:no date']),
    event(['UID:bad', 'DTSTART;VALUE=DATE:20261340']),
    event(['UID:weekly', 'DTSTART;VALUE=DATE:20261106', 'RRULE:FREQ=WEEKLY']),
    event(['UID:ok', 'DTSTART;VALUE=DATE:20261107', 'URL:https://alert.shop-bell.com/comic/1/']),
  ].join('')));
  assert.deepEqual(parsed.skipped, { missingUid: 1, missingDate: 1, recurring: 1, invalidDate: 1 });
  assert.deepEqual(parsed.events.map(item => [item.uid, item.url]), [['ok', 'https://alert.shop-bell.com/comic/1/']]);
  assert.deepEqual(parseReleaseIcs('not a calendar').events, []);
});
