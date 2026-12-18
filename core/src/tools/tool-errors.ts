/** Stable, user-facing tool-boundary messages shared by both runtime writers. */
export const TOOL_ERROR = {
  writesNeedPanel: 'Writes need the Logseq AI panel, where you approve them.',
  blockUuid: '"uuid" must be a block uuid',
  argumentsNotObject: 'the arguments must be a JSON object.',
  unknownTool: (name: string) => `there is no tool called "${name}". Use one of the tools you were given.`,
  stoppedAtBannedWords:
    'The user stopped this request at a banned-words review. Nothing from this result was sent. Stop here and do not retry.',
} as const;
