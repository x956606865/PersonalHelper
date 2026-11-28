import type { GitConflictCode } from '../contracts/git';

export type ConflictChoice =
  | 'unresolved'
  | 'current'
  | 'incoming'
  | 'both-current-first'
  | 'both-incoming-first'
  | 'manual';

export interface ConflictBlockDecision {
  choice: ConflictChoice;
  manualLines?: string[];
}

export interface ConflictCleanSegment {
  kind: 'clean';
  id: string;
  lines: string[];
}

export interface ConflictBlockSegment {
  kind: 'conflict';
  id: string;
  index: number;
  oursLabel: string;
  theirsLabel: string;
  baseLines: string[];
  oursLines: string[];
  theirsLines: string[];
  hasDiff3Base: boolean;
  markerSize?: number;
}

export type ConflictSegment = ConflictCleanSegment | ConflictBlockSegment;

export interface GitConflictDocument {
  code: GitConflictCode;
  isModifyDelete: boolean;
  unparsedConflict: boolean;
  eol: '\r\n' | '\n';
  trailingNewline: boolean;
  segments: ConflictSegment[];
  conflicts: ConflictBlockSegment[];
}

function detectConflictEol(texts: readonly (string | null | undefined)[]): '\r\n' | '\n' {
  for (const t of texts) {
    if (!t) continue;
    const crlfCount = t.match(/\r\n/g)?.length ?? 0;
    const lfCount = t.replace(/\r\n/g, '').match(/\n/g)?.length ?? 0;
    if (crlfCount > 0 && crlfCount >= lfCount) return '\r\n';
    if (lfCount > 0) return '\n';
  }
  return '\n';
}

function splitConflictLines(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text.length === 0) return { lines: [], trailingNewline: false };
  const normalized = text.replace(/\r\n/g, '\n');
  const trailingNewline = normalized.endsWith('\n');
  const parts = normalized.split('\n');
  if (trailingNewline) parts.pop();
  return { lines: parts, trailingNewline };
}

function findSubsequence(haystack: readonly string[], needle: readonly string[], fromIndex: number): number {
  if (needle.length === 0) return fromIndex;
  const maxStart = haystack.length - needle.length;
  for (let i = fromIndex; i <= maxStart; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

/** GIT-R26, R27: parses worktree conflict markers (2-way and diff3) and aligns `:1:` base slices. */
export function parseConflictDocument(input: {
  code: GitConflictCode;
  baseText: string | null;
  oursText: string | null;
  theirsText: string | null;
  worktreeText: string | null;
}): GitConflictDocument {
  const eol = detectConflictEol([input.worktreeText, input.oursText, input.theirsText, input.baseText]);
  const isModifyDelete =
    input.code === 'UD' ||
    input.code === 'DU' ||
    input.code === 'DD' ||
    (input.worktreeText !== null && !hasConflictMarkers(input.worktreeText) && (input.oursText === null || input.theirsText === null));

  if (isModifyDelete) {
    const baseSplit = splitConflictLines(input.baseText ?? '');
    const oursSplit = splitConflictLines(input.oursText ?? '');
    const theirsSplit = splitConflictLines(input.theirsText ?? '');
    const block: ConflictBlockSegment = {
      kind: 'conflict',
      id: 'conflict-0',
      index: 0,
      oursLabel: '当前更改 (Current)',
      theirsLabel: '传入更改 (Incoming)',
      baseLines: baseSplit.lines,
      oursLines: oursSplit.lines,
      theirsLines: theirsSplit.lines,
      hasDiff3Base: false,
      markerSize: 7,
    };
    return {
      code: input.code,
      isModifyDelete: true,
      unparsedConflict: false,
      eol,
      trailingNewline: oursSplit.trailingNewline || theirsSplit.trailingNewline || true,
      segments: [block],
      conflicts: [block],
    };
  }

  const wt = input.worktreeText ?? '';
  const { lines, trailingNewline } = splitConflictLines(wt);
  const segments: ConflictSegment[] = [];
  const conflicts: ConflictBlockSegment[] = [];

  let cleanBuf: string[] = [];
  let cleanSeq = 0;
  const flushClean = () => {
    if (cleanBuf.length > 0) {
      segments.push({ kind: 'clean', id: `clean-${cleanSeq++}`, lines: cleanBuf });
      cleanBuf = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const openMatch = /^(<{4,})(?:[ \t]+(.*))?$/.exec(line);
    if (openMatch) {
      const markerLen = openMatch[1]!.length;
      const oursLabel = (openMatch[2] ?? '').trim() || 'HEAD';
      const baseMarker = '|'.repeat(markerLen);
      const sepMarker = '='.repeat(markerLen);
      const closeMarker = '>'.repeat(markerLen);
      const oursLines: string[] = [];
      const diff3BaseLines: string[] = [];
      const theirsLines: string[] = [];
      let hasDiff3Base = false;
      let phase: 'ours' | 'base' | 'theirs' = 'ours';
      let closed = false;
      let theirsLabel = 'incoming';

      let j = i + 1;
      while (j < lines.length) {
        const cur = lines[j]!;
        if (phase === 'ours' && (cur === baseMarker || cur.startsWith(baseMarker + ' ') || cur.startsWith(baseMarker + '\t'))) {
          hasDiff3Base = true;
          phase = 'base';
        } else if ((phase === 'ours' || phase === 'base') && cur.trimEnd() === sepMarker) {
          phase = 'theirs';
        } else if (phase === 'theirs' && (cur === closeMarker || cur.startsWith(closeMarker + ' ') || cur.startsWith(closeMarker + '\t'))) {
          theirsLabel = cur.slice(markerLen).trim() || 'incoming';
          closed = true;
          j++;
          break;
        } else {
          if (phase === 'ours') oursLines.push(cur);
          else if (phase === 'base') diff3BaseLines.push(cur);
          else theirsLines.push(cur);
        }
        j++;
      }

      if (closed) {
        flushClean();
        const index = conflicts.length;
        const block: ConflictBlockSegment = {
          kind: 'conflict',
          id: `conflict-${index}`,
          index,
          oursLabel,
          theirsLabel,
          baseLines: hasDiff3Base ? diff3BaseLines : [],
          oursLines,
          theirsLines,
          hasDiff3Base,
          markerSize: markerLen,
        };
        segments.push(block);
        conflicts.push(block);
        i = j;
        continue;
      }
    }
    cleanBuf.push(line);
    i++;
  }
  flushClean();

  // Align non-diff3 conflict blocks against `:1:` baseText using surrounding clean segments as anchors
  if (input.baseText !== null && input.baseText.length > 0 && conflicts.some((c) => !c.hasDiff3Base)) {
    const baseLines = splitConflictLines(input.baseText).lines;
    const cleanBounds = new Map<string, { start: number; end: number }>();
    let cursor = 0;
    for (const seg of segments) {
      if (seg.kind === 'clean') {
        const found = findSubsequence(baseLines, seg.lines, cursor);
        if (found >= 0) {
          cleanBounds.set(seg.id, { start: found, end: found + seg.lines.length });
          cursor = found + seg.lines.length;
        }
      }
    }

    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s]!;
      if (seg.kind !== 'conflict' || seg.hasDiff3Base) continue;
      let baseStart = 0;
      for (let p = s - 1; p >= 0; p--) {
        const prev = segments[p]!;
        if (prev.kind === 'clean' && cleanBounds.has(prev.id)) {
          baseStart = cleanBounds.get(prev.id)!.end;
          break;
        }
      }
      let baseEnd = baseLines.length;
      for (let n = s + 1; n < segments.length; n++) {
        const next = segments[n]!;
        if (next.kind === 'clean' && cleanBounds.has(next.id)) {
          baseEnd = cleanBounds.get(next.id)!.start;
          break;
        }
      }
      if (baseEnd >= baseStart) {
        seg.baseLines = baseLines.slice(baseStart, baseEnd);
      }
    }
  }

  return {
    code: input.code,
    isModifyDelete: false,
    unparsedConflict: conflicts.length === 0,
    eol,
    trailingNewline,
    segments,
    conflicts,
  };
}

export function resolveBlockLines(block: ConflictBlockSegment, decision?: ConflictBlockDecision): string[] {
  const choice = decision?.choice ?? 'unresolved';
  const sz = block.markerSize ?? 7;
  switch (choice) {
    case 'current':
      return [...block.oursLines];
    case 'incoming':
      return [...block.theirsLines];
    case 'both-current-first':
      return [...block.oursLines, ...block.theirsLines];
    case 'both-incoming-first':
      return [...block.theirsLines, ...block.oursLines];
    case 'manual':
      return [...(decision?.manualLines ?? [])];
    case 'unresolved':
    default:
      return [
        `${'<'.repeat(sz)} ${block.oursLabel}`,
        ...block.oursLines,
        '='.repeat(sz),
        ...block.theirsLines,
        `${'>'.repeat(sz)} ${block.theirsLabel}`,
      ];
  }
}

export interface ComposedSegmentRange {
  segmentIndex: number;
  kind: 'clean' | 'conflict';
  conflictIndex?: number;
  startLine: number;
  endLine: number;
}

export function composeConflictResultWithRanges(
  doc: GitConflictDocument,
  decisions: Readonly<Record<number, ConflictBlockDecision>>,
): { text: string; lines: string[]; ranges: ComposedSegmentRange[] } {
  const lines: string[] = [];
  const ranges: ComposedSegmentRange[] = [];

  for (let i = 0; i < doc.segments.length; i++) {
    const seg = doc.segments[i]!;
    const startLine = lines.length;
    if (seg.kind === 'clean') {
      lines.push(...seg.lines);
      ranges.push({ segmentIndex: i, kind: 'clean', startLine, endLine: lines.length });
    } else {
      const resolved = resolveBlockLines(seg, decisions[seg.index]);
      lines.push(...resolved);
      ranges.push({ segmentIndex: i, kind: 'conflict', conflictIndex: seg.index, startLine, endLine: lines.length });
    }
  }

  const eol = doc.eol ?? '\n';
  const text = lines.length === 0 ? '' : lines.join(eol) + (doc.trailingNewline ? eol : '');
  return { text, lines, ranges };
}

/** GIT-R27: synthesizes the merged file content from current per-block choices and manual edits. */
export function composeConflictResult(
  doc: GitConflictDocument,
  decisions: Readonly<Record<number, ConflictBlockDecision>>,
): string {
  return composeConflictResultWithRanges(doc, decisions).text;
}

/**
 * GIT-R27: attributes free-form edits in the bottom Result editor back to the touched conflict block
 * (or clean segment) so clicking quick choice pills on other conflict blocks never overwrites manual edits.
 */
export function applyManualResultEdit(
  doc: GitConflictDocument,
  decisions: Readonly<Record<number, ConflictBlockDecision>>,
  editedText: string,
): { doc: GitConflictDocument; decisions: Record<number, ConflictBlockDecision> } {
  const prev = composeConflictResultWithRanges(doc, decisions);
  const nextSplit = splitConflictLines(editedText);
  const oldLines = prev.lines;
  const newLines = nextSplit.lines;

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const oldEditStart = prefix;
  const oldEditEnd = oldLines.length - suffix;
  const lineDelta = newLines.length - oldLines.length;

  // Check if edit falls entirely within a single conflict block's line range
  const containingConflict = prev.ranges.find(
    (r) => r.kind === 'conflict' && r.startLine <= oldEditStart && oldEditEnd <= r.endLine,
  );
  if (containingConflict && containingConflict.conflictIndex !== undefined) {
    const nextEnd = containingConflict.endLine + lineDelta;
    const manualLines = newLines.slice(containingConflict.startLine, nextEnd);
    return {
      doc: { ...doc, trailingNewline: nextSplit.trailingNewline },
      decisions: {
        ...decisions,
        [containingConflict.conflictIndex]: { choice: 'manual', manualLines },
      },
    };
  }

  // Check if edit falls entirely within a single clean segment
  const containingClean = prev.ranges.find(
    (r) => r.kind === 'clean' && r.startLine <= oldEditStart && oldEditEnd <= r.endLine,
  );
  if (containingClean) {
    const nextEnd = containingClean.endLine + lineDelta;
    const updatedCleanLines = newLines.slice(containingClean.startLine, nextEnd);
    const nextSegments = doc.segments.map((seg, idx) =>
      idx === containingClean.segmentIndex && seg.kind === 'clean' ? { ...seg, lines: updatedCleanLines } : seg,
    );
    return {
      doc: { ...doc, trailingNewline: nextSplit.trailingNewline, segments: nextSegments },
      decisions: { ...decisions },
    };
  }

  // Fallback for multi-segment edits: find minimal range of segments overlapping half-open [oldEditStart, oldEditEnd)
  const isPureInsert = oldEditStart === oldEditEnd;
  let firstRangeIdx = prev.ranges.findIndex((r) => (isPureInsert ? r.endLine >= oldEditStart : r.endLine > oldEditStart));
  if (firstRangeIdx < 0) firstRangeIdx = 0;
  let lastRangeIdx = prev.ranges.length - 1;
  for (let i = prev.ranges.length - 1; i >= firstRangeIdx; i--) {
    const startsBeforeEnd = isPureInsert
      ? prev.ranges[i]!.startLine <= oldEditEnd
      : prev.ranges[i]!.startLine < oldEditEnd;
    if (startsBeforeEnd) {
      lastRangeIdx = i;
      break;
    }
  }

  const spanStartLine = prev.ranges[firstRangeIdx]?.startLine ?? 0;
  const spanEndLine = (prev.ranges[lastRangeIdx]?.endLine ?? oldLines.length) + lineDelta;
  const replacementLines = newLines.slice(spanStartLine, spanEndLine);

  const nextDecisions: Record<number, ConflictBlockDecision> = { ...decisions };
  const touchedConflicts = prev.ranges
    .slice(firstRangeIdx, lastRangeIdx + 1)
    .filter((r) => r.kind === 'conflict' && r.conflictIndex !== undefined);

  if (touchedConflicts.length > 0) {
    const primaryConflictIdx = touchedConflicts[0]!.conflictIndex!;
    let assigned = false;
    const nextSegments: ConflictSegment[] = [];
    for (let sIdx = 0; sIdx < doc.segments.length; sIdx++) {
      const seg = doc.segments[sIdx]!;
      if (sIdx < firstRangeIdx || sIdx > lastRangeIdx) {
        nextSegments.push(seg);
        continue;
      }
      if (seg.kind === 'clean') {
        nextSegments.push({ ...seg, lines: [] });
      } else if (!assigned && seg.index === primaryConflictIdx) {
        assigned = true;
        nextDecisions[seg.index] = { choice: 'manual', manualLines: replacementLines };
        nextSegments.push(seg);
      } else {
        nextDecisions[seg.index] = { choice: 'manual', manualLines: [] };
        nextSegments.push(seg);
      }
    }
    return {
      doc: { ...doc, trailingNewline: nextSplit.trailingNewline, segments: nextSegments },
      decisions: nextDecisions,
    };
  }

  return { doc, decisions: nextDecisions };
}

const MARKER_7_RE = /^(<{7}|={7}|\|{7}|>{7})(?:[ \t]|$)/m;
const CUSTOM_OPEN_MARKER_RE = /^<{4,}(?:[ \t]|$)/m;
const CUSTOM_CLOSE_MARKER_RE = /^>{4,}(?:[ \t]|$)/m;

export function hasConflictMarkers(text: string): boolean {
  if (MARKER_7_RE.test(text)) return true;
  return CUSTOM_OPEN_MARKER_RE.test(text) && CUSTOM_CLOSE_MARKER_RE.test(text);
}

export function countRemainingConflicts(
  doc: GitConflictDocument,
  decisions: Readonly<Record<number, ConflictBlockDecision>>,
): number {
  if (doc.unparsedConflict) return 1;
  let remaining = 0;
  for (const c of doc.conflicts) {
    const d = decisions[c.index];
    const choice = d?.choice ?? 'unresolved';
    if (choice === 'unresolved') {
      remaining++;
    } else if (choice === 'manual' && hasConflictMarkers((d?.manualLines ?? []).join('\n'))) {
      remaining++;
    }
  }
  return remaining;
}
