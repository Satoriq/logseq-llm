import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

import { panelSideClass } from '../src/app/panel-mount/panel-mount-constants.ts';
import { outcomeClass } from '../src/chat/approval-cards/approval-cards-constants.ts';
import { attachmentKindClass } from '../src/chat/attachment-tray/attachment-tray-constants.ts';
import { traceStatusClass } from '../src/chat/turn-inspector/turn-inspector-constants.ts';
import { splitClassName } from '../src/panel/panel-shell/panel-shell-constants.ts';

// Command IDs, the panel ID, and unstyled hooks. Exact equality also catches obsolete exceptions.
const unstyled = [
  'activity-detailed',
  'after',
  'api-key-label',
  'api-key-link',
  'api-keys',
  'ask-selection',
  'ban-accept',
  'ban-deny',
  'ban-send',
  'banned',
  'chat-notification',
  'engine-modal-wrap',
  'gpu-readiness',
  'local-model-box',
  'native-model-hint',
  'native-rag-build',
  'outline-row',
  'panel',
  'plugin-engine-chat',
  'plus',
  'privacy',
  'rules-reset',
  'rules-save',
  'side-toggle',
  'streaming',
  'toggle',
  'user-text',
  'user-turn',
  'write-no',
].map((name) => 'lsai-' + name);

const source = new URL('../src/', import.meta.url);
const styles = new URL('styles/', source);
const read = (file: URL) => readFileSync(file, 'utf8');

function classLiterals(): Set<string> {
  const classes = new Set<string>([
    ...(['left', 'right', 'top', 'bottom'] as const).map(panelSideClass),
    ...(['applied', 'aborted', 'failed', 'rejected'] as const).map(outcomeClass),
    ...(['cancelled', 'error', 'rejected', 'running', 'skipped'] as const).map(traceStatusClass),
    attachmentKindClass('image'),
    ...['row', 'col'].flatMap((direction) => splitClassName(direction).split(' ')),
  ]);
  for (const path of readdirSync(source, { recursive: true })) {
    if (!path.endsWith('.ts')) continue;
    const text = read(new URL(path, source));
    if (!text.includes('lsai-')) continue;
    function visit(node: ts.Node): void {
      if (ts.isStringLiteralLike(node)) {
        for (const word of node.text.split(/\s+/)) {
          if (/^lsai-[\w-]+$/.test(word)) classes.add(word);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest));
  }
  return classes;
}

// Mirror webpack's asset/source loader and inspect the same concatenated CSS as the panel.
async function panelCss(): Promise<string> {
  const files = readdirSync(styles).filter((name) => name.endsWith('.css'));
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (!url.startsWith(styles.href) || !url.endsWith('.css')) return nextLoad(url, context);
      return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(read(new URL(url))) };
    },
  });
  try {
    const { default: css } = await import('../src/styles/panel-theme.ts');
    for (const file of files) {
      const part = read(new URL(file, styles));
      assert.ok(css.includes(part), file + ' must be included in the panel');
      assert.equal(css.indexOf(part), css.lastIndexOf(part), file + ' must only ship once');
    }
    return css.replace(/\/\*[\s\S]*?\*\//g, '');
  } finally {
    hooks.deregister();
  }
}

test('the panel ships every stylesheet and class names agree in both directions', async () => {
  const css = await panelCss();
  const layers = new Set(Array.from(css.matchAll(/(--lsai-z-[\w-]+):/g), (match) => match[1]));
  for (const [, value] of css.matchAll(/z-index:\s*([^;]+);/g)) {
    const token = /^var\((--lsai-z-[\w-]+)\)$/.exec(value!)?.[1];
    assert.ok(token && layers.has(token), value);
  }
  const selectors = new Set(Array.from(css.matchAll(/\.(lsai-[\w-]+)/g), (match) => match[1]!));
  const literals = classLiterals();
  assert.deepEqual([...literals.difference(selectors)].sort(), unstyled.sort());
  assert.deepEqual([...selectors.difference(literals)].sort(), []);
});
