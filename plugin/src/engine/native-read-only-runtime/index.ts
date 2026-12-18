import { createPluginEngineAuditStore } from '../audit-store/index.ts';
import { createPluginEngineChatStore } from '../chat-store/index.ts';
import { ContentReview } from '../content-review/index.ts';
import { createPluginEngineUserInstructionsStore } from '../instructions-store/index.ts';
import {
  bannedWordsFromPluginPrivacySnapshot,
  openPluginPrivacySnapshotForGraph,
  policyFromPluginPrivacySnapshot,
} from '../privacy-store/index.ts';
import type { PluginPrivacySnapshot, PluginPrivacySnapshotStore } from '../privacy-store/index.ts';
import type { Policy } from '../privacy/index.ts';
import { createPluginEngineReadOnlyRuntime } from '../read-only-runtime/index.ts';
import type { PluginEngineReadOnlyRuntimeOptions } from '../read-only-runtime/index.ts';
import { PluginEngineAppendHandleStore } from '../reviewed-append-write/index.ts';
import type { ReviewedWritePorts } from '../reviewed-write/index.ts';
import { assertRuntimeOptions } from './options-check.ts';
import type { CheckedRuntimeOptions } from './options-check.ts';
import { nativeWriteTools } from './write-tools.ts';
import type { NativeWriteEditors } from './write-tools.ts';
import { createPluginEngineRuleOverrideStore } from '../rules-store/index.ts';
import { SdkGraphPort } from '../sdk-graph/index.ts';

import type { SdkGraphReadiness } from '../sdk-graph/index.ts';
import { createWebExclusiveLock } from '../storage/index.ts';
import type { PluginEngineNativeReadOnlyRuntime, PluginEngineNativeReadOnlyRuntimeOptions } from './types.ts';
import { omitUndefined } from '../../../../core/src/shared/objects.ts';

export type { PluginEngineNativeReadOnlyRuntime, PluginEngineNativeReadOnlyRuntimeOptions } from './types.ts';

function unsupportedGraphError(readiness: SdkGraphReadiness): Error {
  return new Error(
    readiness.schema === 'legacy'
      ? 'plugin-engine native read-only runtime needs the Logseq DB graph schema; legacy graphs remain disabled'
      : 'plugin-engine native read-only runtime needs a supported Logseq DB graph schema',
  );
}

function privacySnapshotFingerprint(snapshot: PluginPrivacySnapshot): string {
  return JSON.stringify([
    snapshot.version,
    snapshot.graph,
    snapshot.staticRules.deny,
    snapshot.staticRules.allow,
    snapshot.pills.local,
    snapshot.pills.cloud,
    snapshot.pills.none,
    snapshot.bannedWords,
  ]);
}

async function assertActiveGraph(options: CheckedRuntimeOptions): Promise<void> {
  const activeGraph = await options.activeGraph();

  if (activeGraph !== options.graph) {
    throw new Error('plugin-engine native read-only runtime must be recreated after Logseq changes graphs');
  }
}

/**
 * The saved privacy snapshot this runtime was built for. Every read checks
 * that the stored one is still the same; a change means building a new runtime.
 */
class PrivacyGuard {
  readonly privacy: PluginPrivacySnapshotStore;
  readonly policy: Policy;
  readonly #graph: string;
  readonly #fingerprint: string;

  private constructor(privacy: PluginPrivacySnapshotStore, graph: string, snapshot: PluginPrivacySnapshot) {
    this.privacy = privacy;
    this.policy = policyFromPluginPrivacySnapshot(snapshot);
    this.#graph = graph;
    this.#fingerprint = privacySnapshotFingerprint(snapshot);
  }

  static async open({ storage, graph, locks }: CheckedRuntimeOptions): Promise<PrivacyGuard> {
    const { privacy, snapshot } = await openPluginPrivacySnapshotForGraph(storage, graph, locks);
    if (!snapshot) throw missingSnapshotError();

    return new PrivacyGuard(privacy, graph, snapshot);
  }

  async currentSnapshot(): Promise<PluginPrivacySnapshot> {
    const current = await this.privacy.readForGraph(this.#graph);
    if (!current) throw missingSnapshotError();

    if (privacySnapshotFingerprint(current) !== this.#fingerprint) {
      throw new Error('plugin-engine native read-only runtime must be recreated after its privacy policy changes');
    }

    return current;
  }
}

function missingSnapshotError(): Error {
  return new Error('plugin-engine native read-only runtime requires an explicit saved privacy snapshot');
}

/** The saved stores of one graph, and the shared instructions and rules. */
async function openStores({ storage, graph, locks }: CheckedRuntimeOptions) {
  return {
    chats: await createPluginEngineChatStore(storage, { graph, locks }),
    audit: await createPluginEngineAuditStore(storage, { graph, locks }),
    instructions: createPluginEngineUserInstructionsStore(storage, locks),
    rules: createPluginEngineRuleOverrideStore(storage, locks),
  };
}

type RuntimeWrites = Pick<PluginEngineReadOnlyRuntimeOptions, 'appendRef' | 'writeTools' | 'approvals'>;

/** Reviewed writes, when the host supplied editors for them. Reads then hand out the block handles writes need. */
function reviewedWrites(editors: NativeWriteEditors | undefined, ports: ReviewedWritePorts): RuntimeWrites {
  if (!editors) return {};

  const handles = new PluginEngineAppendHandleStore();
  return {
    appendRef: (chatId, turnId, node) => handles.bind(chatId, turnId, node),
    writeTools: nativeWriteTools(editors, ports, handles),
    approvals: editors.approvals,
  };
}

/**
 * Builds production plugin-owned adapters only after an explicit durable policy
 * snapshot exists and the native graph declares the supported DB schema. It
 * performs no model call by itself. `app/browser-local/engine-chat.ts` constructs it only for
 * the explicit readiness preflight and the separately selected local beta route.
 */
export async function createPluginEngineNativeReadOnlyRuntime(
  options: PluginEngineNativeReadOnlyRuntimeOptions,
): Promise<PluginEngineNativeReadOnlyRuntime> {
  assertRuntimeOptions(options);
  const guard = await PrivacyGuard.open(options);
  const graph = new SdkGraphPort({ db: options.db, graph: options.graph });

  const checkReadiness = async (): Promise<SdkGraphReadiness> => {
    await guard.currentSnapshot();
    await assertActiveGraph(options);
    const readiness = await graph.readiness();
    if (!readiness.supported) throw unsupportedGraphError(readiness);

    return readiness;
  };

  const ensureGraph = async (): Promise<void> => {
    await checkReadiness();
  };

  const readiness = await checkReadiness();
  const stores = await openStores(options);
  const { chats, audit, instructions, rules } = stores;
  const ports: ReviewedWritePorts = { reader: graph, policy: guard.policy, ensureGraph, audit };
  const review = new ContentReview({
    ...options.review,
    // Check the same imported snapshot again immediately before a rendered
    // note result crosses the model boundary. A drift error is returned as a
    // tool failure, never as stale note text.
    words: async () => {
      await assertActiveGraph(options);
      return bannedWordsFromPluginPrivacySnapshot(await guard.currentSnapshot());
    },
    audit: (entry) => audit.record(entry),
  });
  const basePrompt = await rules.basePrompt(options.baseSystemPrompt);
  const runtime = createPluginEngineReadOnlyRuntime({
    ...ports,
    audit,
    beforeTurn: ensureGraph,
    chats,
    lock: createWebExclusiveLock(options.locks),
    ollama: options.ollama,
    systemPrompt: await instructions.systemPrompt(basePrompt, options.memoryPrompt ?? ''),
    review,
    events: options.events,
    ...reviewedWrites(options.appendWrite, ports),
    ...omitUndefined({ identity: options.identity, emit: options.emit, reportUnexpected: options.reportUnexpected }),
  });
  return { ...runtime, ...stores, graph, readiness, privacy: guard.privacy };
}
