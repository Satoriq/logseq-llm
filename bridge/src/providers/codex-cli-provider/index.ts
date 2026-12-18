import { compose } from '../prompt-view.ts';
import { pdfTools, pdfIndex } from '../../pdf/pdf-tools.ts';
import { DELEGATION_RULES } from '../subagents.ts';
import { CODEX_HELPERS } from './codex-protocol.ts';
import { AppServerTurn, isolatedHome } from './app-server.ts';
import { stat, rm } from 'node:fs/promises';
import { log } from '../../observability/bridge-logger/index.ts';
import { cliBudget } from '../cli-budget.ts';
import { messageImages } from '../../chats/chat-store/index.ts';
import type { ChatMeta, CodexSession } from '../../chats/chat-store/index.ts';
import type { McpSession } from '../../mcp/mcp-endpoint/index.ts';
import { CliTurnProcess } from '../cli-turn-process.ts';
import { ModelCallReporter } from '../model-call-reporter.ts';
import type { ModelInfo, Provider, TurnRequest, TurnResult } from '../provider-types.ts';
import { firstUnseenIndex, formatPriorConversation, formatTodayLine } from '../provider-utils.ts';
import { renderAttachedNotes, turnInfoFor } from '../turn-prompt.ts';
import { defaultModelFor } from './codex-catalog.ts';
import { CodexEventReader } from './codex-events.ts';
import { codexArgs, createCodexProcessEnvironment, probeCodex, listCodexModels } from './codex-process.ts';
import { wasCompactedSince } from './codex-session-files.ts';
import { CodexSessions, removeUnusedCodexSessions, usageSince } from './codex-sessions.ts';
import { removeTurnFiles, writeTurnFiles } from './turn-files.ts';
import type { CodexCliOptions, CodexEvent, CodexArgsOptions } from './types.ts';
import type { CodexTurnFiles } from './turn-files.ts';
import { toMilliseconds } from '../../../../core/src/shared/units.ts';

export { modelsFromCatalog } from './codex-catalog.ts';
export { CODEX_DEFAULT_MODEL } from './codex-cli-provider-constants.ts';
export { codexArgs } from './codex-process.ts';
export type { CodexCliOptions } from './types.ts';

const MAX_STDERR_CHARS = 4_000;
const AVAILABILITY_TTL_MS = 30_000;
const CATALOG_RETRY_MS = 10_000;
const CATALOG_TTL_MS = toMilliseconds({ minutes: 5 });
/** Codex ends at once with this when a session to resume can't be loaded, before sending anything. */
const RESUME_FAILED_ERROR = /thread\/resume failed/i;

/** Added to the system prompt. It never changes, so Codex isn't sent a new copy of the prompt because of it. */
function codexToolRules(worker: boolean, subagents: boolean): string {
  const imageRule = worker
    ? ''
    : ' native image generation when explicitly requested by the user (return the saved image path),';
  const delegation = !subagents ? '' : ' list_agent_models and native subagent tools for delegated tasks,';
  const chat = worker
    ? ''
    : ' You may use new_context when needed, clock.sleep for brief requested waits, request_user_input, request_user_input_async and send_message_to_user_async when available. Always include questions and important updates in the chat text. If input is unavailable, finish with the question and wait for the next user turn.';
  return `Use only the Logseq MCP tools configured for this turn, available native helpers (${CODEX_HELPERS.join(', ')}), tool_search for available tools,${imageRule}${delegation} and Codex's native web-search tool when the message says web search is on. Do not attempt to use shell, browser, computer or any other built-in tools.${chat}${!subagents ? '' : ` ${DELEGATION_RULES}`}`;
}

/** What a Codex turn says when the chosen Codex program isn't installed. */
export const CODEX_MISSING =
  'Codex is set up but its program is missing. Open Engine in the panel to pick the other Codex or see how to install it.';

/**
 * Codex through the user's local `codex` CLI and ChatGPT login.
 *
 * One process per turn; the conversation continues in a session that Codex saves in ~/.codex, next
 * to the user's own. It holds only what the bridge sent, already filtered for a cloud model, and
 * goes when the chat is deleted. The only tool it receives is this turn's authenticated Logseq MCP
 * server.
 */
export class CodexCliProvider implements Provider {
  readonly id = 'codex';
  readonly label = 'Codex (local CLI)';
  readonly locality = 'cloud' as const;
  /** Native hosted search, controlled per turn with `web_search`. Browser control remains unavailable in the CLI. */
  readonly webSearch = true;
  /** Codex's --image flag carries intentional user attachments. */
  readonly imageInput = true;
  readonly pdfInput = true;
  #dependencies: CodexCliOptions;
  readonly #live = new Map<string, { chatId: string; server: AppServerTurn }>();
  async steer(chatId: string, turnId: string, text: string) {
    const live = this.#live.get(turnId);
    return live?.chatId === chatId && live.server.steer(text);
  }
  #sessions: CodexSessions;
  #availability: { checkedAt: number; path: string; version: string | null; stamp: number | undefined } | null = null;
  #catalog: { expires: number; path: string; models: ModelInfo[]; error?: string } | null = null;

  get catalogError(): string | undefined {
    if (!this.#availability?.version) return CODEX_MISSING;

    const error = this.#catalog?.error;
    return error ? `${error} Retry shortly or choose Automatic with Auto effort.` : undefined;
  }

  constructor(dependencies: CodexCliOptions) {
    this.#dependencies = dependencies;
    this.#sessions = new CodexSessions(dependencies.store);
  }

  /** A resumed session only hears what came after its last reply, so what you shared needs a new one. */
  async onShared(chatId: string): Promise<void> {
    await this.#sessions.drop(chatId);
  }

  /** See removeUnusedCodexSessions. */
  async forget(retainedChatMetadata: ChatMeta[]): Promise<void> {
    const binaryPath = await this.#resolveBinary();
    await removeUnusedCodexSessions({ binaryPath, cwd: this.#dependencies.cwd }, retainedChatMetadata);
  }

  /** The program to run now, or null when the chosen Codex isn't installed. */
  async #resolveBinary(): Promise<string | null> {
    const configuredBinary = this.#dependencies.bin;
    return typeof configuredBinary === 'string' ? configuredBinary : configuredBinary().catch(() => null);
  }

  async models(): Promise<ModelInfo[]> {
    const binaryPath = await this.#resolveBinary();

    if (binaryPath === null) {
      this.#availability = null;
      return [];
    }

    const stamp = await stat(binaryPath).then(
      (file) => file.mtimeMs,
      () => undefined,
    );

    // A different program (an extension update, or the other source picked) is checked again at once.
    if (
      !this.#availability ||
      this.#availability.path !== binaryPath ||
      this.#availability.stamp !== stamp ||
      Date.now() - this.#availability.checkedAt > AVAILABILITY_TTL_MS
    ) {
      const previous = this.#availability;
      this.#availability = {
        stamp,
        checkedAt: Date.now(),
        path: binaryPath,
        version: await probeCodex(binaryPath, this.#dependencies.cwd, await this.#dependencies.catalogTimeout?.()),
      };
      if (previous?.version !== this.#availability.version || previous?.stamp !== stamp) this.#catalog = null;
    }

    if (!this.#availability.version) return [];

    const { models, error } = await this.#loadCatalog(binaryPath);
    const automatic = defaultModelFor(models);
    if (error) automatic.label += models.length ? ' (cached list)' : ' (model list unavailable)';

    return [automatic, ...models];
  }

  async #loadCatalog(binaryPath: string) {
    let cached = this.#catalog?.path === binaryPath ? this.#catalog : null;

    if (!cached || Date.now() >= cached.expires) {
      const result = await listCodexModels(
        binaryPath,
        this.#dependencies.cwd,
        await this.#dependencies.catalogTimeout?.(),
      );
      // Keep only previously validated choices from this binary during a failed refresh.
      cached =
        'models' in result
          ? { path: binaryPath, expires: Date.now() + CATALOG_TTL_MS, models: result.models }
          : {
              path: binaryPath,
              expires: Date.now() + CATALOG_RETRY_MS,
              models: cached?.models ?? [],
              error: result.error,
            };
      this.#catalog = cached;
    }

    return cached;
  }

  async runTurn(turnRequest: TurnRequest): Promise<TurnResult> {
    const { chatId, model } = turnRequest;
    const binaryPath = await this.#resolveBinary();
    if (binaryPath === null) return { stopReason: 'error', error: CODEX_MISSING };

    const session = await this.#sessions.current(chatId, model);
    let outcome = await this.#attemptTurn(turnRequest, binaryPath, session);

    if (outcome.isResumeFailure) {
      // The saved session is gone, for example deleted in Codex. Nothing was sent yet.
      await this.#sessions.drop(chatId);
      outcome = await this.#attemptTurn(turnRequest, binaryPath, null);
    }

    // A turn that broke off may have ended before Codex saved the pages it was sent.
    if (outcome.result.stopReason !== 'end') this.#dependencies.contextLost?.(chatId);

    return outcome.result;
  }

  async #attemptTurn(
    turnRequest: TurnRequest,
    binaryPath: string,
    session: CodexSession | null,
  ): Promise<CodexOutcome> {
    const { runDir, sessions } = this.#dependencies;
    const { chatId, turnId, mode, options, messages } = turnRequest;
    const {
      system: systemPrompt,
      prompt,
      passages,
      view,
      documents,
      available,
      subagents,
      unseenIndex,
    } = await this.#prepare(turnRequest, session);
    let files: CodexTurnFiles;

    try {
      const images = messages.slice(unseenIndex).flatMap((message) => messageImages(message));
      files = await writeTurnFiles({ runDir, turnId }, { systemPrompt, images });
      turnRequest.capture?.(view);
    } catch (error) {
      const message = `could not prepare the message for Codex: ${(error as Error).message}`;
      return { result: { stopReason: 'error', error: message } };
    }

    const mcpSession = sessions.create({
      ...(subagents ? {} : { passages }),
      pdfTools: documents,
      allowedTools: available,
      subagents,
      chatId,
      turnId,
      locality: this.locality,
      mode,
      auto: options?.auto,
    });

    try {
      return await this.#runCodex(turnRequest, {
        binaryPath,
        prompt,
        files,
        mcpSession,
        session,
        allowedTools: available,
      });
    } finally {
      sessions.revoke(mcpSession);
      await removeTurnFiles(files);
    }
  }

  async preview(request: TurnRequest) {
    return (await this.#prepare(request, await this.#sessions.current(request.chatId, request.model))).view;
  }

  async #prepare(turnRequest: TurnRequest, session: CodexSession | null) {
    const { mode, messages } = turnRequest;
    // A resumed session already holds the earlier messages and their images.
    const unseenIndex = session ? firstUnseenIndex(messages, this.id) : 0;
    const turnInfo = {
      ...turnInfoFor(this, turnRequest),
      ...cliBudget(turnRequest, this.id, session !== null),
      keepsContext: session !== null,
    };
    const documents = mode === 'worker' ? [] : pdfTools(messages, turnRequest.signal);
    const subagents = mode !== 'worker' && (await this.#dependencies.canDelegate());
    const rules = codexToolRules(mode === 'worker', subagents);
    const available = [...this.#dependencies.toolNames(mode, subagents), ...documents.map((tool) => tool.name)];
    const direct = [
      'In code mode, call Logseq tools directly as tools.mcp__lsq__<name>(args).',
      'Use supplied notes first. For precise edits request include_ids:true on the relevant outline. Use only tools present in this session. A tool limit or approval pause is not a successful change.',
      'Standalone tool discovery and internal calculations are allowed. Use only the listed Logseq tools for graph access.',
      `Logseq tool names: ${available.join(', ')}`,
      ...(available.includes('get_page')
        ? ['For a page title use text(await tools.mcp__lsq__get_page({title: "Page title"})) directly.']
        : []),
    ].join(' ');
    const assembled = compose(turnRequest, turnInfo, {
      base: await this.#dependencies.systemPrompt(turnInfo),
      extra: `\n\n${rules}\n${direct}`,
      attached: await renderAttachedNotes(turnRequest, turnInfo, this.#dependencies.renderContext),
      today: formatTodayLine(new Date(), turnRequest.web ? 'on' : 'off'),
      history: formatPriorConversation(messages, unseenIndex),
      suffix: documents.length ? pdfIndex(messages) : '',
      tools: '',
    });
    return { ...assembled, documents, available, subagents, unseenIndex };
  }

  async #runCodex(request: TurnRequest, run: CodexRun): Promise<CodexOutcome> {
    const home = await isolatedHome(this.#dependencies.runDir, createCodexProcessEnvironment());

    try {
      const server = this.#createProcess(request, run, home);

      if (server instanceof AppServerTurn && !request.mode) {
        this.#live.set(request.turnId, { chatId: request.chatId, server });
      }

      return await this.#readTurn(request, run, server);
    } finally {
      this.#live.delete(request.turnId);
      if (home) await rm(home, { recursive: true, force: true });
    }
  }

  async #readTurn(request: TurnRequest, run: CodexRun, process: CliTurnProcess): Promise<CodexOutcome> {
    const { chatId, model, signal, emit } = request;
    const reporter = new ModelCallReporter(emit);
    const startedAt = Date.now();
    reporter.start({ provider: this.id, model });
    let sessionRecord = Promise.resolve();
    const reader = new CodexEventReader({
      version: this.#availability?.path === run.binaryPath ? this.#availability.version : 'unknown',
      request,
      reporter,
      subagents: run.mcpSession.subagents === true,
      allowedToolNames: run.allowedTools,
      sessionStarted: (sessionId) => {
        sessionRecord = this.#sessions
          .remember(chatId, sessionId)
          .catch(() => process.stop('could not save the Codex session of this chat'));
      },
      fail: (reason) => process.fail(reason),
      stop: (reason) => {
        if (process.failure !== null) return;

        log.warn('Codex event rejected', {
          version: this.#availability?.path === run.binaryPath ? this.#availability.version : 'unknown',
          resumed: !!run.session,
          web: request.web,
          reason,
        });
        process.stop(reason);
      },
    });
    const exitCode = await process.run(
      (event) => reader.receive(event as CodexEvent),
      () => reader.invalidJson(),
    );
    await sessionRecord;
    const turnUsage = usageSince(reader.usage, run.session?.usage);
    const usage = turnUsage ? { usage: turnUsage } : {};

    if (signal.aborted) {
      reporter.end({ ok: false, ...usage, error: 'cancelled' });
      return { result: { stopReason: 'cancelled', ...usage } };
    }

    if (process.failure !== null) {
      reporter.end({ ok: false, ...usage, error: 'provider_error' });
      return { result: { stopReason: 'error', error: process.failure, ...usage } };
    }

    if (!reader.isComplete) {
      reporter.end({ ok: false, ...usage, error: 'incomplete_stream' });
      const error = `codex exited (${String(exitCode)}) without completing${process.errorTail}`;
      const isResumeFailure =
        run.session !== null && reader.sessionId === undefined && RESUME_FAILED_ERROR.test(process.errorTail);
      return { result: { stopReason: 'error', error, ...usage }, isResumeFailure };
    }

    await this.#keepSession(request, reader, startedAt);
    reporter.end({ ok: true, ...usage });
    return { result: { stopReason: 'end', ...usage } };
  }

  #createProcess(
    { model, effort, web, mode, signal }: TurnRequest,
    run: CodexRun,
    home: string | null,
  ): CliTurnProcess {
    const { bridgeUrl, cwd } = this.#dependencies;
    const args: CodexArgsOptions = {
      bridgeUrl: bridgeUrl(),
      allowedTools: run.allowedTools,
      model,
      effort,
      web,
      subagents: run.mcpSession.subagents === true,
      imageGeneration: mode !== 'worker',
      systemPromptFile: run.files.systemPromptFile,
      imagePaths: run.files.imagePaths,
      resumeSessionId: run.session?.id,
    };
    const environment = createCodexProcessEnvironment(run.mcpSession.token);
    const options = {
      name: 'codex',
      binaryPath: run.binaryPath,
      cwd,
      environment,
      input: run.prompt,
      signal,
      maxStderrCharacters: MAX_STDERR_CHARS,
    };

    if (home) {
      environment.CODEX_HOME = home;
      environment.HOME = home;
      return new AppServerTurn(options, args);
    }

    return new CliTurnProcess({ ...options, commandArguments: codexArgs(args) });
  }

  /** The next message continues in this session. */
  async #keepSession({ chatId, model }: TurnRequest, reader: CodexEventReader, startedAt: number): Promise<void> {
    const { sessionId, usage } = reader;
    if (sessionId === undefined) return;

    await this.#sessions.keep(chatId, { id: sessionId, model, ...(usage ? { usage } : {}) });

    if (reader.contextChanged || (await wasCompactedSince(sessionId, startedAt))) {
      this.#dependencies.contextLost?.(chatId);
    }
  }
}

type CodexRun = {
  binaryPath: string;
  prompt: string;
  files: CodexTurnFiles;
  mcpSession: McpSession;
  allowedTools: string[];
  /** The saved session to continue, or null for a new one. */
  session: CodexSession | null;
};

/** `isResumeFailure`: the saved session couldn't be loaded, so nothing was sent or answered. */
type CodexOutcome = { result: TurnResult; isResumeFailure?: boolean };
