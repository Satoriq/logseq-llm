/**
 * A radix-2 FFT for the speech features, with its bit-reversal and twiddle
 * tables computed once per size. It owns its working buffers, so a transform
 * allocates nothing; `power()` copies the result out.
 */
const FULL_TURN = 2 * Math.PI;

export function isPowerOfTwo(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

function createBitReversal(size: number): Uint32Array {
  const bits = Math.log2(size);
  return Uint32Array.from({ length: size }, (_, index) => {
    let value = 0;

    for (let bit = 0; bit < bits; bit += 1) {
      value = (value << 1) | ((index >> bit) & 1);
    }

    return value;
  });
}

export class FourierTransform {
  readonly size: number;
  readonly real: Float64Array;
  readonly imaginary: Float64Array;
  readonly #reversed: Uint32Array;
  readonly #cosines: Float64Array;
  readonly #sines: Float64Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size)) throw new Error('The FFT size must be a power of two.');

    this.size = size;
    this.real = new Float64Array(size);
    this.imaginary = new Float64Array(size);
    this.#reversed = createBitReversal(size);
    const half = size / 2;
    this.#cosines = Float64Array.from({ length: half }, (_, index) => Math.cos((-FULL_TURN * index) / size));
    this.#sines = Float64Array.from({ length: half }, (_, index) => Math.sin((-FULL_TURN * index) / size));
  }

  /** Transforms a real input of exactly `size` samples; the result is in `real` and `imaginary`. */
  transform(input: ArrayLike<number>): void {
    if (input.length !== this.size) throw new Error('FFT input has the wrong size.');

    for (let index = 0; index < this.size; index += 1) {
      this.real[this.#reversed[index] ?? 0] = input[index] ?? 0;
    }

    this.imaginary.fill(0);

    for (let span = 2; span <= this.size; span *= 2) {
      this.#combine(span);
    }
  }

  /** |X[k]|² for k = 0 … size/2 (the non-redundant half of a real input's spectrum). */
  power(): Float64Array {
    return Float64Array.from(
      { length: this.size / 2 + 1 },
      (_, bin) => (this.real[bin] ?? 0) ** 2 + (this.imaginary[bin] ?? 0) ** 2,
    );
  }

  #combine(span: number): void {
    const half = span / 2;
    const stride = this.size / span;

    for (let start = 0; start < this.size; start += span) {
      for (let offset = 0; offset < half; offset += 1) {
        this.#butterfly(start + offset, start + offset + half, offset * stride);
      }
    }
  }

  #butterfly(even: number, odd: number, twiddle: number): void {
    const cos = this.#cosines[twiddle] ?? 1;
    const sin = this.#sines[twiddle] ?? 0;
    const oddReal = (this.real[odd] ?? 0) * cos - (this.imaginary[odd] ?? 0) * sin;
    const oddImaginary = (this.real[odd] ?? 0) * sin + (this.imaginary[odd] ?? 0) * cos;
    const evenReal = this.real[even] ?? 0;
    const evenImaginary = this.imaginary[even] ?? 0;
    this.real[odd] = evenReal - oddReal;
    this.imaginary[odd] = evenImaginary - oddImaginary;
    this.real[even] = evenReal + oddReal;
    this.imaginary[even] = evenImaginary + oddImaginary;
  }
}
