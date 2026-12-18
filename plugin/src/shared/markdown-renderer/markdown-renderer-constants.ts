export const MARKDOWN_CLASS = {
  chip: 'lsai-chip',
  tableWrap: 'lsai-table-wrap',
  table: 'lsai-table',
  mermaidFallback: 'lsai-mermaid-fallback',
  mermaidFallbackTitle: 'lsai-mermaid-fallback-title',
  pre: 'lsai-pre',
  code: 'lsai-code',
  muted: 'lsai-muted',
  url: 'lsai-url',
  heading: 'lsai-h',
  list: 'lsai-list',
  quote: 'lsai-quote',
} as const;

export const MARKDOWN_LIMIT = {
  /** Model headings start at h3 so they never outrank the panel's own. */
  headingLevelOffset: 2,
  maxHeadingLevel: 6,
  maxListDepth: 6,
  listIndentEm: 1.1,
  spacesPerListLevel: 2,
} as const;

export const MARKDOWN_TEXT = {
  blockChip: '↗ block',
  openBlock: (uuid: string) => `Open block ${uuid}`,
  openPage: (title: string) => `Open page "${title}"`,
  image: (alt: string) => `[image: ${alt || 'no description'}]`,
  linkChip: (label: string) => `${label} ↗`,
  linkUrl: (url: string) => ` (${url})`,
  openUrl: (url: string) => `Open ${url} in your browser`,
  mermaidUnsupported: 'Mermaid source (this diagram type is not supported yet)',
} as const;
