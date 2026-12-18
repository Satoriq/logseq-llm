/**
 * Compact vector storage for the native RAG index. Vectors are kept as IEEE
 * float16 bit patterns (Uint16Array): half the memory of float32 and far less
 * than JS number arrays, with precision well beyond what cosine ranking of
 * normalized embeddings needs. Scoring reads them through a 65,536-entry
 * lookup table, so no per-query conversion pass is needed.
 */

/** Where each part sits in a float32 bit pattern. */
const FLOAT32_EXPONENT_SHIFT = 23;
const FLOAT32_EXPONENT_MASK = 0xff;
const FLOAT32_MANTISSA_MASK = 0x7fffff;
const FLOAT32_EXPONENT_BIAS = 127;
/** The leading 1 that a normal float32 leaves out; also where a rounding carry lands. */
const FLOAT32_IMPLICIT_BIT = 0x800000;
/** Where each part sits in a float16 bit pattern. */
const FLOAT16_SIGN_BIT = 0x8000;
const FLOAT16_EXPONENT_SHIFT = 10;
const FLOAT16_EXPONENT_MASK = 0x1f;
const FLOAT16_FRACTION_MASK = 0x3ff;
const FLOAT16_FRACTION_STEPS = 1_024;
const FLOAT16_EXPONENT_BIAS = 15;
const FLOAT16_INFINITY = 0x7c00;
const FLOAT16_QUIET_NAN_BIT = 0x200;
const FLOAT16_SMALLEST_EXPONENT = -24;
const FLOAT16_PATTERN_COUNT = 0x10000;
/** Converting from float32 to float16. */
const SIGN_SHIFT = 16;
const DROPPED_MANTISSA_BITS = 13;
const ROUND_BIT = 0x1000;
const LOWEST_KEPT_BIT = 0x2000;
/** Below this the value rounds to zero. */
const MIN_HALF_EXPONENT = -10;
/** String.fromCharCode takes its bytes as arguments, so long vectors go in pieces. */
const BASE64_CHUNK_BYTES = 0x8000;

/** True when dropping the low bits has to round up, to nearest even. */
function roundsUp(mantissa: number): boolean {
  if ((mantissa & ROUND_BIT) === 0) return false;

  return (mantissa & (ROUND_BIT - 1)) !== 0 || (mantissa & LOWEST_KEPT_BIT) !== 0;
}

const scratch = new DataView(new ArrayBuffer(Float32Array.BYTES_PER_ELEMENT));

/** Float16 bit pattern of a number, rounded to nearest even. */
export function float16Bits(value: number): number {
  scratch.setFloat32(0, value);
  const bits = scratch.getUint32(0);
  const sign = (bits >>> SIGN_SHIFT) & FLOAT16_SIGN_BIT;
  const exponent = (bits >>> FLOAT32_EXPONENT_SHIFT) & FLOAT32_EXPONENT_MASK;
  let mantissa = bits & FLOAT32_MANTISSA_MASK;
  if (exponent === FLOAT32_EXPONENT_MASK) return sign | FLOAT16_INFINITY | (mantissa === 0 ? 0 : FLOAT16_QUIET_NAN_BIT);

  let halfExponent = exponent - FLOAT32_EXPONENT_BIAS + FLOAT16_EXPONENT_BIAS;
  if (halfExponent >= FLOAT16_EXPONENT_MASK) return sign | FLOAT16_INFINITY;

  if (halfExponent <= 0) {
    if (halfExponent < MIN_HALF_EXPONENT) return sign;

    mantissa = (mantissa | FLOAT32_IMPLICIT_BIT) >>> (1 - halfExponent);
    if (roundsUp(mantissa)) mantissa += LOWEST_KEPT_BIT;

    return sign | (mantissa >>> DROPPED_MANTISSA_BITS);
  }

  if (roundsUp(mantissa)) {
    mantissa += LOWEST_KEPT_BIT;

    if ((mantissa & FLOAT32_IMPLICIT_BIT) !== 0) {
      mantissa = 0;
      halfExponent += 1;
      if (halfExponent >= FLOAT16_EXPONENT_MASK) return sign | FLOAT16_INFINITY;
    }
  }

  return sign | (halfExponent << FLOAT16_EXPONENT_SHIFT) | (mantissa >>> DROPPED_MANTISSA_BITS);
}

/** The number a float16 bit pattern stands for. */
export function float16Value(bits: number): number {
  const sign = (bits & FLOAT16_SIGN_BIT) !== 0 ? -1 : 1;
  const exponent = (bits >>> FLOAT16_EXPONENT_SHIFT) & FLOAT16_EXPONENT_MASK;
  const fraction = bits & FLOAT16_FRACTION_MASK;
  if (exponent === 0) return sign * fraction * 2 ** FLOAT16_SMALLEST_EXPONENT;
  if (exponent === FLOAT16_EXPONENT_MASK) return fraction === 0 ? sign * Infinity : Number.NaN;

  return sign * (1 + fraction / FLOAT16_FRACTION_STEPS) * 2 ** (exponent - FLOAT16_EXPONENT_BIAS);
}

let lookup: Float32Array | null = null;

/** Every float16 bit pattern decoded once (256 KiB). */
export function float16Lookup(): Float32Array {
  if (!lookup) {
    lookup = new Float32Array(FLOAT16_PATTERN_COUNT);
    for (let bits = 0; bits < FLOAT16_PATTERN_COUNT; bits += 1) lookup[bits] = float16Value(bits);
  }

  return lookup;
}

export function toFloat16(vector: readonly number[] | Float32Array): Uint16Array {
  return Uint16Array.from(vector, (value) => float16Bits(value));
}

/** Typed arrays use the platform's byte order; the stored format is little-endian. */
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function assertLittleEndian(): void {
  if (!LITTLE_ENDIAN) throw new Error('Native RAG vectors require a little-endian platform.');
}

export function encodeFloat16Base64(vector: Uint16Array): string {
  assertLittleEndian();
  const bytes = new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
  let binary = '';

  for (let index = 0; index < bytes.length; index += BASE64_CHUNK_BYTES) {
    binary += String.fromCharCode(...bytes.subarray(index, Math.min(index + BASE64_CHUNK_BYTES, bytes.length)));
  }

  return btoa(binary);
}

/** Null for anything that is not exactly `dimensions` finite float16 values. */
export function decodeFloat16Base64(value: unknown, dimensions: number): Uint16Array | null {
  assertLittleEndian();
  if (typeof value !== 'string' || !Number.isSafeInteger(dimensions) || dimensions < 1) return null;

  let binary: string;

  try {
    binary = atob(value);
  } catch {
    return null;
  }

  if (binary.length !== dimensions * 2) return null;

  const vector = new Uint16Array(dimensions);
  const bytes = new Uint8Array(vector.buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);

  for (const bits of vector) {
    if (((bits >>> FLOAT16_EXPONENT_SHIFT) & FLOAT16_EXPONENT_MASK) === FLOAT16_EXPONENT_MASK) return null;
  }

  return vector;
}

/** Dot product of a stored float16 vector with a float32 query vector. */
export function dotFloat16(vector: Uint16Array, query: Float32Array, table = float16Lookup()): number {
  if (vector.length !== query.length) return Number.NEGATIVE_INFINITY;

  let score = 0;

  // Both lengths match and the table covers every 16-bit pattern. Search runs this for every stored value, so the
  // casts stand in for checks that could never fail.
  for (let index = 0; index < vector.length; index += 1) {
    score += (table[vector[index] as number] as number) * (query[index] as number);
  }

  return score;
}
