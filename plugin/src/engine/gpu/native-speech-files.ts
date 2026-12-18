import { modelCacheUrl } from './model-install.ts';
import { NATIVE_MODEL_VERIFICATION_CACHE, verifyCachedModelFiles } from './native-model-fetch.ts';
import { nativeModelManifest } from './native-model-manifests.ts';
import type { NativeModelManifest } from './native-model-manifests.ts';
import { NATIVE_TRANSFORMERS_CACHE_KEY } from './native-huggingface-runtime.ts';
import { PARAKEET_SPEECH_MODEL } from '../speech/speech-constants.ts';

/**
 * Parakeet Ultra's files, read from the browser cache the installer filled.
 * Nothing is fetched here: the mic never starts a download. Each cached file is
 * hashed once against the pinned manifest (a mismatch is deleted, so the
 * model shows as not installed) and its length is checked again on read.
 */
export type SpeechModelFiles = {
  encoder: Uint8Array;
  encoderData: Uint8Array;
  decoder: Uint8Array;
  vocabulary: string;
};

export function speechNotInstalledMessage(label: string): string {
  return `${label} is not installed. Tick it under Voice input in the plugin settings (Browser-local models), then try the mic again.`;
}

let filesVerified = false;

function speechManifest(): NativeModelManifest {
  const manifest = nativeModelManifest(PARAKEET_SPEECH_MODEL.id);
  if (!manifest) throw new Error('Parakeet Ultra has no pinned file manifest.');

  return manifest;
}

async function verifyOnce(manifest: NativeModelManifest, assets: Cache): Promise<void> {
  if (filesVerified) return;

  const verified = await globalThis.caches.open(NATIVE_MODEL_VERIFICATION_CACHE).catch(() => null);
  await verifyCachedModelFiles(manifest, { assets, verified });
  filesVerified = true;
}

async function readFile(manifest: NativeModelManifest, assets: Cache, path: string): Promise<Uint8Array> {
  const file = manifest.files.find((candidate) => candidate.path === path);
  if (!file) throw new Error(`The speech manifest does not list ${path}.`);

  const response = await assets.match(modelCacheUrl(manifest, file));
  if (!response) throw new Error(speechNotInstalledMessage(PARAKEET_SPEECH_MODEL.label));

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== file.size) throw new Error(`The cached ${path} has the wrong size; reinstall the model.`);

  return bytes;
}

export async function readSpeechModelFiles(): Promise<SpeechModelFiles> {
  if (!('caches' in globalThis)) throw new Error('This window has no model cache.');

  const manifest = speechManifest();
  const assets = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
  await verifyOnce(manifest, assets);
  const vocabulary = await readFile(manifest, assets, PARAKEET_SPEECH_MODEL.vocabularyPath);
  return {
    encoder: await readFile(manifest, assets, PARAKEET_SPEECH_MODEL.encoderPath),
    encoderData: await readFile(manifest, assets, PARAKEET_SPEECH_MODEL.encoderDataPath),
    decoder: await readFile(manifest, assets, PARAKEET_SPEECH_MODEL.decoderPath),
    vocabulary: new TextDecoder().decode(vocabulary),
  };
}
