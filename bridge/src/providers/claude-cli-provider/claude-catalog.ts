import { spawn } from 'node:child_process';
import { readList, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { displayLabel } from '../catalog-label.ts';
import { MAX_CATALOG_BYTES } from '../provider-constants.ts';
import { toMilliseconds } from '../../../../core/src/shared/units.ts';
import type { ModelInfo } from '../provider-types.ts';
import { CLAUDE_MODELS } from './claude-cli-provider-constants.ts';
import { createClaudeProcessEnvironment } from './toolless-claude.ts';
import type { ClaudeProgram } from './toolless-claude.ts';

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const TIMEOUT = 5000;
const TTL = toMilliseconds({ minutes: 5 });
const RETRY = 10_000;
const REQUEST = { type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize' } };

function choices(entries: unknown): ModelInfo[] {
  const byId = new Map(CLAUDE_MODELS.map((model) => [model.id, model]));
  let found = false;

  for (const entry of readList(entries)) {
    const model = readRecord(entry);
    const id = readText(model.value);
    if (!id || id === 'default' || !MODEL_ID.test(id)) continue;

    const label = displayLabel(model.displayName, id);
    byId.set(id, { id, label, efforts: byId.get(id)?.efforts ?? ['auto'] });
    found = true;
  }

  return found ? [...byId.values()] : [];
}

function responseModels(line: string): ModelInfo[] | undefined {
  try {
    const event = readRecord(JSON.parse(line));
    const response = readRecord(event.response);
    if (event.type !== 'control_response' || response.request_id !== REQUEST.request_id) return;

    return choices(readRecord(response.response).models);
  } catch {
    return undefined;
  }
}

/** Initialize the CLI protocol only. No user message, graph access, tools or saved session. */
export function listClaudeModels({ bin, cwd }: ClaudeProgram, timeoutMs = TIMEOUT): Promise<ModelInfo[]> {
  return new Promise((resolve) => {
    const child = spawn(
      bin,
      [
        '-p',
        '--restricted',
        '--no-session-persistence',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--tools',
        '',
        '--strict-mcp-config',
      ],
      { cwd, env: createClaudeProcessEnvironment(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    );
    let finished = false;

    const finish = (models: ModelInfo[]): void => {
      if (finished) return;

      finished = true;
      clearTimeout(timer);
      child.kill();
      resolve(models);
    };

    const timer = setTimeout(() => finish([]), timeoutMs);
    child.once('error', () => finish([]));
    child.once('close', () => finish([]));
    child.stdin.once('error', () => finish([]));
    let pending = '';
    let size = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      size += Buffer.byteLength(chunk);
      if (size > MAX_CATALOG_BYTES) return finish([]);

      const lines = (pending + chunk).split('\n');
      pending = lines.pop() ?? '';

      for (const line of lines) {
        const models = responseModels(line);
        if (models) return finish(models);
      }
    });
    child.stdin.write(`${JSON.stringify(REQUEST)}\n`);
  });
}

export class ClaudeCatalog {
  #models = CLAUDE_MODELS;
  #expires = 0;
  #pending?: Promise<ModelInfo[]>;
  error?: string;

  async models(program: ClaudeProgram, timeout?: () => Promise<number | undefined>): Promise<ModelInfo[]> {
    if (Date.now() < this.#expires) return this.#models;
    if (this.#pending) return this.#pending;

    this.#pending = Promise.resolve(timeout?.())
      .then((ms) => listClaudeModels(program, ms))
      .then((models) => {
        if (models.length) this.#models = models;

        this.error = models.length
          ? undefined
          : 'Claude could not list its models. Retry shortly or choose a CLI alias.';
        this.#expires = Date.now() + (models.length ? TTL : RETRY);
        return this.#models;
      });

    try {
      return await this.#pending;
    } finally {
      this.#pending = undefined;
    }
  }
}
