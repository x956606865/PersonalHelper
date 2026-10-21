import assert from 'node:assert/strict';
import test from 'node:test';
import { maskReleaseSourceUrl, releaseSourceUrlSchema, releaseVolumeSchema } from '../src/contracts/releases';
import { interruptedReleases, parseReleasesReply, validateReleasesInput } from '../src/contracts/releases-wire';
import { taskErrorSchema } from '../src/contracts/result';

// Synthetic address shaped like Google's; not a real calendar.
const url = 'https://calendar.google.com/calendar/ical/abc123%40group.calendar.google.com/private-0123456789abcdef0123456789abcdef/basic.ics';
const id = (n: number) => `5e900000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('only Google secret iCal addresses are accepted and the token never survives masking (A1, RSS-R19)', () => {
  assert.equal(releaseSourceUrlSchema.safeParse(url).success, true);
  for (const bad of [url.replace('https', 'http'), url.replace('/private-0123456789abcdef0123456789abcdef', '/public'),
    'https://example.com/calendar.ics', `${url}?x=1`, url.replace('calendar.google.com', 'calendar.google.com.evil.test')])
    assert.equal(releaseSourceUrlSchema.safeParse(bad).success, false, bad);
  const masked = maskReleaseSourceUrl(url);
  assert.equal(masked, 'https://calendar.google.com/calendar/ical/…/private-••••/basic.ics');
  assert.ok(!masked.includes('0123456789abcdef') && !masked.includes('abc123'));
});

test('replies are tied to their request; a reply that echoes the full address is rejected', () => {
  const source = { configured: true, maskedUrl: maskReleaseSourceUrl(url), firstAccessDate: null, lastRefresh: null, revision: 2 };
  assert.ok(parseReleasesReply('releases.setSource', { ok: true, value: source }, { url, expectedRevision: 1 }));
  assert.equal(parseReleasesReply('releases.setSource', { ok: true, value: { ...source, maskedUrl: url } }, { url, expectedRevision: 1 }), undefined);
  const volume = { id: id(1), title: '某作品', volume: '14', releaseDate: '2026-11-06', state: 'scheduled', editionConfirmed: false,
    excluded: true, taskId: null, taskGenerated: false, revision: 2 };
  assert.equal(releaseVolumeSchema.safeParse({ ...volume, taskId: id(2) }).success, false, 'a task id requires taskGenerated');
  assert.ok(parseReleasesReply('releases.setExcluded', { ok: true, value: volume }, { volumeId: id(1), excluded: true, expectedRevision: 1 }));
  assert.equal(parseReleasesReply('releases.setExcluded', { ok: true, value: volume }, { volumeId: id(1), excluded: false, expectedRevision: 1 }), undefined);
  assert.equal(parseReleasesReply('releases.listVolumes', { ok: true, value: [volume] }, { startDate: '2026-12-01', endDate: '2026-12-31' }), undefined);
  assert.equal(validateReleasesInput('releases.listVolumes', { startDate: '2026-01-01', endDate: '2027-12-31' }).ok, false);
  const conflict = { code: 'RELEASE_VOLUME_CONFLICT', writeOutcome: 'not_committed', message: 'x', volumeId: id(1), expectedRevision: 1, currentRevision: 3 };
  assert.equal(taskErrorSchema.safeParse(conflict).success, true);
  assert.equal(parseReleasesReply('releases.setExcluded', { ok: false, error: { ...conflict, volumeId: id(9) } }, { volumeId: id(1), excluded: true, expectedRevision: 1 }), undefined);
  const lost = interruptedReleases('releases.refresh');
  assert.ok(!lost.ok && lost.error.code === 'OUTCOME_UNKNOWN');
});
