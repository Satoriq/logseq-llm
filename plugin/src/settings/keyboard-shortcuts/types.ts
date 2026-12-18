import type { KeyAction } from '../../contracts/plugin-contracts';

export type KeyMap = Record<KeyAction, string>;
export type KeyPress = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'code'>;
