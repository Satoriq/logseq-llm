import { eventAction } from '../../../core/src/contracts/capability-policy.ts';
import type { ProviderEventClass, EventCategory } from '../../../core/src/contracts/provider-event-types.ts';
import { log } from '../observability/bridge-logger/index.ts';

const VERSION = /^\d{1,4}\.\d{1,5}\.\d{1,6}(?:-(?:alpha|beta|rc)\.\d{1,5})?$/;
const labels = new Set([
  'item.started',
  'item.updated',
  'item.completed',
  'turn.completed',
  'system',
  'assistant',
  'user',
  'result',
  'stream_event',
  'jsonl',
  'thread.started',
  'turn.started',
]);
export class EventPolicy {
  #version = 'unknown';
  #event = 'unknown';
  readonly #provider: 'claude' | 'codex';
  readonly #stop: (reason: string) => void;
  constructor(provider: 'claude' | 'codex', stop: (reason: string) => void, version?: unknown) {
    this.#provider = provider;
    this.#stop = stop;
    this.version(version);
  }
  version(value: unknown) {
    if (typeof value === 'string' && VERSION.test(value)) this.#version = value;
  }
  begin(type: unknown): boolean {
    this.#event = typeof type === 'string' && labels.has(type) ? type : 'unknown';
    if (typeof type === 'string' && type.trim()) return true;

    this.report('malformed', 'envelope', 'Missing event type');
    return false;
  }
  // Only pass fixed reasons. Event fields, command lines, identifiers and payloads are private.
  report(kind: ProviderEventClass, category: EventCategory, reason: string) {
    const action = eventAction(kind);
    if (action === 'process') return;

    log.warn(
      `Provider event · ${this.#provider} · CLI ${this.#version} · ${kind} · event=${this.#event} · category=${category} · ${action} · ${reason}`,
    );
    if (action === 'stop') this.#stop(reason);
  }
}
