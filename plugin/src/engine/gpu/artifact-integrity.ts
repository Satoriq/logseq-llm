import { validateLocalModelArtifact } from './model-manifest.ts';
import type { LocalModelArtifact } from './model-manifest.ts';

/** A synchronous/async stream is deliberate: model files must never be buffered just to hash them. */
export type LocalArtifactChunks = Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

export type LocalArtifactVerification = {
  path: string;
  byteLength: number;
  sha256: string;
};

const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rightRotate(value: number, amount: number): number {
  return (value >>> amount) | (value << (32 - amount));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Small incremental SHA-256 implementation for model integrity checks. The
 * Web Crypto API only digests a complete ArrayBuffer, which is not acceptable
 * for multi-gigabyte local model artifacts in an Electron renderer.
 */
export class StreamingSha256 {
  #state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  #tail = new Uint8Array(64);
  #tailLength = 0;
  #byteLength = 0;
  #digest: Uint8Array | null = null;

  update(chunk: Uint8Array): this {
    if (this.#digest) throw new Error('SHA-256 digest has already been finalized');
    if (!(chunk instanceof Uint8Array)) throw new TypeError('SHA-256 input must be a Uint8Array');
    if (chunk.byteLength > Number.MAX_SAFE_INTEGER - this.#byteLength) throw new RangeError('SHA-256 input is too large');
    this.#byteLength += chunk.byteLength;

    let offset = 0;
    if (this.#tailLength > 0) {
      const needed = 64 - this.#tailLength;
      const copied = Math.min(needed, chunk.byteLength);
      this.#tail.set(chunk.subarray(0, copied), this.#tailLength);
      this.#tailLength += copied;
      offset = copied;
      if (this.#tailLength === 64) {
        this.#compress(this.#tail, 0);
        this.#tailLength = 0;
      }
    }
    while (offset + 64 <= chunk.byteLength) {
      this.#compress(chunk, offset);
      offset += 64;
    }
    if (offset < chunk.byteLength) {
      this.#tail.set(chunk.subarray(offset), 0);
      this.#tailLength = chunk.byteLength - offset;
    }
    return this;
  }

  digest(): Uint8Array {
    if (this.#digest) return new Uint8Array(this.#digest);
    const finalBlock = new Uint8Array(this.#tailLength < 56 ? 64 : 128);
    finalBlock.set(this.#tail.subarray(0, this.#tailLength));
    finalBlock[this.#tailLength] = 0x80;
    let bitLength = BigInt(this.#byteLength) * 8n;
    for (let offset = 0; offset < 8; offset += 1) {
      finalBlock[finalBlock.byteLength - 1 - offset] = Number(bitLength & 0xffn);
      bitLength >>= 8n;
    }
    for (let offset = 0; offset < finalBlock.byteLength; offset += 64) this.#compress(finalBlock, offset);

    const digest = new Uint8Array(32);
    for (let index = 0; index < this.#state.length; index += 1) {
      const value = this.#state[index]!;
      digest[index * 4] = value >>> 24;
      digest[index * 4 + 1] = value >>> 16;
      digest[index * 4 + 2] = value >>> 8;
      digest[index * 4 + 3] = value;
    }
    this.#digest = digest;
    return new Uint8Array(digest);
  }

  digestHex(): string {
    return hex(this.digest());
  }

  #compress(block: Uint8Array, offset: number): void {
    const words = new Uint32Array(64);
    for (let index = 0; index < 16; index += 1) {
      const start = offset + index * 4;
      words[index] = ((block[start]! << 24) | (block[start + 1]! << 16) | (block[start + 2]! << 8) | block[start + 3]!) >>> 0;
    }
    for (let index = 16; index < 64; index += 1) {
      const a = words[index - 15]!;
      const b = words[index - 2]!;
      const sigma0 = rightRotate(a, 7) ^ rightRotate(a, 18) ^ (a >>> 3);
      const sigma1 = rightRotate(b, 17) ^ rightRotate(b, 19) ^ (b >>> 10);
      words[index] = (words[index - 16]! + sigma0 + words[index - 7]! + sigma1) >>> 0;
    }

    let a = this.#state[0]!;
    let b = this.#state[1]!;
    let c = this.#state[2]!;
    let d = this.#state[3]!;
    let e = this.#state[4]!;
    let f = this.#state[5]!;
    let g = this.#state[6]!;
    let h = this.#state[7]!;
    for (let index = 0; index < 64; index += 1) {
      const sigma1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + sigma1 + choice + ROUND_CONSTANTS[index]! + words[index]!) >>> 0;
      const sigma0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sigma0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    this.#state[0] = (this.#state[0]! + a) >>> 0;
    this.#state[1] = (this.#state[1]! + b) >>> 0;
    this.#state[2] = (this.#state[2]! + c) >>> 0;
    this.#state[3] = (this.#state[3]! + d) >>> 0;
    this.#state[4] = (this.#state[4]! + e) >>> 0;
    this.#state[5] = (this.#state[5]! + f) >>> 0;
    this.#state[6] = (this.#state[6]! + g) >>> 0;
    this.#state[7] = (this.#state[7]! + h) >>> 0;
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
export async function verifyLocalModelArtifact(artifact: LocalModelArtifact, chunks: LocalArtifactChunks): Promise<LocalArtifactVerification> {
  const approved = validateLocalModelArtifact(artifact);
  const digest = new StreamingSha256();
  let byteLength = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError('local model artifact stream must yield Uint8Array chunks');
    if (chunk.byteLength > approved.byteLength - byteLength) throw new Error('local model artifact exceeds its approved byte length');
    byteLength += chunk.byteLength;
    digest.update(chunk);
  }
  if (byteLength !== approved.byteLength) throw new Error('local model artifact byte length does not match its approval');
  const sha256 = digest.digestHex();
  if (!sameHex(sha256, approved.sha256.toLowerCase())) throw new Error('local model artifact SHA-256 does not match its approval');
  return { path: approved.path, byteLength, sha256 };
}
