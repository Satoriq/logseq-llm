import { validateLocalModelArtifact } from './model-manifest.ts';
import type { LocalModelArtifact } from './model-manifest.ts';
import { bytesToHex } from '../../../../core/src/shared/hex.ts';
import {
  BLOCK_BYTES,
  BYTES_PER_WORD,
  DIGEST_BYTES,
  FIRST_BYTE_SHIFT,
  INITIAL_STATE,
  LARGE_SIGMA_0_ROTATE_A,
  LARGE_SIGMA_0_ROTATE_B,
  LARGE_SIGMA_0_ROTATE_C,
  LARGE_SIGMA_1_ROTATE_A,
  LARGE_SIGMA_1_ROTATE_B,
  LARGE_SIGMA_1_ROTATE_C,
  LENGTH_FIELD_BYTES,
  MESSAGE_WORDS,
  ROUND_CONSTANTS,
  SCHEDULE_MIDDLE_OFFSET,
  SCHEDULE_SIGMA_0_OFFSET,
  SECOND_BYTE_SHIFT,
  SMALL_SIGMA_0_ROTATE_A,
  SMALL_SIGMA_0_ROTATE_B,
  SMALL_SIGMA_0_SHIFT,
  SMALL_SIGMA_1_ROTATE_A,
  SMALL_SIGMA_1_ROTATE_B,
  SMALL_SIGMA_1_SHIFT,
  STATE_D_INDEX,
  STATE_E_INDEX,
  STATE_F_INDEX,
  STATE_G_INDEX,
  STATE_H_INDEX,
  THIRD_BYTE_SHIFT,
  WORD_BITS,
} from './sha256-constants.ts';

const BITS_PER_BYTE = 8n;
const LOW_BYTE_MASK = 0xffn;

/** A synchronous/async stream is deliberate: model files must never be buffered just to hash them. */
export type LocalArtifactChunks = Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

export type LocalArtifactVerification = {
  path: string;
  byteLength: number;
  sha256: string;
};

function rightRotate(value: number, amount: number): number {
  return (value >>> amount) | (value << (WORD_BITS - amount));
}

/*
 * Every index below is inside a block, the schedule or the state by construction, so these only state that to the
 * type checker. A run-time check here would slow down hashing of multi-gigabyte model files.
 */
function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] as number;
}

function wordAt(words: ArrayLike<number>, index: number): number {
  return words[index] as number;
}

/** The 64 words one block is compressed with: its own 16, then words derived from those. */
function messageSchedule(block: Uint8Array, offset: number): Uint32Array {
  const words = new Uint32Array(ROUND_CONSTANTS.length);

  for (let index = 0; index < MESSAGE_WORDS; index += 1) {
    const start = offset + index * BYTES_PER_WORD;
    words[index] =
      (byteAt(block, start) << FIRST_BYTE_SHIFT) |
      (byteAt(block, start + 1) << SECOND_BYTE_SHIFT) |
      (byteAt(block, start + 2) << THIRD_BYTE_SHIFT) |
      byteAt(block, start + BYTES_PER_WORD - 1);
  }

  for (let index = MESSAGE_WORDS; index < words.length; index += 1) {
    const a = wordAt(words, index - SCHEDULE_SIGMA_0_OFFSET);
    const b = wordAt(words, index - 2);
    const sigma0 =
      rightRotate(a, SMALL_SIGMA_0_ROTATE_A) ^ rightRotate(a, SMALL_SIGMA_0_ROTATE_B) ^ (a >>> SMALL_SIGMA_0_SHIFT);
    const sigma1 =
      rightRotate(b, SMALL_SIGMA_1_ROTATE_A) ^ rightRotate(b, SMALL_SIGMA_1_ROTATE_B) ^ (b >>> SMALL_SIGMA_1_SHIFT);
    words[index] =
      (wordAt(words, index - MESSAGE_WORDS) + sigma0 + wordAt(words, index - SCHEDULE_MIDDLE_OFFSET) + sigma1) >>> 0;
  }

  return words;
}

/**
 * Small incremental SHA-256 implementation for model integrity checks. The
 * Web Crypto API only digests a complete ArrayBuffer, which is not acceptable
 * for multi-gigabyte local model artifacts in an Electron renderer.
 */
export class StreamingSha256 {
  #state = new Uint32Array(INITIAL_STATE);
  #tail = new Uint8Array(BLOCK_BYTES);
  #tailLength = 0;
  #byteLength = 0;
  #digest: Uint8Array | null = null;

  update(chunk: Uint8Array): this {
    if (this.#digest) throw new Error('SHA-256 digest has already been finalized');
    if (!(chunk instanceof Uint8Array)) throw new TypeError('SHA-256 input must be a Uint8Array');

    if (chunk.byteLength > Number.MAX_SAFE_INTEGER - this.#byteLength) {
      throw new RangeError('SHA-256 input is too large');
    }

    this.#byteLength += chunk.byteLength;

    let offset = 0;

    if (this.#tailLength > 0) {
      const needed = BLOCK_BYTES - this.#tailLength;
      const copied = Math.min(needed, chunk.byteLength);
      this.#tail.set(chunk.subarray(0, copied), this.#tailLength);
      this.#tailLength += copied;
      offset = copied;

      if (this.#tailLength === BLOCK_BYTES) {
        this.#compress(this.#tail, 0);
        this.#tailLength = 0;
      }
    }

    while (offset + BLOCK_BYTES <= chunk.byteLength) {
      this.#compress(chunk, offset);
      offset += BLOCK_BYTES;
    }

    if (offset < chunk.byteLength) {
      this.#tail.set(chunk.subarray(offset), 0);
      this.#tailLength = chunk.byteLength - offset;
    }

    return this;
  }

  digest(): Uint8Array {
    if (this.#digest) return new Uint8Array(this.#digest);

    const roomForLength = BLOCK_BYTES - LENGTH_FIELD_BYTES;
    const finalBlock = new Uint8Array(this.#tailLength < roomForLength ? BLOCK_BYTES : BLOCK_BYTES * 2);
    finalBlock.set(this.#tail.subarray(0, this.#tailLength));
    finalBlock[this.#tailLength] = 0x80;
    let bitLength = BigInt(this.#byteLength) * BITS_PER_BYTE;

    for (let offset = 0; offset < LENGTH_FIELD_BYTES; offset += 1) {
      finalBlock[finalBlock.byteLength - 1 - offset] = Number(bitLength & LOW_BYTE_MASK);
      bitLength >>= BITS_PER_BYTE;
    }

    for (let offset = 0; offset < finalBlock.byteLength; offset += BLOCK_BYTES) this.#compress(finalBlock, offset);

    const digest = new Uint8Array(DIGEST_BYTES);

    for (let index = 0; index < this.#state.length; index += 1) {
      const value = wordAt(this.#state, index);
      const start = index * BYTES_PER_WORD;
      digest[start] = value >>> FIRST_BYTE_SHIFT;
      digest[start + 1] = value >>> SECOND_BYTE_SHIFT;
      digest[start + 2] = value >>> THIRD_BYTE_SHIFT;
      digest[start + BYTES_PER_WORD - 1] = value;
    }

    this.#digest = digest;
    return new Uint8Array(digest);
  }

  digestHex(): string {
    return bytesToHex(this.digest());
  }

  #compress(block: Uint8Array, offset: number): void {
    const words = messageSchedule(block, offset);
    let stateA = wordAt(this.#state, 0);
    let stateB = wordAt(this.#state, 1);
    let stateC = wordAt(this.#state, 2);
    let stateD = wordAt(this.#state, STATE_D_INDEX);
    let stateE = wordAt(this.#state, STATE_E_INDEX);
    let stateF = wordAt(this.#state, STATE_F_INDEX);
    let stateG = wordAt(this.#state, STATE_G_INDEX);
    let stateH = wordAt(this.#state, STATE_H_INDEX);

    for (let index = 0; index < words.length; index += 1) {
      const sigma1 =
        rightRotate(stateE, LARGE_SIGMA_1_ROTATE_A) ^
        rightRotate(stateE, LARGE_SIGMA_1_ROTATE_B) ^
        rightRotate(stateE, LARGE_SIGMA_1_ROTATE_C);
      const choice = (stateE & stateF) ^ (~stateE & stateG);
      const temp1 = (stateH + sigma1 + choice + wordAt(ROUND_CONSTANTS, index) + wordAt(words, index)) >>> 0;
      const sigma0 =
        rightRotate(stateA, LARGE_SIGMA_0_ROTATE_A) ^
        rightRotate(stateA, LARGE_SIGMA_0_ROTATE_B) ^
        rightRotate(stateA, LARGE_SIGMA_0_ROTATE_C);
      const majority = (stateA & stateB) ^ (stateA & stateC) ^ (stateB & stateC);
      const temp2 = (sigma0 + majority) >>> 0;
      stateH = stateG;
      stateG = stateF;
      stateF = stateE;
      stateE = (stateD + temp1) >>> 0;
      stateD = stateC;
      stateC = stateB;
      stateB = stateA;
      stateA = (temp1 + temp2) >>> 0;
    }

    this.#state[0] = (wordAt(this.#state, 0) + stateA) >>> 0;
    this.#state[1] = (wordAt(this.#state, 1) + stateB) >>> 0;
    this.#state[2] = (wordAt(this.#state, 2) + stateC) >>> 0;
    this.#state[STATE_D_INDEX] = (wordAt(this.#state, STATE_D_INDEX) + stateD) >>> 0;
    this.#state[STATE_E_INDEX] = (wordAt(this.#state, STATE_E_INDEX) + stateE) >>> 0;
    this.#state[STATE_F_INDEX] = (wordAt(this.#state, STATE_F_INDEX) + stateF) >>> 0;
    this.#state[STATE_G_INDEX] = (wordAt(this.#state, STATE_G_INDEX) + stateG) >>> 0;
    this.#state[STATE_H_INDEX] = (wordAt(this.#state, STATE_H_INDEX) + stateH) >>> 0;
  }
}

function sameHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false;

  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

/**
 * Confirms streamed bytes match the approved artifact before a later
 * onboarding flow saves or exposes it. This module performs no fetches,
 * downloads, storage writes, or model loading on its own.
 */
export async function verifyLocalModelArtifact(
  artifact: LocalModelArtifact,
  chunks: LocalArtifactChunks,
): Promise<LocalArtifactVerification> {
  const approved = validateLocalModelArtifact(artifact);
  const digest = new StreamingSha256();
  let byteLength = 0;

  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError('local model artifact stream must yield Uint8Array chunks');

    if (chunk.byteLength > approved.byteLength - byteLength) {
      throw new Error('local model artifact exceeds its approved byte length');
    }

    byteLength += chunk.byteLength;
    digest.update(chunk);
  }

  if (byteLength !== approved.byteLength) {
    throw new Error('local model artifact byte length does not match its approval');
  }

  const sha256 = digest.digestHex();

  if (!sameHex(sha256, approved.sha256.toLowerCase())) {
    throw new Error('local model artifact SHA-256 does not match its approval');
  }

  return { path: approved.path, byteLength, sha256 };
}
