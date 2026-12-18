import {
  SPEECH_BLANK_TOKEN_ID,
  SPEECH_MAX_TOKENS_PER_FRAME,
  SPEECH_TDT_DURATIONS,
  SPEECH_VOCABULARY_SIZE,
} from './speech-constants.ts';

/**
 * Greedy decoding for a Token-and-Duration Transducer, by NeMo's rules: at each
 * encoder frame the joint network scores every word piece and every duration.
 * The best piece is kept unless it is the blank; the best duration says how
 * many frames to skip. A blank with duration 0 still moves one frame on, and
 * after SPEECH_MAX_TOKENS_PER_FRAME pieces on one frame the decoder moves on
 * too. The prediction network's state and last piece advance only when a
 * piece (not a blank) is emitted.
 */

/** `State` is the prediction network's recurrent state; the runtime owns its tensors. */
export type TdtStepResult<State> = { logits: Float32Array; state: State };

export type TdtDecoderOptions<State> = {
  /** Encoder frames to decode. */
  frames: number;
  initialState: State;
  /** Runs the decoder + joint network for one frame and the last emitted piece (the blank at the start). */
  step: (frame: number, lastToken: number, state: State) => Promise<TdtStepResult<State>>;
  signal?: AbortSignal;
};

export type TdtDecision = { token: number; duration: number };

/** The position of the largest value, counted from the start of the slice. */
function argmax(values: Float32Array): number {
  let best = 0;
  values.forEach((value, index) => {
    if (value > (values[best] ?? value)) best = index;
  });
  return best;
}

/** Reads the best piece and the best duration out of one joint-network output. */
export function readTdtDecision(logits: Float32Array): TdtDecision {
  const durations = SPEECH_TDT_DURATIONS.length;

  if (logits.length !== SPEECH_VOCABULARY_SIZE + durations) {
    throw new Error('The speech decoder returned scores of the wrong size.');
  }

  const token = argmax(logits.subarray(0, SPEECH_VOCABULARY_SIZE));
  const duration = SPEECH_TDT_DURATIONS[argmax(logits.subarray(SPEECH_VOCABULARY_SIZE))] ?? 0;
  return { token, duration };
}

/** How many frames to move after a decision, given how many pieces this frame already produced. */
export function framesToAdvance(decision: TdtDecision, piecesOnFrame: number): number {
  if (decision.duration > 0) return decision.duration;

  const isBlank = decision.token === SPEECH_BLANK_TOKEN_ID;
  return isBlank || piecesOnFrame >= SPEECH_MAX_TOKENS_PER_FRAME ? 1 : 0;
}

export async function decodeTdtGreedy<State>(options: TdtDecoderOptions<State>): Promise<number[]> {
  const tokens: number[] = [];
  let state = options.initialState;
  let frame = 0;
  let piecesOnFrame = 0;

  while (frame < options.frames) {
    options.signal?.throwIfAborted();
    const lastToken = tokens.at(-1) ?? SPEECH_BLANK_TOKEN_ID;
    const result = await options.step(frame, lastToken, state);
    const decision = readTdtDecision(result.logits);

    if (decision.token !== SPEECH_BLANK_TOKEN_ID) {
      tokens.push(decision.token);
      state = result.state;
      piecesOnFrame += 1;
    }

    const advance = framesToAdvance(decision, piecesOnFrame);
    if (advance > 0) piecesOnFrame = 0;

    frame += advance;
  }

  return tokens;
}
