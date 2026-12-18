/** The numbers of SHA-256, named as in FIPS 180-4. */
export const WORD_BITS = 32;
export const BYTES_PER_WORD = 4;
export const BLOCK_BYTES = 64;
export const DIGEST_BYTES = 32;
/** The message length in bits ends the last block. */
export const LENGTH_FIELD_BYTES = 8;
/** Words of the schedule that come straight from the block; the rest are derived from them. */
export const MESSAGE_WORDS = 16;

/** Big-endian: the first byte of a word is its highest. The fourth needs no shift. */
export const FIRST_BYTE_SHIFT = 24;
export const SECOND_BYTE_SHIFT = 16;
export const THIRD_BYTE_SHIFT = 8;

/** Where working variables d to h sit in the state (a to c are 0 to 2). */
export const STATE_D_INDEX = 3;
export const STATE_E_INDEX = 4;
export const STATE_F_INDEX = 5;
export const STATE_G_INDEX = 6;
export const STATE_H_INDEX = 7;

/** How far back the schedule reaches for the word under sigma 0, and for the one it adds as is. */
export const SCHEDULE_SIGMA_0_OFFSET = 15;
export const SCHEDULE_MIDDLE_OFFSET = 7;

export const SMALL_SIGMA_0_ROTATE_A = 7;
export const SMALL_SIGMA_0_ROTATE_B = 18;
export const SMALL_SIGMA_0_SHIFT = 3;
export const SMALL_SIGMA_1_ROTATE_A = 17;
export const SMALL_SIGMA_1_ROTATE_B = 19;
export const SMALL_SIGMA_1_SHIFT = 10;
export const LARGE_SIGMA_0_ROTATE_A = 2;
export const LARGE_SIGMA_0_ROTATE_B = 13;
export const LARGE_SIGMA_0_ROTATE_C = 22;
export const LARGE_SIGMA_1_ROTATE_A = 6;
export const LARGE_SIGMA_1_ROTATE_B = 11;
export const LARGE_SIGMA_1_ROTATE_C = 25;

export const INITIAL_STATE: readonly number[] = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

export const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);
