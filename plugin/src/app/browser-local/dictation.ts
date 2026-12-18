import type { DictationPort } from '../../chat/dictation-button/types.ts';
import { SpeechModelSession } from '../../engine/speech/speech-model-session.ts';
import { speechModelIdForSetting, speechReleaseDelayForSetting } from '../../settings/plugin-settings-schema/index.ts';
import { createLogger } from '../../shared/logger.ts';
import { currentSettings } from '../logseq-host.ts';
import type { GpuWorkerSlot } from './gpu-worker-slot.ts';
import type { LocalModels } from './local-models.ts';

const nativeLog = createLogger('native');

function speechModelId(): string {
  return speechModelIdForSetting(currentSettings().voiceInputModel);
}

/** The mic's model, as the settings pick it: loaded while you dictate, freed when the settings say. */
export function createSpeechSession(gpu: GpuWorkerSlot): SpeechModelSession {
  return new SpeechModelSession({
    worker: gpu.get,
    model: speechModelId,
    releaseDelayMs: () => speechReleaseDelayForSetting(currentSettings().voiceInputRelease),
    onReleaseError: (error) => nativeLog.warn('could not release the speech model', error),
    onWorkerEmpty: (emptied) => gpu.releaseIdle(emptied),
  });
}

export function dictationPort(session: SpeechModelSession, localModels: LocalModels): DictationPort {
  return {
    isInstalled: async () => {
      await localModels.refresh();
      return localModels.isInstalled(speechModelId());
    },
    prepare: () => session.prepare(),
    transcribe: (samples) => session.transcribe(samples),
    cancel: () => session.scheduleRelease(),
  };
}
