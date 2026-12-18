import type { ModelChoice as ContractModelChoice } from '../../contracts/plugin-contracts';
import type { IconName } from '../icon-library/index';

export type MenuRow =
  | { kind: 'group'; label: string }
  | {
      kind: 'item';
      label: string;
      /** For finding this row. */
      value?: string;
      name?: IconName;
      /** The row in use gets a check mark. */
      on?: boolean;
      /** A switch instead of a check mark, and the menu stays open. */
      toggle?: boolean;
      disabled?: boolean;
      title?: string;
      pick: () => void;
    };

export type ModelChoice = ContractModelChoice;
export type Picker = { root: HTMLButtonElement; set: (label: string, value: string) => void };
