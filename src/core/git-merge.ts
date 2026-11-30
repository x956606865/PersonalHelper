import { diffArrays } from 'diff';
import type { GitConflictCode, GitStashFileSync } from '../contracts/git';

export type ConflictChoice =
  | 'unresolved'
  | 'current'
  | 'incoming'
  | 'both-current-first'
  | 'both-incoming-first'
  | 'manual';

export type ConflictLineEol = '\r\n' | '\n';

export interface ConflictBlockDecision {
  choice: ConflictChoice;
  manualLines?: string[];
  manualEols?: ConflictLineEol[];
}

export interface ConflictCleanSegment {
  kind: 'clean';
  id: string;
  lines: string[];
  eols?: ConflictLineEol[];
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
  oursEols?: ConflictLineEol[];
  theirsEols?: ConflictLineEol[];
  hasDiff3Base: boolean;
  markerSize?: number;
}

export type ConflictSegment = ConflictCleanSegment | ConflictBlockSegment;

export interface GitConflictDocument {
  code: GitConflictCode;
  isModifyDelete: boolean;
  unparsedConflict: boolean;
  eol: ConflictLineEol;
  trailingNewline: boolean;
  oursTrailingNewline?: boolean;
  theirsTrailingNewline?: boolean;
  segments: ConflictSegment[];
  conflicts: ConflictBlockSegment[];
}

function detectConflictEol(texts: readonly (string | null | undefined)[]): ConflictLineEol {
  for (const t of texts) {
    if (!t) continue;
    const crlfCount = t.match(/\r\n/g)?.length ?? 0;
    const lfCount = t.replace(/\r\n/g, '').match(/\n/g)?.length ?? 0;
    if (crlfCount > 0 && crlfCount >= lfCount) return '\r\n';
    if (lfCount > 0) return '\n';
  }
  return '\n';
}

function splitConflictLines(text: string, fallbackEol: ConflictLineEol = '\n'): {
  lines: string[];
  eols: ConflictLineEol[];
  trailingNewline: boolean;
} {
  if (text.length === 0) return { lines: [], eols: [], trailingNewline: false };
  const trailingNewline = text.endsWith('\n');
  const rawParts = text.split('\n');
  if (trailingNewline) rawParts.pop();
  const lines: string[] = [];
  const eols: ConflictLineEol[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i]!;
    const isLastWithoutNl = !trailingNewline && i === rawParts.length - 1;
    if (!isLastWithoutNl && part.endsWith('\r')) {
      lines.push(part.slice(0, -1));
      eols.push('\r\n');
    } else {
      lines.push(part);
      eols.push(isLastWithoutNl ? fallbackEol : '\n');
    }
  }
  return { lines, eols, trailingNewline };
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

interface AnchoredConflictTuple {
  baseIdx: number;
  sepIdx: number;
  closeIdx: number;
  markerLen: number;
  oursLabel: string;
}

function scanAnchoredConflictsAt(
  lines: readonly string[],
  i: number,
  oursRefLines: readonly string[],
  oPos: number,
  theirsRefLines: readonly string[],
  tPos: number,
): { markerLen: number; oursLabel: string; tuples: AnchoredConflictTuple[] } | null {
  const openMatch = /^(<{4,})(?:[ \t]+(.*))?$/.exec(lines[i] ?? '');
  if (!openMatch) return null;
  const markerLen = openMatch[1]!.length;
  const oursLabel = (openMatch[2] ?? '').trim() || 'HEAD';
  const baseMarker = '|'.repeat(markerLen);
  const sepMarker = '='.repeat(markerLen);
  const closeMarker = '>'.repeat(markerLen);

  const baseCandidates: number[] = [-1];
  const sepCandidates: number[] = [];
  let activeSepCandidates: number[] = [];
  let oursStillMatches = true;
  const tuples: AnchoredConflictTuple[] = [];

  for (let scan = i + 1; scan < lines.length; scan++) {
    const cur = lines[scan]!;
    const oursOffset = scan - (i + 1);
    const isBase = cur === baseMarker || cur.startsWith(baseMarker + ' ') || cur.startsWith(baseMarker + '\t');
    const isSep = cur === sepMarker;
    const isClose = cur === closeMarker || cur.startsWith(closeMarker + ' ') || cur.startsWith(closeMarker + '\t');

    if (isBase && oursStillMatches) {
      baseCandidates.push(scan);
    }
    if (isSep && (oursStillMatches || baseCandidates.length > 1)) {
      sepCandidates.push(scan);
      activeSepCandidates.push(scan);
    }

    if (isClose && sepCandidates.length > 0) {
      const closeIdx = scan;
      for (const sepIdx of activeSepCandidates) {
        if (sepIdx <= i || sepIdx >= closeIdx) continue;
        const theirsLen = closeIdx - (sepIdx + 1);
        if (!sliceEquals(lines, sepIdx + 1, theirsLen, theirsRefLines, tPos)) continue;

        for (const baseIdx of baseCandidates) {
          if (baseIdx >= 0 && (baseIdx <= i || baseIdx >= sepIdx)) continue;
          const oursEnd = baseIdx >= 0 ? baseIdx : sepIdx;
          const oursLen = oursEnd - (i + 1);
          if (!sliceEquals(lines, i + 1, oursLen, oursRefLines, oPos)) continue;

          const oNext = oPos + oursLen;
          const tNext = tPos + theirsLen;
          const wNext = closeIdx + 1;
          let anchorOk = false;
          if (wNext === lines.length) {
            anchorOk = oNext === oursRefLines.length && tNext === theirsRefLines.length;
          } else if (/^<{4,}(?:[ \t]|$)/.test(lines[wNext]!)) {
            anchorOk = oNext <= oursRefLines.length && tNext <= theirsRefLines.length;
          } else {
            const wLine = lines[wNext]!;
            anchorOk =
              (oNext < oursRefLines.length && oursRefLines[oNext] === wLine) ||
              (tNext < theirsRefLines.length && theirsRefLines[tNext] === wLine);
          }
          if (anchorOk) {
            tuples.push({ baseIdx, sepIdx, closeIdx, markerLen, oursLabel });
          }
        }
      }
      if (tuples.length > 0) break;
    }

    if (activeSepCandidates.length > 0) {
      activeSepCandidates = activeSepCandidates.filter((sepIdx) => {
        if (scan === sepIdx) return true;
        const tOffset = scan - (sepIdx + 1);
        return tPos + tOffset < theirsRefLines.length && theirsRefLines[tPos + tOffset] === cur;
      });
    }

    oursStillMatches =
      oursStillMatches &&
      oPos + oursOffset < oursRefLines.length &&
      oursRefLines[oPos + oursOffset] === cur;

    if (!oursStillMatches && baseCandidates.length <= 1 && activeSepCandidates.length === 0) {
      break;
    }
  }

  return { markerLen, oursLabel, tuples };
}

interface StageBaseIndexMap {
  startFor: (sPos: number) => number;
  endFor: (sNext: number) => number;
  exactAt: (sIdx: number) => number;
}

function buildStageBaseIndexMap(
  baseLines: readonly string[],
  sideLines: readonly string[],
  maxEditOverride?: number,
): StageBaseIndexMap | null {
  const maxEditLength = maxEditOverride ?? (baseLines.length + sideLines.length > 8000 ? 64 : 1024);
  const parts = diffArrays(baseLines as string[], sideLines as string[], { maxEditLength });
  if (!parts) return null;

  // Mark which base lines are kept (`keptInBase[b] = sIdx`) vs removed (`-1`), then apply Git's `xdl_change_compact`
  // left-shift so an accidental 1-line match (`""` or `"}"`) inside a deleted block slides down to join post-conflict context (#10)!
  const keptBaseToSide = new Int32Array(baseLines.length).fill(-1);
  let bIdx = 0;
  let sIdx = 0;
  for (const part of parts) {
    const count = part.count ?? part.value.length;
    if (!part.added && !part.removed) {
      for (let k = 0; k < count; k++) {
        keptBaseToSide[bIdx + k] = sIdx + k;
      }
      bIdx += count;
      sIdx += count;
    } else if (part.removed) {
      bIdx += count;
    } else if (part.added) {
      sIdx += count;
    }
  }

  // Slide removed runs `[rStart, rEnd)` upward whenever `baseLines[rStart - 1] === baseLines[rEnd - 1]`, coalescing split hunks
  let rEnd = baseLines.length;
  while (rEnd > 0) {
    if (keptBaseToSide[rEnd - 1]! >= 0) {
      rEnd--;
      continue;
    }
    let rStart = rEnd - 1;
    while (rStart > 0 && keptBaseToSide[rStart - 1]! < 0) rStart--;
    while (rStart > 0 && keptBaseToSide[rStart - 1]! >= 0 && baseLines[rStart - 1] === baseLines[rEnd - 1]) {
      const movedSideIdx = keptBaseToSide[rStart - 1]!;
      keptBaseToSide[rEnd - 1] = movedSideIdx;
      keptBaseToSide[rStart - 1] = -1;
      rEnd--;
      rStart--;
      while (rStart > 0 && keptBaseToSide[rStart - 1]! < 0) rStart--;
    }
    rEnd = rStart;
  }

  const exact = new Int32Array(sideLines.length + 1).fill(-1);
  exact[sideLines.length] = baseLines.length;
  for (let b = 0; b < baseLines.length; b++) {
    const mappedSide = keptBaseToSide[b]!;
    if (mappedSide >= 0 && mappedSide < sideLines.length) {
      exact[mappedSide] = b;
    }
  }

  const prevPlusOne = new Int32Array(sideLines.length + 1);
  let lastMatchedPlusOne = 0;
  for (let k = 0; k <= sideLines.length; k++) {
    prevPlusOne[k] = lastMatchedPlusOne;
    if (k < sideLines.length && exact[k]! >= 0) {
      lastMatchedPlusOne = exact[k]! + 1;
    }
  }

  const nextMatched = new Int32Array(sideLines.length + 1);
  let nextAnchor = baseLines.length;
  for (let k = sideLines.length; k >= 0; k--) {
    if (exact[k]! >= 0) {
      nextAnchor = exact[k]!;
    }
    nextMatched[k] = nextAnchor;
  }

  return {
    startFor: (sPos: number) => prevPlusOne[Math.min(Math.max(0, sPos), sideLines.length)]!,
    endFor: (sNext: number) => nextMatched[Math.min(Math.max(0, sNext), sideLines.length)]!,
    exactAt: (idx: number) => (idx >= 0 && idx <= sideLines.length ? exact[idx]! : -1),
  };
}

function tryResyncCleanHunk(
  wtLines: readonly string[],
  wIdx: number,
  baseLines: readonly string[] | null,
  bPos: number,
  oursLines: readonly string[],
  oPos: number,
  theirsLines: readonly string[],
  tPos: number,
): { wStep: number; bStep: number; oStep: number; tStep: number } | null {
  const MAX_CLEAN_HUNK = Math.max(2048, wtLines.length, oursLines.length, theirsLines.length);
  const windowCaps = [16, 256, MAX_CLEAN_HUNK];

  const tryOneSide = (
    changedRef: readonly string[],
    cStart: number,
    keptRef: readonly string[],
    kStart: number,
    theirsChanged: boolean,
  ): { wStep: number; bStep: number; oStep: number; tStep: number } | null => {
    let maxKept = 0;
    let maxChanged = 0;
    let insertedKeptUpTo = -1;
    let scannedMFrom = 0;
    const keptAfterMap = new Map<string, number>();

    // #6: Expand search window exponentially (`16 -> 256 -> full`) so 8,000 1-line clean edits in a 24,000-line file
    // each resync in O(1) instead of scanning all remaining lines into `keptAfterMap` on every hunk!
    for (const rawCap of windowCaps) {
      const cap = Math.min(rawCap, MAX_CLEAN_HUNK);
      if (baseLines) {
        while (
          maxKept < cap &&
          bPos + maxKept < baseLines.length &&
          kStart + maxKept < keptRef.length &&
          keptRef[kStart + maxKept] === baseLines[bPos + maxKept]
        ) {
          maxKept++;
        }
      } else {
        maxKept = Math.min(cap, keptRef.length - kStart);
      }

      while (
        maxChanged < cap &&
        wIdx + maxChanged < wtLines.length &&
        cStart + maxChanged < changedRef.length &&
        wtLines[wIdx + maxChanged] === changedRef[cStart + maxChanged]
      ) {
        maxChanged++;
      }

      for (let k = insertedKeptUpTo + 1; k <= maxKept; k++) {
        const key = kStart + k < keptRef.length ? keptRef[kStart + k]! : '\0EOF';
        if (!keptAfterMap.has(key)) keptAfterMap.set(key, k);
      }

      // Notice: when `maxKept` grew in this window, earlier `m < scannedMFrom` might now match a newly added `k` in `keptAfterMap`!
      const startM = insertedKeptUpTo < maxKept ? 0 : scannedMFrom;
      insertedKeptUpTo = maxKept;

      for (let m = startM; m <= maxChanged; m++) {
        if (m === 0 && maxKept === 0) continue;
        const wAfter = wIdx + m < wtLines.length ? wtLines[wIdx + m]! : '\0EOF';
        if (wAfter !== '\0EOF' && /^<{4,}(?:[ \t]|$)/.test(wAfter)) {
          for (let k = 0; k <= maxKept; k++) {
            if (m === 0 && k === 0) continue;
            const candOPos = theirsChanged ? oPos + k : oPos + m;
            const candTPos = theirsChanged ? tPos + m : tPos + k;
            const probed = scanAnchoredConflictsAt(wtLines, wIdx + m, oursLines, candOPos, theirsLines, candTPos);
            if (probed && probed.tuples.length === 1) {
              return theirsChanged
                ? { wStep: m, bStep: k, oStep: k, tStep: m }
                : { wStep: m, bStep: k, oStep: m, tStep: k };
            }
          }
        }
        const cAfter = cStart + m < changedRef.length ? changedRef[cStart + m]! : '\0EOF';
        if (cAfter !== wAfter) continue;
        const k = keptAfterMap.get(wAfter);
        if (k === undefined || (m === 0 && k === 0)) continue;
        if (wAfter !== '\0EOF' && wIdx + m + 1 < wtLines.length && !/^<{4,}(?:[ \t]|$)/.test(wtLines[wIdx + m + 1]!)) {
          const w2 = wtLines[wIdx + m + 1]!;
          const c2 = cStart + m + 1 < changedRef.length ? changedRef[cStart + m + 1] : undefined;
          const k2 = kStart + k + 1 < keptRef.length ? keptRef[kStart + k + 1] : undefined;
          if (c2 !== w2 && k2 !== w2) continue;
        }
        return theirsChanged
          ? { wStep: m, bStep: k, oStep: k, tStep: m }
          : { wStep: m, bStep: k, oStep: m, tStep: k };
      }

      scannedMFrom = maxChanged + 1;
      if (maxKept < cap && maxChanged < cap) break;
      if (cap >= MAX_CLEAN_HUNK) break;
    }
    return null;
  };

  // Prefer the side whose current line matches `wtLines[wIdx]` first!
  const wtCur = wIdx < wtLines.length ? wtLines[wIdx] : undefined;
  const oursMatchesFirst = wtCur !== undefined && oPos < oursLines.length && oursLines[oPos] === wtCur;
  const theirsMatchesFirst = wtCur !== undefined && tPos < theirsLines.length && theirsLines[tPos] === wtCur;
  if (oursMatchesFirst && !theirsMatchesFirst) {
    return (
      tryOneSide(oursLines, oPos, theirsLines, tPos, false) ??
      tryOneSide(theirsLines, tPos, oursLines, oPos, true)
    );
  }
  return (
    tryOneSide(theirsLines, tPos, oursLines, oPos, true) ??
    tryOneSide(oursLines, oPos, theirsLines, tPos, false)
  );
}

/**
 * #2 (Round 8): Re-synchronizes `(bPos, oPos, tPos)` after a manually resolved conflict block in the worktree
 * (`wtLines` matches neither `ours` nor `theirs` locally, then rejoins shared context or the next real conflict).
 */
function tryResyncManualEditHunk(
  wtLines: readonly string[],
  wIdx: number,
  baseLines: readonly string[] | null,
  bPos: number,
  oursLines: readonly string[],
  oPos: number,
  theirsLines: readonly string[],
  tPos: number,
  oursBaseMap: StageBaseIndexMap | null,
  theirsBaseMap: StageBaseIndexMap | null,
): { wStep: number; bStep: number; oStep: number; tStep: number } | null {
  const MAX_MANUAL_SPAN = 512;
  const maxW = Math.min(MAX_MANUAL_SPAN, wtLines.length - wIdx);
  const maxO = Math.min(MAX_MANUAL_SPAN, oursLines.length - oPos);
  const maxT = Math.min(MAX_MANUAL_SPAN, theirsLines.length - tPos);

  const oursNextIdx = new Map<string, number[]>();
  for (let o = 0; o <= maxO; o++) {
    const key = oPos + o < oursLines.length ? oursLines[oPos + o]! : '\0EOF';
    let arr = oursNextIdx.get(key);
    if (!arr) {
      arr = [];
      oursNextIdx.set(key, arr);
    }
    if (arr.length < 8) arr.push(o);
  }

  const theirsNextIdx = new Map<string, number[]>();
  for (let t = 0; t <= maxT; t++) {
    const key = tPos + t < theirsLines.length ? theirsLines[tPos + t]! : '\0EOF';
    let arr = theirsNextIdx.get(key);
    if (!arr) {
      arr = [];
      theirsNextIdx.set(key, arr);
    }
    if (arr.length < 8) arr.push(t);
  }

  const computeBStep = (oStep: number, tStep: number): number => {
    if (!baseLines) return 0;
    if (oursBaseMap && theirsBaseMap) {
      const bTarget = Math.max(oursBaseMap.exactAt(oPos + oStep), theirsBaseMap.exactAt(tPos + tStep));
      if (bTarget >= bPos) return bTarget - bPos;
      const bEnd = Math.max(oursBaseMap.endFor(oPos + oStep), theirsBaseMap.endFor(tPos + tStep));
      if (bEnd >= bPos) return bEnd - bPos;
    }
    return 0;
  };

  for (let wStep = 1; wStep <= maxW; wStep++) {
    // Stop manual-edit scan before crossing a conflict separator/close marker unless we re-anchor right at `<<<<<<<`
    const prevLine = wtLines[wIdx + wStep - 1]!;
    if (/^(?:<{4,}|\|{4,}|={4,}|>{4,})(?:[ \t]|$)/.test(prevLine)) break;

    const wAnchor = wIdx + wStep < wtLines.length ? wtLines[wIdx + wStep]! : '\0EOF';
    if (wAnchor === '\0EOF') {
      return {
        wStep,
        bStep: baseLines ? baseLines.length - bPos : 0,
        oStep: oursLines.length - oPos,
        tStep: theirsLines.length - tPos,
      };
    }

    if (/^<{4,}(?:[ \t]|$)/.test(wAnchor)) {
      // 1) Check if `wAnchor` is a shared literal `<<<<<<<` tutorial line present in BOTH `ours` and `theirs`!
      const oHits = oursNextIdx.get(wAnchor) ?? [];
      const tHits = theirsNextIdx.get(wAnchor) ?? [];
      for (const oStep of oHits) {
        for (const tStep of tHits) {
          const probed = scanAnchoredConflictsAt(wtLines, wIdx + wStep, oursLines, oPos + oStep, theirsLines, tPos + tStep);
          if (!probed || probed.tuples.length === 0) {
            const nextW = wtLines[wIdx + wStep + 1];
            if (
              nextW === undefined ||
              (oursLines[oPos + oStep + 1] === nextW && theirsLines[tPos + tStep + 1] === nextW)
            ) {
              return { wStep, bStep: computeBStep(oStep, tStep), oStep, tStep };
            }
          }
        }
      }
      // 2) Check if `wAnchor` is a genuine stage-anchored conflict block!
      for (let oStep = 0; oStep <= Math.min(64, maxO); oStep++) {
        for (let tStep = 0; tStep <= Math.min(64, maxT); tStep++) {
          const probed = scanAnchoredConflictsAt(wtLines, wIdx + wStep, oursLines, oPos + oStep, theirsLines, tPos + tStep);
          if (probed && probed.tuples.length === 1) {
            return { wStep, bStep: computeBStep(oStep, tStep), oStep, tStep };
          }
        }
      }
      break;
    }

    const oCands = oursNextIdx.get(wAnchor);
    const tCands = theirsNextIdx.get(wAnchor);
    if (!oCands || !tCands) continue;
    for (const oStep of oCands) {
      for (const tStep of tCands) {
        if (oStep === 0 && tStep === 0) continue;
        if (wIdx + wStep + 1 < wtLines.length && !/^<{4,}(?:[ \t]|$)/.test(wtLines[wIdx + wStep + 1]!)) {
          const w2 = wtLines[wIdx + wStep + 1]!;
          const o2 = oursLines[oPos + oStep + 1];
          const t2 = theirsLines[tPos + tStep + 1];
          if (o2 !== w2 && t2 !== w2) continue;
        }
        return { wStep, bStep: computeBStep(oStep, tStep), oStep, tStep };
      }
    }
  }
  return null;
}
function sliceEquals(
  a: readonly string[],
  aStart: number,
  len: number,
  b: readonly string[],
  bStart: number,
): boolean {
  if (aStart < 0 || bStart < 0 || aStart + len > a.length || bStart + len > b.length) return false;
  for (let k = 0; k < len; k++) {
    if (a[aStart + k] !== b[bStart + k]) return false;
  }
  return true;
}

/** GIT-R26, R27: parses worktree conflict markers (2-way and diff3) anchored to stage 1/2/3 blobs. */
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
    const baseSplit = splitConflictLines(input.baseText ?? '', eol);
    const oursSplit = splitConflictLines(input.oursText ?? '', eol);
    const theirsSplit = splitConflictLines(input.theirsText ?? '', eol);
    const survivingTrailingNl = input.oursText !== null ? oursSplit.trailingNewline : theirsSplit.trailingNewline;
    const block: ConflictBlockSegment = {
      kind: 'conflict',
      id: 'conflict-0',
      index: 0,
      oursLabel: '当前更改 (Current)',
      theirsLabel: '传入更改 (Incoming)',
      baseLines: baseSplit.lines,
      oursLines: oursSplit.lines,
      theirsLines: theirsSplit.lines,
      oursEols: oursSplit.eols,
      theirsEols: theirsSplit.eols,
      hasDiff3Base: false,
      markerSize: 7,
    };
    return {
      code: input.code,
      isModifyDelete: true,
      unparsedConflict: false,
      eol,
      trailingNewline: survivingTrailingNl,
      oursTrailingNewline: input.oursText !== null ? oursSplit.trailingNewline : false,
      theirsTrailingNewline: input.theirsText !== null ? theirsSplit.trailingNewline : false,
      segments: [block],
      conflicts: [block],
    };
  }

  const wt = input.worktreeText ?? '';
  const { lines, eols: wtEols, trailingNewline } = splitConflictLines(wt, eol);
  const oursTrailingNewline = input.oursText !== null ? input.oursText.endsWith('\n') : trailingNewline;
  const theirsTrailingNewline = input.theirsText !== null ? input.theirsText.endsWith('\n') : trailingNewline;
  const baseRefLines = input.baseText !== null ? splitConflictLines(input.baseText, eol).lines : null;
  const oursRefLines = input.oursText !== null ? splitConflictLines(input.oursText, eol).lines : null;
  const theirsRefLines = input.theirsText !== null ? splitConflictLines(input.theirsText, eol).lines : null;
  const oursBaseMap =
    baseRefLines && oursRefLines ? buildStageBaseIndexMap(baseRefLines, oursRefLines) : null;
  const theirsBaseMap =
    baseRefLines && theirsRefLines ? buildStageBaseIndexMap(baseRefLines, theirsRefLines) : null;
  const segments: ConflictSegment[] = [];
  const conflicts: ConflictBlockSegment[] = [];

  let cleanBuf: string[] = [];
  let cleanEolBuf: ConflictLineEol[] = [];
  let cleanSeq = 0;
  let bPos = 0;
  let oPos = 0;
  let tPos = 0;
  let stageAligned = oursRefLines !== null && theirsRefLines !== null;
  let ambiguousConflict = false;

  const flushClean = () => {
    if (cleanBuf.length > 0) {
      segments.push({ kind: 'clean', id: `clean-${cleanSeq++}`, lines: cleanBuf, eols: cleanEolBuf });
      cleanBuf = [];
      cleanEolBuf = [];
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

      if (stageAligned && oursRefLines && theirsRefLines) {
        const scanned = scanAnchoredConflictsAt(lines, i, oursRefLines, oPos, theirsRefLines, tPos);
        const validTuples = scanned?.tuples ?? [];

        if (validTuples.length === 1) {
          const chosen = validTuples[0]!;
          const hasDiff3Base = chosen.baseIdx > i && chosen.baseIdx < chosen.sepIdx;
          const oursEnd = hasDiff3Base ? chosen.baseIdx : chosen.sepIdx;
          const oursLines = lines.slice(i + 1, oursEnd);
          const oursEols: ConflictLineEol[] = [];
          for (let k = i + 1; k < oursEnd; k++) oursEols.push(wtEols[k] ?? eol);

          const diff3BaseLines = hasDiff3Base ? lines.slice(chosen.baseIdx + 1, chosen.sepIdx) : [];
          const theirsLines = lines.slice(chosen.sepIdx + 1, chosen.closeIdx);
          const theirsEols: ConflictLineEol[] = [];
          for (let k = chosen.sepIdx + 1; k < chosen.closeIdx; k++) theirsEols.push(wtEols[k] ?? eol);
          const theirsLabel = lines[chosen.closeIdx]!.slice(markerLen).trim() || 'incoming';

          // #11 & #10 (Round 8): Compute exact diff3 `[baseStart, baseEnd)` slice in `:1:` `baseRefLines`
          // via 3-way stage alignment so repeated blank/`}` lines inside the conflict never truncate early!
          let computedBaseLines = diff3BaseLines;
          let resolvedHasBase = hasDiff3Base;
          if (baseRefLines) {
            if (hasDiff3Base) {
              bPos += diff3BaseLines.length;
            } else {
              const oNext = oPos + oursLines.length;
              const tNext = tPos + theirsLines.length;
              const wNext = chosen.closeIdx + 1;
              let baseStart = bPos;
              let baseEnd = bPos;
              if (oursBaseMap && theirsBaseMap) {
                baseStart = Math.max(bPos, Math.min(oursBaseMap.startFor(oPos), theirsBaseMap.startFor(tPos)));
                baseEnd =
                  wNext === lines.length
                    ? baseRefLines.length
                    : Math.max(oursBaseMap.endFor(oNext), theirsBaseMap.endFor(tNext));
                if (baseEnd < baseStart) baseEnd = baseStart;
                computedBaseLines = baseRefLines.slice(baseStart, baseEnd);
                resolvedHasBase = true;
                bPos = baseEnd;
              } else if (wNext === lines.length) {
                baseEnd = baseRefLines.length;
                computedBaseLines = baseRefLines.slice(baseStart, baseEnd);
                resolvedHasBase = true;
                bPos = baseEnd;
              } else {
                // #8 & R6-#9: Fast O(1) path when `lines[wNext .. wNext + cleanAfter)` has a unique match near `bPos`;
                // only invoke local `xdl_change_compact` Myers alignment when repeated anchors (`}` / `""`) make candidates ambiguous!
                let cleanAfter = 0;
                while (
                  cleanAfter < 32 &&
                  wNext + cleanAfter < lines.length &&
                  !/^<{4,}(?:[ \t]|$)/.test(lines[wNext + cleanAfter]!)
                ) {
                  cleanAfter++;
                }
                const searchLimit = Math.min(baseRefLines.length - cleanAfter, bPos + 64);
                let firstMatch = -1;
                let lastMatch = -1;
                let matchCount = 0;
                if (cleanAfter > 0) {
                  for (let cand = bPos; cand <= searchLimit; cand++) {
                    if (sliceEquals(baseRefLines, cand, cleanAfter, lines, wNext)) {
                      if (firstMatch < 0) firstMatch = cand;
                      lastMatch = cand;
                      matchCount++;
                    }
                  }
                }
                if (matchCount === 1) {
                  baseEnd = firstMatch;
                  computedBaseLines = baseRefLines.slice(baseStart, baseEnd);
                  resolvedHasBase = true;
                  bPos = baseEnd;
                } else {
                  const preCtx = Math.min(8, bPos, oPos, tPos);
                  const bWinStart = bPos - preCtx;
                  const oWinStart = oPos - preCtx;
                  const tWinStart = tPos - preCtx;
                  const bBound =
                    lastMatch >= 0
                      ? Math.min(baseRefLines.length, lastMatch + cleanAfter)
                      : Math.min(baseRefLines.length, bPos + 64 + cleanAfter);
                  const bSlice = baseRefLines.slice(bWinStart, bBound);
                  const oSlice = oursRefLines.slice(oWinStart, Math.min(oursRefLines.length, oNext + cleanAfter));
                  const tSlice = theirsRefLines.slice(tWinStart, Math.min(theirsRefLines.length, tNext + cleanAfter));
                  const localOursMap = buildStageBaseIndexMap(bSlice, oSlice, 96);
                  const localTheirsMap = buildStageBaseIndexMap(bSlice, tSlice, 96);
                  if (localOursMap && localTheirsMap) {
                    const relOStart = oPos - oWinStart;
                    const relONext = oNext - oWinStart;
                    const relTStart = tPos - tWinStart;
                    const relTNext = tNext - tWinStart;
                    baseStart = Math.max(
                      bPos,
                      bWinStart + Math.min(localOursMap.startFor(relOStart), localTheirsMap.startFor(relTStart)),
                    );
                    baseEnd = bWinStart + Math.max(localOursMap.endFor(relONext), localTheirsMap.endFor(relTNext));
                    if (baseEnd < baseStart) baseEnd = baseStart;
                    computedBaseLines = baseRefLines.slice(baseStart, baseEnd);
                    resolvedHasBase = true;
                    bPos = baseEnd;
                  } else {
                    computedBaseLines = [];
                    resolvedHasBase = false;
                  }
                }
              }
            }
          }

          flushClean();
          const index = conflicts.length;
          const block: ConflictBlockSegment = {
            kind: 'conflict',
            id: `conflict-${index}`,
            index,
            oursLabel,
            theirsLabel,
            baseLines: computedBaseLines,
            oursLines,
            theirsLines,
            oursEols,
            theirsEols,
            hasDiff3Base: resolvedHasBase,
            markerSize: markerLen,
          };
          segments.push(block);
          conflicts.push(block);
          oPos += oursLines.length;
          tPos += theirsLines.length;
          i = chosen.closeIdx + 1;
          continue;
        }

        // Shared literal `<<<<<<<` line in both stages at `(oPos, tPos)` -> keep as clean text!
        if (
          validTuples.length === 0 &&
          oPos < oursRefLines.length &&
          tPos < theirsRefLines.length &&
          oursRefLines[oPos] === line &&
          theirsRefLines[tPos] === line
        ) {
          cleanBuf.push(line);
          cleanEolBuf.push(wtEols[i] ?? eol);
          if (baseRefLines && bPos < baseRefLines.length && baseRefLines[bPos] === line) bPos++;
          oPos++;
          tPos++;
          i++;
          continue;
        }

        // #2: One-sided newly added literal `<<<<<<<` tutorial block -> resync cleanly across `(bPos, oPos, tPos)`!
        if (validTuples.length === 0) {
          const resyncAtMarker = tryResyncCleanHunk(lines, i, baseRefLines, bPos, oursRefLines, oPos, theirsRefLines, tPos);
          if (resyncAtMarker && resyncAtMarker.wStep > 0) {
            for (let m = 0; m < resyncAtMarker.wStep; m++) {
              cleanBuf.push(lines[i + m]!);
              cleanEolBuf.push(wtEols[i + m] ?? eol);
            }
            bPos += resyncAtMarker.bStep;
            oPos += resyncAtMarker.oStep;
            tPos += resyncAtMarker.tStep;
            i += resyncAtMarker.wStep;
            continue;
          }
          if (resyncAtMarker && resyncAtMarker.wStep === 0) {
            bPos += resyncAtMarker.bStep;
            oPos += resyncAtMarker.oStep;
            tPos += resyncAtMarker.tStep;
            continue;
          }
        }

        if (validTuples.length > 1) {
          ambiguousConflict = true;
          break;
        }
        stageAligned = false;
      }

      // Conservative syntactic scan (used when `oursText`/`theirsText` are null or worktree was pre-edited externally)
      let baseLineIdx = -1;
      const sepCandidates: number[] = [];
      let closeLineIdx = -1;
      let theirsLabel = 'incoming';

      for (let scan = i + 1; scan < lines.length; scan++) {
        const cur = lines[scan]!;
        if (/^<{4,}(?:[ \t]|$)/.test(cur) && cur.startsWith('<'.repeat(markerLen))) {
          break;
        }
        if (
          baseLineIdx < 0 &&
          sepCandidates.length === 0 &&
          (cur === baseMarker || cur.startsWith(baseMarker + ' ') || cur.startsWith(baseMarker + '\t'))
        ) {
          baseLineIdx = scan;
          continue;
        }
        if (cur === sepMarker) {
          sepCandidates.push(scan);
          continue;
        }
        if (
          sepCandidates.length > 0 &&
          (cur === closeMarker || cur.startsWith(closeMarker + ' ') || cur.startsWith(closeMarker + '\t'))
        ) {
          theirsLabel = cur.slice(markerLen).trim() || 'incoming';
          closeLineIdx = scan;
          break;
        }
      }

      if (closeLineIdx > i && sepCandidates.length > 0) {
        if (sepCandidates.length > 1) {
          ambiguousConflict = true;
          break;
        }
        const chosenSepIdx = sepCandidates[0]!;
        const hasDiff3Base = baseLineIdx > i && baseLineIdx < chosenSepIdx;
        const oursEnd = hasDiff3Base ? baseLineIdx : chosenSepIdx;
        const oursLines = lines.slice(i + 1, oursEnd);
        const oursEols: ConflictLineEol[] = [];
        for (let k = i + 1; k < oursEnd; k++) oursEols.push(wtEols[k] ?? eol);

        const diff3BaseLines = hasDiff3Base ? lines.slice(baseLineIdx + 1, chosenSepIdx) : [];
        const theirsLines = lines.slice(chosenSepIdx + 1, closeLineIdx);
        const theirsEols: ConflictLineEol[] = [];
        for (let k = chosenSepIdx + 1; k < closeLineIdx; k++) theirsEols.push(wtEols[k] ?? eol);

        // #2 (Round 8): When stage blobs exist, NEVER misclassify a literal `<<<<<<<...=======...>>>>>>>` tutorial
        // block that appears verbatim in `:2:` & `:3:`, and fail closed (`ambiguousConflict`) if conflict sides cannot be verified!
        if (oursRefLines && theirsRefLines) {
          const literalBlock = lines.slice(i, closeLineIdx + 1);
          if (
            findSubsequence(oursRefLines, literalBlock, oPos) >= 0 &&
            findSubsequence(theirsRefLines, literalBlock, tPos) >= 0
          ) {
            for (let k = i; k <= closeLineIdx; k++) {
              cleanBuf.push(lines[k]!);
              cleanEolBuf.push(wtEols[k] ?? eol);
            }
            i = closeLineIdx + 1;
            continue;
          }
          if (
            findSubsequence(oursRefLines, oursLines, 0) < 0 ||
            findSubsequence(theirsRefLines, theirsLines, 0) < 0
          ) {
            ambiguousConflict = true;
            break;
          }
        }

        flushClean();
        const index = conflicts.length;
        const block: ConflictBlockSegment = {
          kind: 'conflict',
          id: `conflict-${index}`,
          index,
          oursLabel,
          theirsLabel,
          baseLines: diff3BaseLines,
          oursLines,
          theirsLines,
          oursEols,
          theirsEols,
          hasDiff3Base,
          markerSize: markerLen,
        };
        segments.push(block);
        conflicts.push(block);
        i = closeLineIdx + 1;
        continue;
      }
    }

    if (stageAligned && oursRefLines && theirsRefLines) {
      if (
        oPos < oursRefLines.length &&
        tPos < theirsRefLines.length &&
        oursRefLines[oPos] === line &&
        theirsRefLines[tPos] === line
      ) {
        if (baseRefLines && bPos < baseRefLines.length && baseRefLines[bPos] === line) bPos++;
        oPos++;
        tPos++;
      } else {
        // #2: Resynchronize `(bPos, oPos, tPos)` across clean one-sided auto-merged hunks OR manually edited conflict hunks!
        const resync =
          tryResyncCleanHunk(lines, i, baseRefLines, bPos, oursRefLines, oPos, theirsRefLines, tPos) ??
          tryResyncManualEditHunk(
            lines,
            i,
            baseRefLines,
            bPos,
            oursRefLines,
            oPos,
            theirsRefLines,
            tPos,
            oursBaseMap,
            theirsBaseMap,
          );
        if (resync && resync.wStep > 0) {
          for (let m = 0; m < resync.wStep; m++) {
            cleanBuf.push(lines[i + m]!);
            cleanEolBuf.push(wtEols[i + m] ?? eol);
          }
          bPos += resync.bStep;
          oPos += resync.oStep;
          tPos += resync.tStep;
          i += resync.wStep;
          continue;
        } else if (resync && resync.wStep === 0) {
          // Pure deletion auto-merged cleanly on one side: advance stage cursors and re-evaluate `lines[i]`!
          bPos += resync.bStep;
          oPos += resync.oStep;
          tPos += resync.tStep;
          continue;
        } else {
          stageAligned = false;
        }
      }
    }
    cleanBuf.push(line);
    cleanEolBuf.push(wtEols[i] ?? eol);
    i++;
  }
  flushClean();

  // Align non-diff3 conflict blocks against `:1:` baseText using surrounding clean segments as anchors in O(N)
  if (baseRefLines && baseRefLines.length > 0 && conflicts.some((c) => !c.hasDiff3Base)) {
    const cleanBounds = new Map<string, { start: number; end: number }>();
    let cursor = 0;
    for (const seg of segments) {
      if (seg.kind === 'clean') {
        const found = findSubsequence(baseRefLines, seg.lines, cursor);
        if (found >= 0) {
          cleanBounds.set(seg.id, { start: found, end: found + seg.lines.length });
          cursor = found + seg.lines.length;
        }
      }
    }

    const prevCleanEnd = new Array<number>(segments.length).fill(0);
    let lastEnd = 0;
    for (let s = 0; s < segments.length; s++) {
      prevCleanEnd[s] = lastEnd;
      const seg = segments[s]!;
      if (seg.kind === 'clean' && cleanBounds.has(seg.id)) {
        lastEnd = cleanBounds.get(seg.id)!.end;
      }
    }

    const nextCleanStart = new Array<number>(segments.length).fill(baseRefLines.length);
    let nextStart = baseRefLines.length;
    for (let s = segments.length - 1; s >= 0; s--) {
      nextCleanStart[s] = nextStart;
      const seg = segments[s]!;
      if (seg.kind === 'clean' && cleanBounds.has(seg.id)) {
        nextStart = cleanBounds.get(seg.id)!.start;
      }
    }

    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s]!;
      if (seg.kind !== 'conflict' || seg.hasDiff3Base) continue;
      const baseStart = prevCleanEnd[s]!;
      const baseEnd = nextCleanStart[s]!;
      if (baseEnd >= baseStart) {
        seg.baseLines = baseRefLines.slice(baseStart, baseEnd);
      }
    }
  }

  return {
    code: input.code,
    isModifyDelete: false,
    unparsedConflict: conflicts.length === 0 || ambiguousConflict,
    eol,
    trailingNewline,
    oursTrailingNewline,
    theirsTrailingNewline,
    segments: ambiguousConflict ? [] : segments,
    conflicts: ambiguousConflict ? [] : conflicts,
  };
}

function pushAll<T>(target: T[], source: readonly T[]): void {
  for (let i = 0; i < source.length; i++) {
    target.push(source[i]!);
  }
}

function resolveBlockLinesAndEols(
  block: ConflictBlockSegment,
  decision: ConflictBlockDecision | undefined,
  defaultEol: ConflictLineEol,
): { lines: string[]; eols: ConflictLineEol[] } {
  const choice = decision?.choice ?? 'unresolved';
  const sz = block.markerSize ?? 7;
  const oEols: ConflictLineEol[] = [];
  for (let i = 0; i < block.oursLines.length; i++) oEols.push(block.oursEols?.[i] ?? defaultEol);
  const tEols: ConflictLineEol[] = [];
  for (let i = 0; i < block.theirsLines.length; i++) tEols.push(block.theirsEols?.[i] ?? defaultEol);

  switch (choice) {
    case 'current':
      return { lines: block.oursLines.slice(), eols: oEols };
    case 'incoming':
      return { lines: block.theirsLines.slice(), eols: tEols };
    case 'both-current-first': {
      const lines = block.oursLines.slice();
      pushAll(lines, block.theirsLines);
      const eols = oEols.slice();
      pushAll(eols, tEols);
      return { lines, eols };
    }
    case 'both-incoming-first': {
      const lines = block.theirsLines.slice();
      pushAll(lines, block.oursLines);
      const eols = tEols.slice();
      pushAll(eols, oEols);
      return { lines, eols };
    }
    case 'manual': {
      const mLines = (decision?.manualLines ?? []).slice();
      const mEols: ConflictLineEol[] = [];
      for (let i = 0; i < mLines.length; i++) mEols.push(decision?.manualEols?.[i] ?? defaultEol);
      return { lines: mLines, eols: mEols };
    }
    case 'unresolved':
    default: {
      const lines: string[] = [`${'<'.repeat(sz)} ${block.oursLabel}`];
      pushAll(lines, block.oursLines);
      lines.push('='.repeat(sz));
      pushAll(lines, block.theirsLines);
      lines.push(`${'>'.repeat(sz)} ${block.theirsLabel}`);
      const eols: ConflictLineEol[] = [defaultEol];
      pushAll(eols, oEols);
      eols.push(defaultEol);
      pushAll(eols, tEols);
      eols.push(defaultEol);
      return { lines, eols };
    }
  }
}

export function resolveBlockLines(block: ConflictBlockSegment, decision?: ConflictBlockDecision): string[] {
  return resolveBlockLinesAndEols(block, decision, '\n').lines;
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
): { text: string; lines: string[]; eols: ConflictLineEol[]; ranges: ComposedSegmentRange[] } {
  const defaultEol = doc.eol ?? '\n';
  const lines: string[] = [];
  const lineEols: ConflictLineEol[] = [];
  const ranges: ComposedSegmentRange[] = [];

  for (let i = 0; i < doc.segments.length; i++) {
    const seg = doc.segments[i]!;
    const startLine = lines.length;
    if (seg.kind === 'clean') {
      pushAll(lines, seg.lines);
      for (let k = 0; k < seg.lines.length; k++) {
        lineEols.push(seg.eols?.[k] ?? defaultEol);
      }
      ranges.push({ segmentIndex: i, kind: 'clean', startLine, endLine: lines.length });
    } else {
      const resolved = resolveBlockLinesAndEols(seg, decisions[seg.index], defaultEol);
      pushAll(lines, resolved.lines);
      pushAll(lineEols, resolved.eols);
      ranges.push({ segmentIndex: i, kind: 'conflict', conflictIndex: seg.index, startLine, endLine: lines.length });
    }
  }

  let effectiveTrailingNewline = doc.trailingNewline;
  const lastSeg = doc.segments.at(-1);
  if (lastSeg?.kind === 'conflict') {
    const lastChoice = decisions[lastSeg.index]?.choice ?? 'unresolved';
    if (lastChoice === 'current' || lastChoice === 'both-incoming-first') {
      effectiveTrailingNewline = doc.oursTrailingNewline ?? doc.trailingNewline;
    } else if (lastChoice === 'incoming' || lastChoice === 'both-current-first') {
      effectiveTrailingNewline = doc.theirsTrailingNewline ?? doc.trailingNewline;
    }
  }

  const chunks: string[] = [];
  if (lines.length > 0) {
    for (let k = 0; k < lines.length; k++) {
      chunks.push(lines[k]!);
      if (k < lines.length - 1 || effectiveTrailingNewline) {
        chunks.push(lineEols[k] ?? defaultEol);
      }
    }
  }
  return { text: chunks.join(''), lines, eols: lineEols, ranges };
}

/** GIT-R27: synthesizes the merged file content from current per-block choices and manual edits. */
export function composeConflictResult(
  doc: GitConflictDocument,
  decisions: Readonly<Record<number, ConflictBlockDecision>>,
): string {
  return composeConflictResultWithRanges(doc, decisions).text;
}

function preserveLineEols(
  oldLines: readonly string[],
  oldEols: readonly ConflictLineEol[],
  newLines: readonly string[],
  fallbackEol: ConflictLineEol,
): ConflictLineEol[] {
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

  const out: ConflictLineEol[] = [];
  for (let i = 0; i < prefix; i++) {
    out.push(oldEols[i] ?? fallbackEol);
  }

  const oldMidStart = prefix;
  const oldMidEnd = oldLines.length - suffix;
  const newMidStart = prefix;
  const newMidEnd = newLines.length - suffix;
  const oldMid = oldLines.slice(oldMidStart, oldMidEnd);
  const newMid = newLines.slice(newMidStart, newMidEnd);

  if (newMid.length > 0) {
    // #10: Bounded-edit-distance Myers `diffArrays` runs in O((N + M) * D), so even large files (> 2,400 lines)
    // with small/moderate paste edits align in < 5ms without discarding middle CRLF line endings!
    const parts =
      oldMid.length > 0 && oldMid.length + newMid.length <= 200_000
        ? diffArrays(oldMid, newMid, { maxEditLength: 2000 })
        : undefined;
    if (parts) {
      let oldCursor = oldMidStart;
      let prevRemovedEols: ConflictLineEol[] | null = null;
      for (const part of parts) {
        if (part.removed) {
          prevRemovedEols = [];
          for (let k = 0; k < part.value.length; k++) {
            prevRemovedEols.push(oldEols[oldCursor + k] ?? fallbackEol);
          }
          oldCursor += part.value.length;
        } else if (part.added) {
          const allRemovedCrlf =
            prevRemovedEols !== null &&
            prevRemovedEols.length > 0 &&
            prevRemovedEols.every((e) => e === '\r\n');
          const hunkDefault: ConflictLineEol = allRemovedCrlf ? '\r\n' : fallbackEol;
          for (let k = 0; k < part.value.length; k++) {
            out.push(hunkDefault);
          }
          prevRemovedEols = null;
        } else {
          for (let k = 0; k < part.value.length; k++) {
            out.push(oldEols[oldCursor + k] ?? fallbackEol);
          }
          oldCursor += part.value.length;
          prevRemovedEols = null;
        }
      }
    } else if (oldMid.length > 0) {
      // Linear O(N) unique-line anchor fallback when edit distance > 2,000
      const oldCounts = new Map<string, number>();
      const oldIdxMap = new Map<string, number>();
      for (let k = 0; k < oldMid.length; k++) {
        const ln = oldMid[k]!;
        oldCounts.set(ln, (oldCounts.get(ln) ?? 0) + 1);
        oldIdxMap.set(ln, k);
      }
      const newCounts = new Map<string, number>();
      for (let k = 0; k < newMid.length; k++) {
        const ln = newMid[k]!;
        newCounts.set(ln, (newCounts.get(ln) ?? 0) + 1);
      }
      let minOldIdx = 0;
      for (let k = 0; k < newMid.length; k++) {
        const ln = newMid[k]!;
        const oi = oldIdxMap.get(ln);
        if (oi !== undefined && oi >= minOldIdx && oldCounts.get(ln) === 1 && newCounts.get(ln) === 1) {
          out.push(oldEols[oldMidStart + oi] ?? fallbackEol);
          minOldIdx = oi + 1;
        } else {
          out.push(fallbackEol);
        }
      }
    } else {
      for (let k = 0; k < newMid.length; k++) {
        out.push(fallbackEol);
      }
    }
  }

  for (let s = 0; s < suffix; s++) {
    out.push(oldEols[oldLines.length - suffix + s] ?? fallbackEol);
  }
  return out;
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
  const nextSplit = splitConflictLines(editedText, doc.eol);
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
    const manualEols = preserveLineEols(
      oldLines.slice(containingConflict.startLine, containingConflict.endLine),
      prev.eols.slice(containingConflict.startLine, containingConflict.endLine),
      manualLines,
      doc.eol,
    );
    return {
      doc: { ...doc, trailingNewline: nextSplit.trailingNewline },
      decisions: {
        ...decisions,
        [containingConflict.conflictIndex]: { choice: 'manual', manualLines, manualEols },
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
    const updatedCleanEols = preserveLineEols(
      oldLines.slice(containingClean.startLine, containingClean.endLine),
      prev.eols.slice(containingClean.startLine, containingClean.endLine),
      updatedCleanLines,
      doc.eol,
    );
    const nextSegments = doc.segments.map((seg, idx) =>
      idx === containingClean.segmentIndex && seg.kind === 'clean'
        ? { ...seg, lines: updatedCleanLines, eols: updatedCleanEols }
        : seg,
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

  const oldSpanStart = prev.ranges[firstRangeIdx]?.startLine ?? 0;
  const oldSpanEnd = prev.ranges[lastRangeIdx]?.endLine ?? oldLines.length;
  const spanEndLine = oldSpanEnd + lineDelta;
  const replacementLines = newLines.slice(oldSpanStart, spanEndLine);
  const replacementEols = preserveLineEols(
    oldLines.slice(oldSpanStart, oldSpanEnd),
    prev.eols.slice(oldSpanStart, oldSpanEnd),
    replacementLines,
    doc.eol,
  );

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
        nextSegments.push({ ...seg, lines: [], eols: [] });
      } else if (!assigned && seg.index === primaryConflictIdx) {
        assigned = true;
        nextDecisions[seg.index] = { choice: 'manual', manualLines: replacementLines, manualEols: replacementEols };
        nextSegments.push(seg);
      } else {
        nextDecisions[seg.index] = { choice: 'manual', manualLines: [], manualEols: [] };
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

const OPEN_OR_CLOSE_7_RE = /^(?:<{7}|>{7})(?:[ \t]|$)/m;
const CUSTOM_OPEN_MARKER_RE = /^<{4,}(?:[ \t]|$)/m;
const CUSTOM_CLOSE_MARKER_RE = /^>{4,}(?:[ \t]|$)/m;

export function hasConflictMarkers(text: string): boolean {
  if (OPEN_OR_CLOSE_7_RE.test(text)) return true;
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

interface LineEditSpan {
  bStart: number;
  bEnd: number;
  lines: string[];
}

function splitLinesWithEndings(text: string): string[] {
  if (text.length === 0) return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

function areLineSlicesEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function computeCompactedLineEdits(baseLines: readonly string[], sideLines: readonly string[]): LineEditSpan[] | null {
  const parts = diffArrays(baseLines as string[], sideLines as string[], { maxEditLength: 4000 });
  if (!parts) return null;

  const keptBaseToSide = new Int32Array(baseLines.length).fill(-1);
  const keptSideToBase = new Int32Array(sideLines.length).fill(-1);
  let bIdx = 0;
  let sIdx = 0;
  for (const part of parts) {
    const count = part.count ?? part.value.length;
    if (!part.added && !part.removed) {
      for (let k = 0; k < count; k++) {
        keptBaseToSide[bIdx + k] = sIdx + k;
        keptSideToBase[sIdx + k] = bIdx + k;
      }
      bIdx += count;
      sIdx += count;
    } else if (part.removed) {
      bIdx += count;
    } else if (part.added) {
      sIdx += count;
    }
  }

  // Canonicalize ambiguous deleted runs (`xdl_change_compact` on base)
  let rEnd = baseLines.length;
  while (rEnd > 0) {
    if (keptBaseToSide[rEnd - 1]! >= 0) {
      rEnd--;
      continue;
    }
    let rStart = rEnd - 1;
    while (rStart > 0 && keptBaseToSide[rStart - 1]! < 0) rStart--;
    while (rStart > 0 && keptBaseToSide[rStart - 1]! >= 0 && baseLines[rStart - 1] === baseLines[rEnd - 1]) {
      const movedSide = keptBaseToSide[rStart - 1]!;
      keptBaseToSide[rEnd - 1] = movedSide;
      keptBaseToSide[rStart - 1] = -1;
      keptSideToBase[movedSide] = rEnd - 1;
      rEnd--;
      rStart--;
      while (rStart > 0 && keptBaseToSide[rStart - 1]! < 0) rStart--;
    }
    rEnd = rStart;
  }

  // Canonicalize ambiguous inserted runs (`xdl_change_compact` on side)
  let aEnd = sideLines.length;
  while (aEnd > 0) {
    if (keptSideToBase[aEnd - 1]! >= 0) {
      aEnd--;
      continue;
    }
    let aStart = aEnd - 1;
    while (aStart > 0 && keptSideToBase[aStart - 1]! < 0) aStart--;
    while (aStart > 0 && keptSideToBase[aStart - 1]! >= 0 && sideLines[aStart - 1] === sideLines[aEnd - 1]) {
      const movedBase = keptSideToBase[aStart - 1]!;
      keptSideToBase[aEnd - 1] = movedBase;
      keptSideToBase[aStart - 1] = -1;
      keptBaseToSide[movedBase] = aEnd - 1;
      aEnd--;
      aStart--;
      while (aStart > 0 && keptSideToBase[aStart - 1]! < 0) aStart--;
    }
    aEnd = aStart;
  }

  const edits: LineEditSpan[] = [];
  let prevB = 0;
  let prevS = 0;
  for (let b = 0; b <= baseLines.length; b++) {
    const matchedS = b === baseLines.length ? sideLines.length : keptBaseToSide[b]!;
    if (matchedS < 0) continue;
    if (b > prevB || matchedS > prevS) {
      edits.push({ bStart: prevB, bEnd: b, lines: sideLines.slice(prevS, matchedS) });
    }
    prevB = b + 1;
    prevS = matchedS + 1;
  }
  return edits;
}

function materializeSpanSlice(
  baseLines: readonly string[],
  spanStart: number,
  spanEnd: number,
  cluster: readonly LineEditSpan[],
): string[] {
  if (cluster.length === 0) return baseLines.slice(spanStart, spanEnd);
  const out: string[] = [];
  let cur = spanStart;
  for (const edit of cluster) {
    if (edit.bStart > cur) {
      for (let i = cur; i < edit.bStart; i++) out.push(baseLines[i]!);
    }
    for (const line of edit.lines) out.push(line);
    cur = edit.bEnd;
  }
  if (cur < spanEnd) {
    for (let i = cur; i < spanEnd; i++) out.push(baseLines[i]!);
  }
  return out;
}

/**
 * GIT-R38: Evaluates whether all changes in `stashText` (relative to `baseText`) are already present in `currentText`,
 * ignoring unrelated edits made elsewhere in `currentText`, and synthesizes `effectiveText` for remaining-diff inspection.
 */
export function evaluateThreeWayStashText(
  baseText: string,
  currentText: string,
  stashText: string,
): { state: GitStashFileSync; effectiveText: string } {
  if (currentText === stashText || stashText === baseText) {
    return { state: 'synced', effectiveText: currentText };
  }
  if (currentText === baseText) {
    return { state: 'pending', effectiveText: stashText };
  }

  const baseLines = splitLinesWithEndings(baseText);
  const curLines = splitLinesWithEndings(currentText);
  const stashLines = splitLinesWithEndings(stashText);

  const curEdits = computeCompactedLineEdits(baseLines, curLines);
  const stashEdits = computeCompactedLineEdits(baseLines, stashLines);
  if (!curEdits || !stashEdits) {
    return { state: 'conflict', effectiveText: stashText };
  }

  const effectiveLines: string[] = [];
  let hasPending = false;
  let hasConflict = false;
  let pos = 0;
  let ci = 0;
  let ti = 0;

  while (ci < curEdits.length || ti < stashEdits.length) {
    const nextC = curEdits[ci]?.bStart ?? Number.POSITIVE_INFINITY;
    const nextT = stashEdits[ti]?.bStart ?? Number.POSITIVE_INFINITY;
    const spanStart = Math.min(nextC, nextT);
    for (let i = pos; i < spanStart; i++) effectiveLines.push(baseLines[i]!);

    let spanEnd = spanStart;
    const curCluster: LineEditSpan[] = [];
    const stashCluster: LineEditSpan[] = [];

    // Seed with whichever edit(s) begin at `spanStart`, then absorb overlapping edits (or pure insertions at the active boundary).
    let progressed = true;
    while (progressed) {
      progressed = false;
      while (
        ci < curEdits.length &&
        (curEdits[ci]!.bStart < spanEnd ||
          (curEdits[ci]!.bStart === spanEnd &&
            (spanEnd === spanStart || curEdits[ci]!.bEnd === spanEnd)))
      ) {
        const e = curEdits[ci++]!;
        curCluster.push(e);
        if (e.bEnd > spanEnd) spanEnd = e.bEnd;
        progressed = true;
      }
      while (
        ti < stashEdits.length &&
        (stashEdits[ti]!.bStart < spanEnd ||
          (stashEdits[ti]!.bStart === spanEnd &&
            (spanEnd === spanStart || stashEdits[ti]!.bEnd === spanEnd)))
      ) {
        const e = stashEdits[ti++]!;
        stashCluster.push(e);
        if (e.bEnd > spanEnd) spanEnd = e.bEnd;
        progressed = true;
      }
    }

    const curSlice = materializeSpanSlice(baseLines, spanStart, spanEnd, curCluster);
    const stashSlice = materializeSpanSlice(baseLines, spanStart, spanEnd, stashCluster);

    if (stashCluster.length === 0) {
      for (const l of curSlice) effectiveLines.push(l);
    } else if (curCluster.length === 0) {
      hasPending = true;
      for (const l of stashSlice) effectiveLines.push(l);
    } else if (areLineSlicesEqual(curSlice, stashSlice)) {
      for (const l of curSlice) effectiveLines.push(l);
    } else {
      // Evaluate whether `cur` absorbed `stash`'s exact edit on `[tMin, tMax)` (including removing replaced base lines)
      // while independently modifying adjacent base lines in `[spanStart, tMin)` and/or `[tMax, spanEnd)`.
      const tMin = stashCluster[0]!.bStart;
      const tMax = stashCluster[stashCluster.length - 1]!.bEnd;
      const leadUntouched = tMin - spanStart;
      const trailUntouched = spanEnd - tMax;
      const stashCore = stashSlice.slice(leadUntouched, stashSlice.length - trailUntouched);
      const coreStart = leadUntouched;
      const coreEnd = leadUntouched + stashCore.length;
      const coreLineSet = new Set(stashCore);
      const removedOnlySet = new Set(
        baseLines.slice(tMin, tMax).filter((line) => !coreLineSet.has(line)),
      );

      // Every base line replaced by `stash` in `[tMin, tMax)` must also be covered by `curCluster` (never left untouched).
      let allReplacedBaseCovered = true;
      for (let b = tMin; b < tMax; b++) {
        if (!curCluster.some((ce) => ce.bStart <= b && b < ce.bEnd)) {
          allReplacedBaseCovered = false;
          break;
        }
      }

      const sToCEdits =
        stashCluster.length === 1 && allReplacedBaseCovered && (leadUntouched > 0 || trailUntouched > 0)
          ? computeCompactedLineEdits(stashSlice, curSlice)
          : null;

      const absorbedAdjacent =
        sToCEdits !== null &&
        sToCEdits.length > 0 &&
        sToCEdits.every((se) => {
          if (se.lines.some((line) => removedOnlySet.has(line))) return false;
          const inLead =
            leadUntouched > 0 &&
            se.bEnd <= coreStart &&
            (se.bStart < se.bEnd || se.bEnd < coreStart);
          const inTrail =
            trailUntouched > 0 &&
            se.bStart >= coreEnd &&
            (se.bStart < se.bEnd || se.bStart > coreEnd);
          return inLead || inTrail;
        });

      if (absorbedAdjacent) {
        for (const l of curSlice) effectiveLines.push(l);
      } else {
        hasConflict = true;
        const baseTouchedCount = tMax - tMin;
        const canSplitNeighbors =
          stashCluster.length === 1 &&
          (leadUntouched > 0 || trailUntouched > 0) &&
          (baseTouchedCount > 0
            ? curSlice.length >= leadUntouched + 1 + trailUntouched ||
              curSlice.length === leadUntouched + trailUntouched
            : curSlice.length === leadUntouched + trailUntouched);
        if (canSplitNeighbors) {
          for (const l of curSlice.slice(0, leadUntouched)) effectiveLines.push(l);
          for (const l of stashCore) effectiveLines.push(l);
          if (trailUntouched > 0) {
            for (const l of curSlice.slice(curSlice.length - trailUntouched)) effectiveLines.push(l);
          }
        } else {
          for (const l of stashSlice) effectiveLines.push(l);
        }
      }
    }
    pos = spanEnd;
  }

  for (let i = pos; i < baseLines.length; i++) effectiveLines.push(baseLines[i]!);

  return {
    state: hasConflict ? 'conflict' : hasPending ? 'pending' : 'synced',
    effectiveText: effectiveLines.join(''),
  };
}
