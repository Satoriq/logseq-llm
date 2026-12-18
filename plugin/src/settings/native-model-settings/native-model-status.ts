import { classNames } from '../../shared/dom/class-names.ts';
import {
  BYTES_PER_GB,
  BYTES_PER_MB,
  NATIVE_MODEL_CLASS,
  NATIVE_MODEL_TEXT,
  NOTE_SEARCH_STEPS,
  PERCENT,
} from './native-model-settings-constants.ts';
import type { NoteSearchStep } from './native-model-settings-constants.ts';
import type { LocalModelInfo, LocalModelState, NativeModelTaskStatus } from './types.ts';

export function formatBytes(bytes: number): string {
  if (bytes >= BYTES_PER_GB) return NATIVE_MODEL_TEXT.gigabytes(bytes / BYTES_PER_GB);

  return NATIVE_MODEL_TEXT.megabytes(Math.max(1, Math.round(bytes / BYTES_PER_MB)));
}

/** The note-search card's main button: what it does now, or what is running. */
export function noteSearchButtonLabel(task: NativeModelTaskStatus): string {
  switch (task.state) {
    case 'working':
      return NATIVE_MODEL_TEXT.working[task.phase];
    case 'ready':
      return NATIVE_MODEL_TEXT.rebuild;
    case 'error':
      return NATIVE_MODEL_TEXT.retry;
    case 'idle':
      return NATIVE_MODEL_TEXT.build;
  }
}

/** A step is active while it runs and complete once a later step (or the whole build) is reached. */
export function noteSearchStepClassName(task: NativeModelTaskStatus, step: NoteSearchStep): string {
  const stepIndex = NOTE_SEARCH_STEPS.indexOf(step);
  const currentIndex = (NOTE_SEARCH_STEPS as readonly string[]).indexOf(task.phase);
  return classNames(NATIVE_MODEL_CLASS.step, {
    [NATIVE_MODEL_CLASS.stepActive]: task.state === 'working' && task.phase === step,
    [NATIVE_MODEL_CLASS.stepComplete]: task.state === 'ready' || currentIndex > stepIndex,
  });
}

/** Which buttons a model row offers: Cancel while downloading, Delete/Keep while asking. */
export type LocalModelActions = 'none' | 'cancel' | 'confirmDelete';

export type LocalModelView = {
  isChecked: boolean;
  isDisabled: boolean;
  status: string;
  actions: LocalModelActions;
};

function localModelStatus(model: LocalModelInfo, current: LocalModelState, isConfirming: boolean): string {
  switch (current.state) {
    case 'installing': {
      const percent = Math.floor((current.bytes / Math.max(1, model.bytes)) * PERCENT);
      return NATIVE_MODEL_TEXT.downloading(percent, formatBytes(model.bytes));
    }

    case 'removing':
      return NATIVE_MODEL_TEXT.deleting;
    case 'installed':
      return isConfirming ? NATIVE_MODEL_TEXT.confirmDelete : NATIVE_MODEL_TEXT.installed;
    case 'partial':
      return NATIVE_MODEL_TEXT.partial(formatBytes(current.bytes));
    case 'error':
      return current.detail;
    case 'missing':
      return '';
  }
}

function localModelActions(current: LocalModelState, isConfirming: boolean): LocalModelActions {
  if (current.state === 'installing') return 'cancel';

  return isConfirming ? 'confirmDelete' : 'none';
}

/**
 * How one model row looks. Unticking an installed model first asks (`isConfirming`); the box stays ticked
 * and locked until the user deletes or keeps it.
 */
export function localModelView(model: LocalModelInfo, current: LocalModelState, isConfirming: boolean): LocalModelView {
  const isBusy = current.state === 'installing' || current.state === 'removing';
  return {
    isChecked: current.state === 'installed' || current.state === 'installing' || isConfirming,
    isDisabled: isBusy || isConfirming,
    status: localModelStatus(model, current, isConfirming),
    actions: localModelActions(current, isConfirming),
  };
}
