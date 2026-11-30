const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

function digitIndex(ch: string | undefined): number {
  if (!ch) return 0;
  const idx = DIGITS.indexOf(ch);
  return idx >= 0 ? idx : 0;
}

function stripTrailingZeros(rank: string): string {
  let end = rank.length;
  while (end > 0 && rank[end - 1] === DIGITS[0]) end--;
  return end > 0 ? rank.slice(0, end) : '';
}

/**
 * Computes a lexicographically strictly ordered key `m` such that `left < m < right`.
 * Invariant: returned keys never end with `'0'`, guaranteeing infinite subdivisibility.
 */
export function rankBetween(leftRaw: string | null, rightRaw: string | null): string {
  const left = leftRaw ? stripTrailingZeros(leftRaw) : '';
  const right = rightRaw ? stripTrailingZeros(rightRaw) : null;

  // Fast compact tail append (`right === null` or degenerate bounds): step last digit by +1 up to 'y', then extend by 1 char.
  if (right === null || left >= right) {
    if (!left) return DIGITS[10]!;
    const lastIdx = digitIndex(left[left.length - 1]);
    if (lastIdx < BASE - 2) {
      return left.slice(0, -1) + DIGITS[lastIdx + 1]!;
    }
    return left + DIGITS[1]!;
  }

  let prefix = '';
  let upper: string | null = right;
  const maxSteps = Math.max(left.length, right.length) + 4;
  for (let i = 0; i < maxSteps; i++) {
    const ca = i < left.length ? digitIndex(left[i]) : 0;
    const cb = upper !== null ? (i < upper.length ? digitIndex(upper[i]) : BASE) : BASE;

    if (ca === cb) {
      prefix += DIGITS[ca];
      continue;
    }
    if (ca + 1 < cb) {
      const mid = Math.floor((ca + cb) / 2);
      return prefix + DIGITS[mid]!;
    }
    prefix += DIGITS[ca];
    upper = null;
  }
  return prefix + DIGITS[31]!;
}

/** Generates `count` compact, strictly ascending initial rank keys. */
export function initialRanks(count: number): string[] {
  const result: string[] = [];
  let prev: string | null = null;
  for (let i = 0; i < count; i++) {
    const next = rankBetween(prev, null);
    result.push(next);
    prev = next;
  }
  return result;
}
