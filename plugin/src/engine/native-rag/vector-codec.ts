/**
 * Compact vector storage for the native RAG index. Vectors are kept as IEEE
 * float16 bit patterns (Uint16Array): half the memory of float32 and far less
 * than JS number arrays, with precision well beyond what cosine ranking of
 * normalized embeddings needs. Scoring reads them through a 65,536-entry
 * lookup table, so no per-query conversion pass is needed.
 */

const scratch = new Float32Array(1);
const scratchBits = new Uint32Array(scratch.buffer);

/** Float16 bit pattern of a number, rounded to nearest even. */
export function float16Bits(value: number): number {
  scratch[0] = value;
  const bits = scratchBits[0]!;
  const sign = (bits >>> 16) & 0x8000;
  const exponent = (bits >>> 23) & 0xff;
  let mantissa = bits & 0x7fffff;
  if (exponent === 0xff) return sign | 0x7c00 | (mantissa === 0 ? 0 : 0x200);
  let halfExponent = exponent - 127 + 15;
  if (halfExponent >= 0x1f) return sign | 0x7c00;
  if (halfExponent <= 0) {
    if (halfExponent < -10) return sign;
    mantissa = (mantissa | 0x800000) >>> (1 - halfExponent);
    // Round to nearest even on the 13 dropped bits.
    const roundBit = 0x1000;
    if ((mantissa & roundBit) !== 0 && ((mantissa & (roundBit - 1)) !== 0 || (mantissa & 0x2000) !== 0)) mantissa += 0x2000;
    return sign | (mantissa >>> 13);
  }
  const roundBit = 0x1000;
  if ((mantissa & roundBit) !== 0 && ((mantissa & (roundBit - 1)) !== 0 || (mantissa & 0x2000) !== 0)) {
    mantissa += 0x2000;
    if ((mantissa & 0x800000) !== 0) {
      mantissa = 0;
      halfExponent += 1;
      if (halfExponent >= 0x1f) return sign | 0x7c00;
    }
  }
  return sign | (halfExponent << 10) | (mantissa >>> 13);
}

/** The number a float16 bit pattern stands for. */
export function float16Value(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : Number.NaN;
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

let lookup: Float32Array | null = null;

/** Every float16 bit pattern decoded once (256 KiB). */
export function float16Lookup(): Float32Array {
  if (!lookup) {
    lookup = new Float32Array(0x10000);
    for (let bits = 0; bits < 0x10000; bits += 1) lookup[bits] = float16Value(bits);
  }
  return lookup;
}

export function toFloat16(vector: readonly number[] | Float32Array): Uint16Array {
  const output = new Uint16Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) output[index] = float16Bits(vector[index]!);
  return output;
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
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, Math.min(index + 0x8000, bytes.length)));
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
  for (const bits of vector) if (((bits >>> 10) & 0x1f) === 0x1f) return null;
  return vector;
}

/** Dot product of a stored float16 vector with a float32 query vector. */
export function dotFloat16(vector: Uint16Array, query: Float32Array, table = float16Lookup()): number {
  if (vector.length !== query.length) return Number.NEGATIVE_INFINITY;
  let score = 0;
  for (let index = 0; index < vector.length; index += 1) score += table[vector[index]!]! * query[index]!;
  return score;
}
