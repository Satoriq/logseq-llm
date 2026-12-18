/** Bridge compatibility exports; the browser-safe memory boundary lives in core. */
export {
  DEFAULT_MEMORY_WORDS,
  MAX_MEMORY_CHARS,
  MEMORY_WORD_CHOICES,
  memoryForPrompt,
  memoryOffSection,
  MemoryPage,
  memoryPromptSection as memorySection,
  parseMemoryToolOutput as parse,
} from '../../../../core/src/memory/memory-page.ts';
export type {
  MemoryCacheEntry,
  MemoryPageOptions,
  MemoryState,
  MemoryView,
} from '../../../../core/src/memory/memory-page.ts';
