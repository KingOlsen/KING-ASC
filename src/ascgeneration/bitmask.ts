/**
 * Bitmask decoder & encoder for aSc TimeTables / EduPage schedule masks.
 *
 * In aSc TimeTables:
 * - Card `days` is typically a binary string like "10000" (Monday), "01010" (Tue + Thu), or "11111" (Mon–Fri).
 * - Card `weeks` and `terms` follow the same positional binary bitmask convention ("11", "10", "01", etc.).
 * - Some older/alternative payloads pass array indices like [0, 2] or numeric bitfields.
 */

export interface DecodedBitmask {
  raw: string;
  normalizedMask: string;
  activeIndices: number[];
  bitLength: number;
}

/**
 * Normalizes a string bitmask, numeric array, or bitfield integer into an array of 0-based active indices.
 */
export function decodeBitmask(
  input: string | number[] | number | undefined | null,
  expectedLength = 5
): DecodedBitmask {
  if (input === undefined || input === null || input === '') {
    const emptyMask = '0'.repeat(expectedLength);
    return {
      raw: '',
      normalizedMask: emptyMask,
      activeIndices: [],
      bitLength: expectedLength,
    };
  }

  if (Array.isArray(input)) {
    const maxIdx = input.reduce((acc, v) => Math.max(acc, Number(v) || 0), expectedLength - 1);
    const len = Math.max(expectedLength, maxIdx + 1);
    const bits = Array.from({ length: len }, () => '0');
    const activeIndices: number[] = [];

    for (const rawVal of input) {
      const idx = Number(rawVal);
      if (Number.isInteger(idx) && idx >= 0 && idx < len) {
        bits[idx] = '1';
        if (!activeIndices.includes(idx)) {
          activeIndices.push(idx);
        }
      }
    }
    activeIndices.sort((a, b) => a - b);

    return {
      raw: JSON.stringify(input),
      normalizedMask: bits.join(''),
      activeIndices,
      bitLength: len,
    };
  }

  if (typeof input === 'number') {
    const activeIndices: number[] = [];
    const bits: string[] = [];
    for (let i = 0; i < expectedLength; i++) {
      const isSet = (input & (1 << i)) !== 0;
      bits.push(isSet ? '1' : '0');
      if (isSet) activeIndices.push(i);
    }
    return {
      raw: String(input),
      normalizedMask: bits.join(''),
      activeIndices,
      bitLength: expectedLength,
    };
  }

  const trimmed = String(input).trim();

  // Check if binary string (e.g. "10100")
  if (/^[01]+$/.test(trimmed)) {
    const activeIndices: number[] = [];
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === '1') {
        activeIndices.push(i);
      }
    }
    return {
      raw: trimmed,
      normalizedMask: trimmed,
      activeIndices,
      bitLength: trimmed.length,
    };
  }

  // Fallback for comma-separated 1-based or 0-based indices
  const parts = trimmed
    .split(/[,\s]+/)
    .map((p) => Number(p))
    .filter((n) => Number.isInteger(n) && n >= 0);

  return decodeBitmask(parts, expectedLength);
}

/**
 * Encodes 0-based active indices into an aSc binary mask string (e.g. [0, 2] -> "10100").
 */
export function encodeBitmask(indices: number[], bitLength = 5): string {
  const maxIdx = indices.reduce((acc, idx) => Math.max(acc, idx), -1);
  const len = Math.max(bitLength, maxIdx + 1);
  const chars = Array.from({ length: len }, () => '0');
  for (const idx of indices) {
    if (idx >= 0 && idx < len) {
      chars[idx] = '1';
    }
  }
  return chars.join('');
}

/**
 * Checks whether two binary masks overlap on at least one bit position.
 * If either mask is empty (e.g. no week restriction specified), treats them as overlapping.
 */
export function masksOverlap(maskA: string, maskB: string): boolean {
  if (!maskA || !maskB) return true;
  const len = Math.max(maskA.length, maskB.length);
  for (let i = 0; i < len; i++) {
    const a = maskA[i] ?? '0';
    const b = maskB[i] ?? '0';
    if (a === '1' && b === '1') {
      return true;
    }
  }
  return false;
}

/**
 * Formats a mask into human-readable labels given a lookup array.
 */
export function formatMaskLabels(
  mask: string | number[] | number | undefined,
  labels: string[],
  fallbackPrefix = 'Slot'
): { indices: number[]; names: string[]; normalizedMask: string } {
  const decoded = decodeBitmask(mask, Math.max(labels.length, 1));
  const names = decoded.activeIndices.map((idx) => labels[idx] ?? `${fallbackPrefix} ${idx + 1}`);
  return {
    indices: decoded.activeIndices,
    names,
    normalizedMask: decoded.normalizedMask,
  };
}
