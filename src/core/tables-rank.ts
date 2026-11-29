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
  let right = rightRaw ? stripTrailingZeros(rightRaw) : null;
  if (right !== null && left >= right) {
    // Fallback if caller passes degenerate bounds: append midpoint after left.
    right = null;
  }

  let prefix = '';
  for (let i = 0; i < 120; i++) {
    const ca = i < left.length ? digitIndex(left[i]) : 0;
    const cb = right !== null ? (i < right.length ? digitIndex(right[i]) : BASE) : BASE;

    if (ca === cb) {
      prefix += DIGITS[ca];
      continue;
    }
    if (ca + 1 < cb) {
      const mid = left === '' && right === null ? 16 : Math.floor((ca + cb) / 2);
      return prefix + DIGITS[mid]!;
    }
    prefix += DIGITS[ca];
    right = null;
  }
  return prefix + DIGITS[31]!;
}

/** Generates `count` compact, strictly ascending initial rank keys. */
export function initialRanks(count: number): string[] {
  const result: string[] = [];
  let prev: string | null = null;
  for (let i = 0; i < count; i++) {
    // Step smoothly through mid-alphabet digits before subdividing.
    const directDigit = 10 + i * 2;
    const next: string = directDigit < BASE - 2 ? DIGITS[directDigit]! : rankBetween(prev, null);
    result.push(next);
    prev = next;
  }
  return result;
}
