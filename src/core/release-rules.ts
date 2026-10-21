import type { ReleaseVolume } from '../contracts/releases';
import type { IcsEvent } from './release-ics';

// Pure release rules (KTD4): classification, volume identity, snapshot reconciliation and task decisions.
// Everything here is deterministic given its inputs so Mock, store and tests share one implementation.

export type Edition = 'digital' | 'print' | 'unknown';
export interface Classification { included: boolean; chapter: boolean; edition: Edition; cancelled: boolean }

const CHAPTER = /話売り|単話|分冊版|連載版|#\s*\d+/;
const DIGITAL = /kindle版|電子版|デジタル版|電子書籍/i;
const CANCELLED = /発売中止|販売中止/;
const ASIN = /amazon\.[a-z.]+\/(?:[^\s"<>]*\/)?(?:dp|gp\/product)\/([0-9A-Z]{10})/gi;

/** RSS-R22, R23 / A3. Chapter releases and recognizably printed books are excluded; unknown editions stay in. */
export function classifyRelease(event: Pick<IcsEvent, 'summary' | 'description' | 'url' | 'cancelled'>): Classification {
  const title = event.summary.normalize('NFKC');
  const chapter = CHAPTER.test(title);
  const links = `${event.description}\n${event.url ?? ''}`;
  const asins = [...links.matchAll(ASIN)].map(match => match[1]!.toUpperCase());
  const digital = DIGITAL.test(title) || asins.some(asin => asin.startsWith('B0'));
  const print = !digital && asins.some(asin => /^\d{9}[\dX]$/.test(asin));
  const edition: Edition = digital ? 'digital' : print ? 'print' : 'unknown';
  return { chapter, edition, included: !chapter && edition !== 'print', cancelled: event.cancelled || CANCELLED.test(title) };
}

// Bracketed or bare edition and status words removed before reading the title and volume (RSS-R24).
const MARKERS = '(?:kindle版|電子版|デジタル版|電子書籍版?|特装版|特別版|限定版|通常版|初回限定版|発売中止|販売中止)';
const BRACKETED_MARKER = new RegExp(`[(（【\\[［〔][^)）】\\]］〕]*${MARKERS}[^)）】\\]］〕]*[)）】\\]］〕]`, 'gi');
const BARE_MARKER = new RegExp(MARKERS, 'gi');
const VOLUME = /^(.*?)(?:\s*第\s*(\d+)\s*巻|\s*(\d+)\s*巻|\s*[(（]\s*(\d+)\s*[)）]|\s+(\d+)|(?<=[^\d\s])(\d+))$/;

export interface VolumeIdentity { key: string; title: string; volume: string | null }

/** Same work + same volume number share a key; without a volume number the event stands alone. */
export function volumeIdentity(summary: string, uid: string): VolumeIdentity {
  const cleaned = summary.normalize('NFKC').replace(BRACKETED_MARKER, ' ').replace(BARE_MARKER, ' ').replace(/\s+/g, ' ').trim();
  const match = VOLUME.exec(cleaned);
  const digits = match?.slice(2).find(group => group !== undefined);
  const title = (match && digits ? match[1]! : cleaned).trim() || cleaned || summary.trim();
  if (!digits) return { key: `uid:${uid}`, title, volume: null };
  const volume = String(Number(digits));
  return { key: `${title.replace(/\s+/g, '').toLowerCase()}#${volume}`, title, volume };
}

// RSS-R26: absent from 3 consecutive successful refreshes and unseen for more than 48 hours.
export const REMOVAL_MISSES = 3;
export const REMOVAL_AGE_MS = 48 * 60 * 60 * 1000;

export interface ReleaseEventRecord {
  uid: string; key: string; title: string; volume: string | null; date: string;
  included: boolean; digital: boolean; cancelled: boolean;
  lastSeenAt: string; missingCount: number; removed: boolean;
}

/** Applies one successful snapshot to the stored events. Events are never deleted; absence only counts misses. */
export function reconcileEvents(previous: readonly ReleaseEventRecord[], snapshot: readonly IcsEvent[], now: string): ReleaseEventRecord[] {
  const seen = new Map(snapshot.map(event => [event.uid, event]));
  const next: ReleaseEventRecord[] = [];
  for (const record of previous) {
    if (seen.has(record.uid)) continue;
    const missingCount = record.missingCount + 1;
    next.push({ ...record, missingCount,
      removed: record.removed || (missingCount >= REMOVAL_MISSES && Date.parse(now) - Date.parse(record.lastSeenAt) > REMOVAL_AGE_MS) });
  }
  for (const event of seen.values()) {
    const classification = classifyRelease(event), identity = volumeIdentity(event.summary, event.uid);
    next.push({ uid: event.uid, ...identity, date: event.date, included: classification.included,
      digital: classification.edition === 'digital', cancelled: classification.cancelled,
      lastSeenAt: now, missingCount: 0, removed: false });
  }
  return next.sort((a, b) => a.uid.localeCompare(b.uid));
}

export interface ReleaseVolumeRecord {
  id: string; key: string; title: string; volume: string | null; releaseDate: string;
  state: ReleaseVolume['state']; editionConfirmed: boolean; excluded: boolean;
  taskId: string | null; taskGenerated: boolean; revision: number;
}

/**
 * RSS-R11, R15, R16, R26: one volume per key over included events. The earliest date among live, uncancelled
 * events wins; with none left the volume is canceled if a live event says so, otherwise removed. Volumes are
 * kept once created so their task link and exclusion survive the feed forgetting them.
 */
export function deriveVolumes(events: readonly ReleaseEventRecord[], previous: readonly ReleaseVolumeRecord[], newId: () => string): ReleaseVolumeRecord[] {
  const groups = new Map<string, ReleaseEventRecord[]>();
  for (const event of events) if (event.included) groups.set(event.key, [...groups.get(event.key) ?? [], event]);
  const byKey = new Map(previous.map(volume => [volume.key, volume]));
  const result: ReleaseVolumeRecord[] = [];
  for (const key of new Set([...byKey.keys(), ...groups.keys()])) {
    const members = groups.get(key) ?? [], before = byKey.get(key);
    const live = members.filter(event => !event.removed), active = live.filter(event => !event.cancelled);
    const earliest = (list: ReleaseEventRecord[]) => [...list].sort((a, b) => a.date.localeCompare(b.date) || a.uid.localeCompare(b.uid))[0];
    const lead = earliest(active) ?? earliest(live) ?? earliest(members);
    if (!lead && !before) continue;
    const state: ReleaseVolume['state'] = active.length ? 'scheduled' : live.length ? 'canceled' : 'removed';
    const fields = lead
      ? { title: lead.title, volume: lead.volume, releaseDate: lead.date, state, editionConfirmed: members.some(event => event.digital) }
      : { title: before!.title, volume: before!.volume, releaseDate: before!.releaseDate, state: 'removed' as const, editionConfirmed: before!.editionConfirmed };
    const base = before ?? { id: newId(), key, excluded: false, taskId: null, taskGenerated: false, revision: 0 };
    const changed = !before || before.title !== fields.title || before.volume !== fields.volume || before.releaseDate !== fields.releaseDate
      || before.state !== fields.state || before.editionConfirmed !== fields.editionConfirmed;
    result.push({ ...base, ...fields, revision: changed ? base.revision + 1 : base.revision });
  }
  return result.sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) || a.key.localeCompare(b.key));
}

export interface ReleaseTaskView { status: 'open' | 'completed'; plannedDate: string | null; canceled: boolean }
export type ReleaseTaskAction =
  | { type: 'create'; volumeId: string; title: string; date: string }
  | { type: 'reschedule'; volumeId: string; taskId: string; date: string }
  | { type: 'setCanceled'; volumeId: string; taskId: string; canceled: boolean };

export const releaseTaskTitle = (volume: Pick<ReleaseVolumeRecord, 'title' | 'volume'>): string =>
  volume.volume === null ? volume.title : `${volume.title} ${volume.volume}`;

/**
 * RSS-R7, R13, R14, R16, R27—R29, R31, R32 / A4, A8. `tasks` holds the current state of generated tasks;
 * a generated volume whose task is missing was deleted by the user and is never regenerated.
 */
export function decideTasks(volumes: readonly ReleaseVolumeRecord[], tasks: ReadonlyMap<string, ReleaseTaskView>,
  today: string, firstAccessDate: string | null): ReleaseTaskAction[] {
  const actions: ReleaseTaskAction[] = [];
  for (const volume of volumes) {
    if (volume.excluded) continue;
    if (!volume.taskGenerated) {
      if (firstAccessDate !== null && volume.state === 'scheduled' && volume.releaseDate <= today && volume.releaseDate >= firstAccessDate)
        actions.push({ type: 'create', volumeId: volume.id, title: releaseTaskTitle(volume), date: volume.releaseDate });
      continue;
    }
    const task = volume.taskId === null ? undefined : tasks.get(volume.taskId);
    if (!task || volume.taskId === null) continue;
    const canceled = volume.state === 'canceled';
    if (task.canceled !== canceled) actions.push({ type: 'setCanceled', volumeId: volume.id, taskId: volume.taskId, canceled });
    if (task.status === 'open' && volume.state === 'scheduled' && task.plannedDate !== volume.releaseDate)
      actions.push({ type: 'reschedule', volumeId: volume.id, taskId: volume.taskId, date: volume.releaseDate });
  }
  return actions;
}
