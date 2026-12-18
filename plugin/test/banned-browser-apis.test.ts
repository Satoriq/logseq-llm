import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// 2026-12-01: right after a probe called Chrome's built-in AI `.availability()`
// (LanguageModel, Translator, Summarizer) and `SpeechRecognition.available()`,
// Logseq's page stopped answering DevTools. Not proven to be the cause (an open
// DevTools pause is the other suspect), so the plugin never touches these APIs
// until they are proven safe. See docs/HANDOFF.md §7.
const BANNED =
  /\b(?:LanguageModel|Translator|Summarizer|LanguageDetector|(?:webkit)?SpeechRecognition)\b|\bai\.(?:languageModel|translator|summarizer)\b/;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx|js|mjs|css|html)$/.test(entry.name) ? [path] : [];
  });

test("the plugin never calls Chrome's built-in AI or speech recognition APIs", () => {
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const hits = sourceFiles(src).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) => (BANNED.test(line) ? [`${file.slice(src.length + 1)}:${i + 1}: ${line.trim()}`] : [])),
  );
  assert.deepEqual(hits, []);
});
