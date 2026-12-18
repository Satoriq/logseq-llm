/**
 * One recording from the default microphone, through Logseq's own window (the
 * panel lives in its DOM; a plugin frame has no microphone permission). The
 * audio stays in memory as compressed chunks until stop() returns it; nothing
 * is written to disk or sent anywhere. Stopping or cancelling closes the
 * microphone, so macOS's mic indicator goes out.
 */

const PREFERRED_TYPE = 'audio/webm;codecs=opus';
/** Opus at this rate is transparent for speech. */
const RECORDING_BITS_PER_SECOND = 128_000;
/** Chunks arrive once a second, so a long dictation never waits on one huge buffer. */
const CHUNK_INTERVAL_MS = 1000;
/** How often deliversSound() looks at the latest audio frame. */
const SOUND_POLL_MS = 100;

/** Logseq's window: it has the microphone permission and the MediaRecorder for its streams. */
export type RecordingWindow = Window & typeof globalThis;

const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export class MicrophoneRecording {
  readonly #view: RecordingWindow;
  readonly #stream: MediaStream;
  readonly #recorder: MediaRecorder;
  readonly #chunks: Blob[] = [];
  readonly #stopped: Promise<void>;

  private constructor(view: RecordingWindow, stream: MediaStream) {
    this.#view = view;
    this.#stream = stream;
    const supported = view.MediaRecorder.isTypeSupported(PREFERRED_TYPE);
    this.#recorder = new view.MediaRecorder(stream, {
      ...(supported ? { mimeType: PREFERRED_TYPE } : {}),
      audioBitsPerSecond: RECORDING_BITS_PER_SECOND,
    });
    this.#recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) this.#chunks.push(event.data);
    });
    this.#stopped = new Promise((resolve) => this.#recorder.addEventListener('stop', () => resolve(), { once: true }));
    this.#recorder.start(CHUNK_INTERVAL_MS);
  }

  /** Asks for the microphone (macOS asks you the first time) and starts recording. */
  static async start(view: RecordingWindow): Promise<MicrophoneRecording> {
    const stream = await view.navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });

    try {
      return new MicrophoneRecording(view, stream);
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      throw error;
    }
  }

  /** The input macOS records from, as it names it (e.g. "Default - MacBook Air Microphone"). */
  get deviceLabel(): string {
    return this.#stream.getAudioTracks()[0]?.label ?? '';
  }

  /**
   * Listens for up to `durationMs`: false when every sample was exactly zero, which is what macOS hands
   * an app it won't let record. A real microphone, even in a silent room, has some noise. True as soon
   * as one sample is not zero, and also when the audio engine isn't running (then it can't tell).
   */
  async deliversSound(durationMs: number): Promise<boolean> {
    const context = new this.#view.AudioContext();

    try {
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(this.#stream).connect(analyser);
      const frame = new Float32Array(analyser.fftSize);
      const deadline = Date.now() + durationMs;

      while (Date.now() < deadline) {
        await new Promise((resolve) => this.#view.setTimeout(resolve, SOUND_POLL_MS));
        if (context.state !== 'running') return true;

        analyser.getFloatTimeDomainData(frame);
        if (frame.some((sample) => sample !== 0)) return true;
      }

      return false;
    } finally {
      await context.close();
    }
  }

  /** Ends the recording and returns everything said, as one compressed blob. */
  async stop(): Promise<Blob> {
    if (this.#recorder.state !== 'inactive') this.#recorder.stop();

    await this.#stopped;
    this.#closeMicrophone();
    return new Blob(this.#chunks, { type: this.#recorder.mimeType });
  }

  /** Ends the recording and drops the audio. */
  cancel(): void {
    if (this.#recorder.state !== 'inactive') this.#recorder.stop();

    this.#closeMicrophone();
    this.#chunks.length = 0;
  }

  #closeMicrophone(): void {
    for (const track of this.#stream.getTracks()) track.stop();
  }
}
