import { BYTES_PER_KIB, BYTES_PER_MIB, PERCENT } from '../../../../core/src/shared/units.ts';
import type { NativeModelProgress } from '../../engine/gpu/native-huggingface-runtime.ts';
import { nativeModelDownloadBytes } from '../../engine/gpu/native-model-manifests.ts';
import type { NativeModelTaskStatus } from '../../settings/native-model-settings/index.ts';

const DOWNLOAD_STATUS = /download|progress/iu;

/** What a model file holds, by its name; the first match counts. */
const ARTIFACT_NAMES: readonly (readonly [RegExp, string])[] = [
  [/decoder_model_merged.*\.onnx_data$/iu, 'model weights'],
  [/decoder_model_merged.*\.onnx$/iu, 'decoder'],
  [/tokenizer/iu, 'tokenizer'],
  [/config/iu, 'model config'],
];

/** Model download sizes are shown in decimal units. */
const BYTES_PER_GB = 1e9;
const BYTES_PER_MB = 1e6;

/** A model's pinned download size, for status text shown before a first download. */
export function downloadSize(modelId: string): string {
  const bytes = nativeModelDownloadBytes(modelId);
  return bytes >= BYTES_PER_GB
    ? `${(bytes / BYTES_PER_GB).toFixed(2)} GB`
    : `${Math.max(1, Math.round(bytes / BYTES_PER_MB))} MB`;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < BYTES_PER_MIB) return `${Math.round(value / BYTES_PER_KIB)} KB`;

  return `${(value / BYTES_PER_MIB).toFixed(1)} MB`;
}

function artifactPart(path: string | undefined): string {
  const file = path?.split('/').filter(Boolean).at(-1);
  if (!file) return '';

  const name = ARTIFACT_NAMES.find(([pattern]) => pattern.test(file))?.[1] ?? 'model file';
  return ` · ${name}`;
}

/** Some events report a ratio, some a percentage and some only bytes. Empty when the size is unknown. */
function percentPart({ progress, loaded, total }: NativeModelProgress): string {
  let percent: number;
  if (typeof progress === 'number') percent = progress <= 1 ? progress * PERCENT : progress;
  else if (typeof loaded === 'number' && typeof total === 'number' && total > 0) percent = (loaded / total) * PERCENT;
  else return '';

  return ` · ${Math.max(0, Math.min(PERCENT, percent)).toFixed(0)}%`;
}

function amountPart({ loaded, total }: NativeModelProgress): string {
  return typeof loaded === 'number' && typeof total === 'number' && total > 0
    ? ` · ${formatBytes(loaded)} / ${formatBytes(total)}`
    : '';
}

/**
 * One line about a model on its way in. Transformers.js reports the same byte
 * events for a new HTTP transfer and for reading an already-cached artifact.
 * "Loading" is truthful for both.
 */
export function modelProgressStatus(model: string, progress: NativeModelProgress): NativeModelTaskStatus {
  const isDownload = DOWNLOAD_STATUS.test(progress.status);
  return {
    state: 'working',
    phase: isDownload ? 'download' : 'prepare',
    detail: `${isDownload ? 'Loading' : 'Preparing'} ${model}${artifactPart(progress.file)}${percentPart(progress)}${amountPart(progress)}`,
  };
}
