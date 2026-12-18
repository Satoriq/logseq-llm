import type { EditorPort } from '../../contracts/plugin-contracts';
import type { BridgeClient } from '../../transport/bridge-client/index';

export type InboxDeps = {
  doc: Document;
  bridge: () => BridgeClient | null;
  editor: EditorPort;
  onWarning: (message: string) => void;
  openChat: (id: string) => void;
  /** The list changed. */
  onChange: () => void;
  closed: () => boolean;
  setClosed: (closed: boolean) => void;
};
