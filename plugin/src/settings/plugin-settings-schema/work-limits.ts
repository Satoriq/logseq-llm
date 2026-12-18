import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import { WORK_DEFAULTS } from '../../../../core/src/contracts/work-limits.ts';
import type { LimitKey } from '../../../../core/src/contracts/work-limits.ts';
import { settingHeading } from './settings-sections.ts';

const fields: Record<LimitKey, [string, string]> = {
  apiToolRounds: [
    'Paid API rounds per turn',
    'After this many rounds, choose Continue for another group or Stop. A round may call multiple tools. Set 0 for unlimited rounds. Additional rounds can incur charges.',
  ],
  apiTimeMinutes: [
    'Paid API timeout in minutes',
    'Use 0 for the existing Bridge setting (initially 60), or 1–1440. By default a warning lets the same reply keep running.',
  ],
  stopAtApiTimeout: [
    'Stop paid replies at the timeout',
    'When enabled, the reply stops unless you choose Continue. CLI replies have no overall deadline.',
  ],
  consultationWaitSeconds: [
    'Cloud consultation warning in seconds',
    'Warn while a cloud model is still answering a question from a local model. Set 0 for no warning. Stop cancels the request.',
  ],
  retryAttempts: [
    'Retries after temporary failures',
    'Additional attempts for timed-out reads and temporary API errors before streaming. Set 0 to disable. An ambiguous write is never automatically repeated.',
  ],
  bridgeWaitSeconds: [
    'Bridge response timeout in seconds',
    'Wait for a panel request. Read requests can retry. A running model continues independently.',
  ],
  graphWaitSeconds: [
    'Logseq CLI timeout in seconds',
    'Use 0 for the configured CLI timeout (normally 15 seconds). Graph mutations are never automatically retried.',
  ],
  catalogWaitSeconds: [
    'Model discovery timeout in seconds',
    'Use 0 for provider defaults. Raise this if loading a large model list takes too long.',
  ],
  cliWindowTokens: [
    'Claude and Codex context budget in tokens',
    'Use 0 for automatic detection. A smaller number reserves more space. This does not change the provider’s window.',
  ],
  toolPercent: [
    'Graph read result (% of CLI context)',
    'Maximum estimated share for each graph read in Claude or Codex. Use 0 to leave the size to the CLI. Several reads can fill the window and cause compaction.',
  ],
  attachedPercent: [
    'Attached notes (% of CLI context)',
    'Estimated share for selected pages and blocks. Set 0 to omit attached content. Keep room for history, instructions and replies.',
  ],
  cliMemoryWords: [
    'Claude and Codex memory words',
    '0 uses the Memory setting. A positive number replaces the word budget when memory is enabled. The context percentage still applies.',
  ],
  memoryPercent: [
    'Memory (% of CLI context)',
    'Additional ceiling on the memory word setting. Set 0 to omit automatic memory. The memory and attached notes percentages must total less than 100.',
  ],
  contextItems: [
    'Selected pages and blocks per message',
    '0 removes the count limit. The context budget still applies.',
  ],
  queueSize: [
    'Pending messages per chat',
    '0 removes the queue count limit. Queued attachments use memory and disk space.',
  ],
  resourceWarningGB: [
    'Bridge resource warning in GB',
    'Warn when the Bridge process or its chat files reach this size. Use 0 to disable warnings. No conversations are deleted.',
  ],
};

function controls(...keys: LimitKey[]): SettingSchemaDesc[] {
  return keys.map((key) => ({
    key,
    title: fields[key][0],
    description: fields[key][1],
    type: key === 'stopAtApiTimeout' ? 'boolean' : 'number',
    default: WORK_DEFAULTS[key],
  }));
}

export function workLimitSettings(): SettingSchemaDesc[] {
  return [
    settingHeading('headingWorkLimits', [
      'Limits and timeouts · Chat queue and selections',
      'Changes apply to new messages.',
    ]),
    ...controls('queueSize', 'contextItems'),
    settingHeading('headingContextLimits', [
      'Claude and Codex context',
      'Choose how much space notes, graph results and memory can use.',
    ]),
    ...controls('cliWindowTokens', 'attachedPercent', 'toolPercent', 'cliMemoryWords', 'memoryPercent'),
    settingHeading('headingApiLimits', [
      'Paid API calls',
      'Continuing a reply or retrying a request can incur additional charges.',
    ]),
    ...controls('apiToolRounds', 'apiTimeMinutes', 'stopAtApiTimeout', 'consultationWaitSeconds'),
    settingHeading('headingConnectionLimits', ['Connection timeouts and retries', '']),
    ...controls('bridgeWaitSeconds', 'graphWaitSeconds', 'catalogWaitSeconds', 'retryAttempts'),
    settingHeading('headingResources', ['Bridge memory and disk usage', '']),
    ...controls('resourceWarningGB'),
  ];
}
