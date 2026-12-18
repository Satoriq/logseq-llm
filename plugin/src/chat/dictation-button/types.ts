import type { BridgeClient } from '../../transport/bridge-client/index.ts';

/**
 * What the mic button needs from the plugin: the chosen voice model in the GPU worker.
 * Speech is transcribed on this Mac; the text lands in the composer and is
 * never sent on its own.
 */
export type DictationPort = {
  /** Whether the speech model's files are on this Mac. Recording never starts a download. */
  isInstalled(): Promise<boolean>;
  /** Starts loading the model while you speak. */
  prepare(): Promise<void>;
  /** 16 kHz mono samples in, text out. */
  transcribe(samples: Float32Array): Promise<string>;
  /** A recording was dropped: the model may be released after a quiet while. */
  cancel(): void;
};

export type DictationPhase = 'idle' | 'starting' | 'recording' | 'transcribing';

/** The Bridge calls behind the one-click setup of the macOS "Logseq + Mic" launcher. */
export type MicrophoneLauncherBridge = Pick<BridgeClient, 'microphoneLauncherStatus' | 'setUpMicrophoneLauncher'>;

/** How the mic button helps when the system hands Logseq a microphone that delivers no sound at all. */
export type MicrophoneHelp = {
  /** On macOS that means Logseq was opened from the Dock: its signature lacks the microphone entitlement. */
  isMacOS: boolean;
  /** The Terminal command that builds the launcher app, when this plugin folder can give one. */
  launcherCommand: string | null;
  /** The Bridge, when this panel has one: it can set the launcher up in one click. Read when needed. */
  bridge: () => MicrophoneLauncherBridge | null;
  /** Opens the README's voice-input guide in the browser. */
  openGuide: () => void;
  /** The panel element the explanation opens over. */
  host: () => HTMLElement | null;
};
