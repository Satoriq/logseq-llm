import type { ApiKeys } from '../../http/bridge-http-server/types.ts';
import { API_PRESETS } from '../../providers/api-provider/index.ts';
import { isPlausibleApiKey } from '../../security/keychain-secrets/index.ts';
import type { Secrets } from '../../security/keychain-secrets/index.ts';

type KeyPreset = (typeof API_PRESETS)[number];

function presetFor(providerId: string): KeyPreset | undefined {
  return API_PRESETS.find((candidate) => candidate.id === providerId);
}

/** API keys in the system's password store. `forgetCached` makes a provider re-read its key after a change. */
export function createApiKeys(secrets: Secrets, forgetCached: (providerId: string) => void): ApiKeys {
  return {
    list: async () =>
      Promise.all(
        API_PRESETS.map(async ({ id, label, keysPage, key }) => ({
          id,
          label,
          keysPage,
          set: await secrets.has(key),
          unencrypted: (await secrets.isUnencrypted?.(key)) === true,
        })),
      ),
    save: async (providerId, key) => {
      const preset = presetFor(providerId);
      if (!preset) return 'unknown';
      if (!isPlausibleApiKey(key)) return 'invalid';
      if (!secrets.set || !(await secrets.set(preset.key, key)) || !(await secrets.has(preset.key))) return 'failed';

      forgetCached(providerId);
      return 'saved';
    },
    remove: async (providerId) => {
      const preset = presetFor(providerId);
      if (!preset) return 'unknown';
      if (!(await secrets.has(preset.key))) return 'removed';
      if (!secrets.remove || !(await secrets.remove(preset.key))) return 'failed';

      forgetCached(providerId);
      return 'removed';
    },
  };
}
