import { API_KEYS_KEY } from './plugin-settings-schema/index.ts';
import type { ApiKeyStatus } from '../contracts/plugin-contracts';

/**
 * API keys on Logseq's settings page, under the "API keys" heading. A key is typed into a password
 * field and sent once to the Bridge, which puts it in the macOS Keychain. It is never a Logseq
 * setting, never shown again, and the field is cleared after saving.
 */

const SETTINGS_PAGE = 'cp__plugins-settings-inner';
const CARD = 'lsai-api-keys';

export type ApiKeySettingsOptions = {
  /** Null when no Bridge is configured. */
  list: (() => Promise<ApiKeyStatus[]>) | null;
  save: (provider: string, key: string) => Promise<ApiKeyStatus[]>;
  remove: (provider: string) => Promise<ApiKeyStatus[]>;
  openLink: (url: string) => void;
};

function element<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const created = doc.createElement(tag);
  created.className = className;
  if (text !== undefined) created.textContent = text;
  return created;
}

export function createApiKeyCard(doc: Document, options: ApiKeySettingsOptions): HTMLElement {
  const root = element(doc, 'section', `${CARD} lsai-native-model-card`);
  const rows = element(doc, 'div', 'lsai-api-key-rows');
  const status = element(doc, 'div', 'lsai-api-key-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  root.append(rows, status);
  let busy = false;

  const say = (message: string, bad = false): void => {
    status.textContent = message;
    status.classList.toggle('lsai-bad', bad);
  };

  const render = (keys: ApiKeyStatus[]): void => {
    rows.replaceChildren(
      ...keys.map((provider) => {
        const row = element(doc, 'div', 'lsai-api-key-row');
        const name = element(doc, 'div', 'lsai-api-key-name');
        name.append(element(doc, 'span', 'lsai-api-key-label', provider.label), element(doc, 'span', provider.set ? 'lsai-api-key-state is-set' : 'lsai-api-key-state', provider.set ? 'Saved' : 'Not set'));
        const input = element(doc, 'input', 'lsai-pill-input lsai-api-key-input');
        input.type = 'password';
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.placeholder = provider.set ? 'Paste a new key to replace it' : 'Paste a key';
        input.setAttribute('aria-label', `${provider.label} API key`);
        const save = element(doc, 'button', 'lsai-write-btn lsai-write-yes', 'Save');
        save.type = 'button';
        const submit = (): void => {
          const key = input.value.trim();
          if (key === '' || busy) return;
          busy = true;
          say(`Saving the ${provider.label} key in the Keychain…`);
          void options
            .save(provider.id, key)
            .then((next) => {
              input.value = '';
              render(next);
              say(`${provider.label} key saved. It appears in the Model menu now.`);
            })
            .catch((error: unknown) => say(error instanceof Error && error.message ? error.message : 'Could not save the key.', true))
            .finally(() => {
              busy = false;
            });
        };
        save.addEventListener('click', submit);
        input.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' || event.isComposing) return;
          event.preventDefault();
          submit();
        });
        const controls = element(doc, 'div', 'lsai-api-key-controls');
        controls.append(input, save);
        // Every row has a Remove slot so the fields line up; without a key it holds its place unseen.
        const remove = element(doc, 'button', provider.set ? 'lsai-write-btn' : 'lsai-write-btn lsai-api-key-placeholder', 'Remove');
        remove.type = 'button';
        if (!provider.set) {
          remove.disabled = true;
          remove.tabIndex = -1;
          remove.setAttribute('aria-hidden', 'true');
          controls.append(remove);
        } else {
          remove.title = `Delete the ${provider.label} key from the Keychain`;
          remove.addEventListener('click', () => {
            if (busy) return;
            busy = true;
            void options
              .remove(provider.id)
              .then((next) => {
                render(next);
                say(`${provider.label} key removed.`);
              })
              .catch((error: unknown) => say(error instanceof Error && error.message ? error.message : 'Could not remove the key.', true))
              .finally(() => {
                busy = false;
              });
          });
          controls.append(remove);
        }
        const link = element(doc, 'button', 'lsai-write-btn lsai-api-key-link', 'Get a key');
        link.type = 'button';
        link.title = provider.keysPage;
        link.addEventListener('click', () => options.openLink(provider.keysPage));
        controls.append(link);
        row.append(name, controls);
        return row;
      }),
    );
  };

  if (!options.list) {
    say('Set up the Bridge first: it keeps the keys in your Keychain.', true);
    return root;
  }
  say('Checking which keys are saved…');
  void options.list().then(
    (keys) => {
      render(keys);
      say('');
    },
    (error: unknown) =>
      say(
        error instanceof Error && /not found|404/i.test(error.message)
          ? 'This Bridge is older than the panel. Restart it (Engine → Restart Bridge), then reopen Settings to add keys.'
          : 'The Bridge is not answering. Start it, then reopen Settings to add keys.',
        true,
      ),
  );
  return root;
}

/** Mounts the card right after the "API keys" heading whenever the settings page shows. */
export function watchApiKeySettings(doc: Document, options: () => ApiKeySettingsOptions): () => void {
  const mount = (): void => {
    const heading = doc.querySelector(`.${SETTINGS_PAGE} [data-key="${API_KEYS_KEY}"]`);
    const mounted = doc.querySelector<HTMLElement>(`.${CARD}`);
    if (!heading) {
      mounted?.remove();
      return;
    }
    if (mounted && mounted === heading.nextElementSibling) return;
    mounted?.remove();
    heading.after(createApiKeyCard(doc, options()));
  };
  let scheduled = false;
  const win = doc.defaultView ?? window;
  const observer = new MutationObserver(() => {
    if (scheduled || doc.getElementsByClassName(SETTINGS_PAGE).length === 0) return;
    scheduled = true;
    win.requestAnimationFrame(() => {
      scheduled = false;
      mount();
    });
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  mount();
  return () => {
    observer.disconnect();
    doc.querySelector(`.${CARD}`)?.remove();
  };
}
