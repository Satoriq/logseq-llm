import { messageText } from './chats/store.ts';
import type { ChatStore } from './chats/store.ts';
import { TurnError } from './chats/turns.ts';
import type { TurnRunner } from './chats/turns.ts';
import { pickModel } from './providers/types.ts';
import type { Provider } from './providers/types.ts';
import { SettingsError } from './settings.ts';
import type { ModelChoice, Settings } from './settings.ts';

/**
 * What you say to the voice helper. It all goes to one chat, on the model chosen in Settings, so
 * you can follow up on the last thing you said and the panel can show it. Voice can ask and add,
 * never change or delete (see modeAllows), and every change it proposes gets a card.
 */

/** The one chat that holds what you say (the same id is in plugin/src/types.ts). */
export const VOICE_CHAT_ID = '00000000-0000-4000-8000-0000000000a2';
export const MAX_UTTERANCE = 4000;

export function voicePrompt(journal: string | null): string {
  return (
    '# Voice\n\n' +
    'This message was spoken and transcribed, so expect small mistakes in the words. ' +
    'Answer in a sentence or two of plain text, with no Markdown and no ids: it may be read aloud. ' +
    "You can read notes and add blocks, tasks and pages, but not change or delete anything; if asked to, say it needs the panel." +
    (journal ? ` Today's journal page is "${journal}".` : '')
  );
}

export class Voice {
  #store: ChatStore;
  #turns: TurnRunner;
  #settings: Settings;

  constructor(opts: { store: ChatStore; turns: TurnRunner; settings: Settings }) {
    this.#store = opts.store;
    this.#turns = opts.turns;
    this.#settings = opts.settings;
  }

  async target(): Promise<{ provider: Provider; model: string } | null> {
    return pickModel(this.#turns.providers(), await this.#settings.voice());
  }

  async set(raw: unknown): Promise<ModelChoice> {
    const t = raw as Partial<ModelChoice> | null;
    if (typeof t?.provider !== 'string' || typeof t.model !== 'string') throw new SettingsError('"voice" needs a provider and a model');
    const value = { provider: t.provider, model: t.model };
    if (!(await pickModel(this.#turns.providers(), value))) throw new SettingsError(`${value.provider} ${value.model} isn't available`);
    await this.#settings.setVoice(value);
    return value;
  }

  /** Runs one turn and returns the reply, so the helper can read it aloud. */
  async say(text: string): Promise<{ turnId: string; reply: string; stopReason: string }> {
    const target = await this.target();
    if (!target) throw new TurnError(503, 'The model chosen for voice is not available. Pick another one in Settings.');
    const { turnId, done } = await this.#turns.start(VOICE_CHAT_ID, { text, providerId: target.provider.id, model: target.model, effort: 'auto', contextUuids: [], mode: 'voice' });
    await done;
    const reply = (await this.#store.messages(VOICE_CHAT_ID)).findLast((m) => m.role === 'assistant' && m.meta?.turnId === turnId);
    return { turnId, reply: reply ? messageText(reply) : '', stopReason: reply?.meta?.stopReason ?? 'error' };
  }
}
