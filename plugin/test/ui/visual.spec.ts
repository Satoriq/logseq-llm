import { expect, test } from '@playwright/test';

const states = ['empty', 'working', 'detailed', 'review', 'queued', 'cancelling', 'complete', 'error'] as const;
const widths = [
  { label: 'rail', width: 420, height: 800, fixture: 'rail' },
  { label: 'wide', width: 1100, height: 800, fixture: 'wide' },
] as const;

for (const theme of ['dark', 'light'] as const) {
  for (const viewport of widths) {
    for (const state of states) {
      test(`${theme} ${viewport.label} ${state}`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        // A run shows how long it has taken: one fixed clock keeps those seconds the same.
        await page.clock.setFixedTime(new Date(1_794_000_000_000));
        await page.goto(`/harness.html?state=${state}&theme=${theme}&width=${viewport.fixture}`);
        await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
        if (state === 'empty') await expect(page.locator('.lsai-empty')).toBeVisible();
        await expect(page.locator('.lsai-bridge-status')).toHaveCount(0);
        await expect(page.getByRole('button', { name: /Engine: Bridge/ })).toBeVisible();
        await expect(page.locator('.lsai-permission')).toContainText('Review changes');
        // Let the browser paint the final grid geometry after the fixture signals that its
        // asynchronous view has mounted; otherwise a first locator screenshot can race it.
        await page.waitForTimeout(100);
        await expect(page.locator('#lsai-panel')).toHaveScreenshot(`${theme}-${viewport.label}-${state}.png`, {
          animations: 'disabled',
          caret: 'hide',
          // A one-percent allowance let a whole low-contrast palette change look "green" while
          // retaining stale reference images. These deterministic fixtures can be much stricter.
          maxDiffPixelRatio: 0.0001,
        });
      });
    }
  }
}

test('an empty chat stays at the top of a tall panel', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1600 });
  await page.goto('/harness.html?state=empty&theme=light&width=wide');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const placement = await page.locator('.lsai-empty').evaluate((empty) => {
    const log = empty.parentElement as HTMLElement;
    const emptyRect = empty.getBoundingClientRect();
    const logRect = log.getBoundingClientRect();
    return { offset: emptyRect.top - logRect.top, paddingTop: Number.parseFloat(getComputedStyle(log).paddingTop) };
  });
  expect(placement.offset).toBeCloseTo(placement.paddingTop, 1);
});

test('clicking Engine opens Bridge status and restart controls', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.getByRole('button', { name: /Engine: Bridge/ }).click();
  await expect(page.locator('.lsai-engine-modal')).toBeVisible();
  await expect(page.locator('.lsai-engine-modal')).toContainText('Bridge service');
  await expect(page.getByRole('button', { name: 'Restart Bridge' })).toBeVisible();
});

test('keyboard focus remains visible and motion has a no-animation fallback', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/harness.html?state=review&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toBeVisible();
  await expect(page.locator('#lsai-panel')).toHaveScreenshot('dark-rail-review-reduced-motion.png', { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.01 });
});

test('the header plus opens a new chat beside the chats toggle', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await expect(page.locator('.lsai-tab')).toHaveCount(1);
  await page.locator('.lsai-head-new').click();
  await expect(page.locator('.lsai-tab')).toHaveCount(2);
  await expect(page.locator('.lsai-tab').last()).toHaveAttribute('aria-selected', 'true');
});

test('the composer stages dropped text files and pasted images locally', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const composer = page.locator('.lsai-composer');
  await composer.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['# A local Markdown note'], 'notes.md', { type: 'text/markdown' }));
    element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(page.locator('.lsai-attachment-file .lsai-attachment-name')).toHaveText('notes.md');
  await expect(page.locator('.lsai-send')).toBeEnabled();

  await page.locator('.lsai-input').evaluate((element) => {
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0));
    transfer.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  });
  await expect(page.locator('.lsai-attachment-image .lsai-attachment-name')).toHaveText('pasted.png');
  await expect(page.locator('.lsai-attachment-preview')).toHaveAttribute('src', /^data:image\/png;base64,/);
});

test('the single model picker labels Bridge Ollama and CLI choices by source', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.locator('.lsai-model').click();
  await expect(page.locator('.lsai-pop-group').filter({ hasText: 'Bridge · Ollama' })).toHaveCount(1);
  await page.locator('.lsai-pop-item[data-value="ollama/gemma4:12b"]').click();
  await expect(page.getByRole('button', { name: 'Engine: Bridge · Ollama' })).toBeVisible();
  await page.locator('.lsai-model').click();
  await page.locator('.lsai-pop-item[data-value="claude/opus"]').click();
  await expect(page.getByRole('button', { name: 'Engine: Bridge CLI' })).toBeVisible();
});

test('a new tab switches between browser-local and Bridge models from the same picker', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');

  await page.locator('.lsai-model').click();
  await expect(page.locator('.lsai-pop-group').filter({ hasText: 'Browser-local · Hugging Face' })).toHaveCount(1);
  await page.locator('.lsai-pop-item[data-value="native-huggingface/onnx-community/Qwen3.5-0.8B-ONNX"]').click();
  await expect(page.getByRole('button', { name: 'Engine: Browser local' })).toBeVisible();
  await expect(page.locator('.lsai-input')).toHaveAttribute('placeholder', 'Message local Plugin engine…');

  await page.locator('.lsai-model').click();
  await page.locator('.lsai-pop-item[data-value="claude/opus"]').click();
  await expect(page.getByRole('button', { name: 'Engine: Bridge CLI' })).toBeVisible();
  await expect(page.locator('.lsai-input')).toHaveAttribute('placeholder', 'Message Logseq AI…');
});

test('web search is a dedicated composer control and explains when a model cannot use it', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const controls = await page.locator('.lsai-composer .lsai-actions > button').evaluateAll((buttons) => buttons.map((button) => button.className));
  expect(controls.findIndex((classes) => classes.includes('lsai-plus'))).toBeLessThan(controls.findIndex((classes) => classes.includes('lsai-web')));
  expect(controls.findIndex((classes) => classes.includes('lsai-web'))).toBeLessThan(controls.findIndex((classes) => classes.includes('lsai-chat-config')));

  const web = page.locator('.lsai-web');
  await expect(web).toBeEnabled();
  await expect(web).toHaveAttribute('aria-pressed', 'true');
  await web.click();
  await expect(web).toHaveAttribute('aria-pressed', 'false');
  await expect(web).not.toHaveClass(/lsai-on/);
  await page.locator('.lsai-plus').click();
  await expect(page.locator('.lsai-pop')).not.toContainText('Web search');

  await page.locator('.lsai-model').click();
  await page.locator('.lsai-pop-item[data-value="ollama/gemma4:12b"]').click();
  await expect(web).toBeDisabled();
  await expect(web).toHaveAttribute('aria-pressed', 'false');
  await expect(web).toHaveAttribute('title', /unavailable for Ollama/);
});

test('the Context picker keeps left and right page choices separate', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=wide');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');

  const contextButton = page.getByRole('button', { name: 'Choose current-page and right-sidebar context' });
  await contextButton.click();
  const picker = page.locator('.lsai-context-pop');
  await expect(picker).toBeVisible();
  await expect(picker).toContainText('What pages Claude should know about starting from next message, updates included.');
  await expect(picker).toContainText('Page blocks allowed by your privacy rules');
  await expect(picker).toContainText('Left page');
  await expect(picker).toContainText('Right pages');
  await expect(picker).toContainText('Open side page');
  await expect(picker).toContainText('Collapsed side page (collapsed)');
  await expect(page.locator('.lsai-context-right')).toHaveCSS('border-left-width', '1px');

  const switches = picker.getByRole('switch');
  await expect(switches).toHaveCount(5);
  await expect(switches.nth(0)).toHaveAttribute('aria-checked', 'true');
  await expect(switches.nth(1)).toHaveAttribute('aria-checked', 'false');
  await expect(switches.nth(2)).toHaveAttribute('aria-checked', 'true');
  await expect(switches.nth(3)).toHaveAttribute('aria-checked', 'false');
  await expect(switches.nth(4)).toHaveAttribute('aria-checked', 'false');
  await expect(contextButton).toHaveAttribute('aria-expanded', 'true');

  await switches.nth(1).click();
  await switches.nth(4).click();
  await expect(picker).toBeVisible();
  await expect(switches.nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(switches.nth(4)).toHaveAttribute('aria-checked', 'true');

  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(contextButton).toHaveAttribute('aria-expanded', 'false');
  await contextButton.click();
  await expect(picker.getByRole('switch').nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(picker.getByRole('switch').nth(4)).toHaveAttribute('aria-checked', 'true');
});

test('Global prompt has a top-level way back to the chat', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.locator('.lsai-side-toggle').click();
  await page.getByRole('button', { name: 'Global prompt' }).click();
  const instructions = page.locator('.lsai-instr');
  await expect(instructions).toBeVisible();
  const back = instructions.getByRole('button', { name: 'Back to chat' });
  await expect(back).toBeVisible();
  await back.click();
  await expect(instructions).toBeHidden();
  await expect(page.locator('.lsai-area')).toBeVisible();
});

test('Markdown tables and common Mermaid diagrams render without a library, while source metadata stays horizontal', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dispatch = (seq: number, type: string, data: Record<string, unknown>) =>
    page.evaluate(([s, t, d]) => {
      type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
      (window as FixtureWindow).__lsaiFixture?.dispatch({ seq: s, epoch: 'fixture-epoch', type: t, ts: 1_794_000_000_000 + Number(s), turnId: 'fixture-turn', data: d });
    }, [seq, type, data] as const);

  await dispatch(1, 'rag.context', {
    sources: [
      { uuid: '11111111-1111-1111-1111-111111111111', label: 'Long source one' },
      { uuid: '22222222-2222-2222-2222-222222222222', label: 'Long source two' },
    ],
  });
  await dispatch(2, 'text.delta', {
    text:
      '| Model | RAM |\n| :--- | ---: |\n| Qwen 0.6B | 8 GB |\n\n```mermaid\nflowchart TD\n  A[Question] --> B{Relevant?}\n  B -->|Yes| C[Answer]\n```\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: Check context\n  Bob-->>Alice: Ready\n```',
  });
  await dispatch(3, 'turn.end', { stopReason: 'end' });

  const table = page.locator('.lsai-table');
  await expect(table).toHaveCount(1);
  await expect(table).toContainText('Qwen 0.6B');
  await expect(table.locator('th').nth(1)).toHaveCSS('text-align', 'right');
  const diagrams = page.locator('.lsai-mermaid-svg');
  await expect(diagrams).toHaveCount(2);
  await expect(diagrams.nth(0)).toHaveAttribute('role', 'img');
  await expect(diagrams.nth(0)).toContainText('Question');
  await expect(diagrams.nth(0)).toContainText('Answer');
  await expect(diagrams.nth(1)).toHaveAttribute('aria-label', 'Mermaid sequence diagram');
  await expect(diagrams.nth(1)).toContainText('Alice');
  await expect(diagrams.nth(1)).toContainText('Ready');

  const metadata = page.locator('.lsai-reply-meta');
  const geometry = await metadata.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  expect(geometry.width).toBeGreaterThan(45);
  expect(geometry.height).toBeLessThanOrEqual(24);
  await expect(page.locator('.lsai-rag-sources-title')).toBeVisible();
});

test('a starting run has no empty activity divider or inactive chevron', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await expect(page.locator('.lsai-run-trace')).toBeHidden();
  await expect(page.locator('.lsai-run-head')).toBeDisabled();
});

test('the turn inspector shows timings and context use without rendering trace text', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.evaluate(() => {
    type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
    (window as FixtureWindow).__lsaiFixture?.dispatch({
      seq: 1,
      epoch: 'fixture-epoch',
      type: 'turn.trace',
      ts: 1_794_000_000_500,
      turnId: 'fixture-turn',
      data: {
        trace: {
          version: 1,
          chatId: 'fixture-chat',
          turnId: 'fixture-turn',
          provider: 'ollama',
          model: 'qwen3-embedding:0.6b',
          locality: 'local',
          effort: 'auto',
          startedAt: 1_794_000_000_000,
          durationMs: 6_800,
          steps: [
            { id: 'retrieval', kind: 'retrieval', operation: 'retrieve_notes', status: 'ok', startedAt: 1_794_000_000_000, durationMs: 240, label: 'private note title' },
            {
              id: 'model:chat-1',
              kind: 'model',
              operation: 'chat',
              status: 'ok',
              startedAt: 1_794_000_000_300,
              durationMs: 6_200,
              ttftMs: 5_000,
              usage: { inputTokens: 1_200, outputTokens: 80, cacheReadTokens: 900 },
              counts: { contextTokens: 1_200, contextWindowTokens: 4_096 },
              prompt: 'private prompt text',
            },
          ],
        },
      },
    });
  });
  const inspector = page.locator('.lsai-turn-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('Turn inspector');
  await expect(inspector).toContainText('Model response');
  await expect(inspector).toContainText('first token 5s');
  await expect(inspector).toContainText('1,200 in');
  await expect(inspector).toContainText('Local context 1,200 / 4,096 tokens (29%)');
  await expect(inspector.locator('.lsai-turn-context-meter')).toHaveAttribute('aria-valuenow', '1200');
  await expect(inspector).not.toContainText('private note title');
  await expect(inspector).not.toContainText('private prompt text');

  const contextButton = page.getByRole('button', { name: /Context: 1,200 of 4,096 tokens/ });
  await expect(contextButton).toContainText('Context 1.2k');
  await contextButton.click();
  const contextPopover = page.locator('.lsai-run-context-pop');
  await expect(contextPopover).toContainText('1,200 / 4,096 tokens');
  await expect(contextPopover.locator('[role="meter"]')).toHaveAttribute('aria-valuenow', '1200');
  await page.keyboard.press('Escape');
  await expect(contextPopover).toBeHidden();
});

test('empty thinking markers do not create a blank reasoning card', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=working&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await expect(page.locator('.lsai-thinking')).toBeHidden();
});

test('the current action group opens, then folds when work moves on', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dispatch = (seq: number, type: string, data: Record<string, unknown>) =>
    page.evaluate(([s, t, d]) => {
      type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
      (window as FixtureWindow).__lsaiFixture?.dispatch({ seq: s, epoch: 'fixture-epoch', type: t, ts: 1_794_000_000_000 + Number(s), turnId: 'fixture-turn', data: d });
    }, [seq, type, data] as const);
  const steps = page.locator('.lsai-steps');
  const rows = steps.locator('.lsai-step');

  await dispatch(1, 'tool.start', { callId: 'search', name: 'searching', label: 'searching pages "sprint"' });
  await expect(steps).toHaveClass(/lsai-steps-expanded/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toBeVisible();
  await expect(rows.first().locator('.lsai-step-icon')).toHaveCount(1);
  await dispatch(2, 'tool.end', { callId: 'search', ok: true });
  await expect(rows.first()).toBeVisible();

  await dispatch(3, 'thinking.delta', { text: 'I found the relevant pages.' });
  await expect(steps).toHaveClass(/lsai-collapsed/);
  await expect(rows.first()).toBeHidden();
  await expect(steps.locator('.lsai-steps-head')).toHaveText('1 action');

  await dispatch(4, 'tool.start', { callId: 'read', name: 'reading', label: 'reading page "Sprint 1"' });
  await expect(steps).toHaveClass(/lsai-steps-expanded/);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toBeVisible();
  await expect(rows.nth(1)).toBeVisible();

  await dispatch(5, 'text.delta', { text: 'Here is the summary.' });
  const answer = page.locator('.lsai-answer').last();
  await expect(answer).toBeVisible();
  await expect(answer).toContainText('Here is the summary.');
  await expect(page.locator('.lsai-run .lsai-body')).toHaveCount(0);
  await expect(steps).toHaveClass(/lsai-collapsed/);
  await expect(rows.nth(0)).toBeHidden();
  await expect(rows.nth(1)).toBeHidden();
  await steps.locator('.lsai-steps-head').click();
  await expect(steps).toHaveClass(/lsai-steps-expanded/);
  await expect(rows.nth(0)).toBeVisible();
  await expect(rows.nth(1)).toBeVisible();
});

test('retrieved sources start folded and can be opened', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dispatch = (seq: number, type: string, data: Record<string, unknown>) =>
    page.evaluate(([s, t, d]) => {
      type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
      (window as FixtureWindow).__lsaiFixture?.dispatch({ seq: s, epoch: 'fixture-epoch', type: t, ts: 1_794_000_000_000 + Number(s), turnId: 'fixture-turn', data: d });
    }, [seq, type, data] as const);

  await dispatch(1, 'rag.context', {
    sources: [
      { uuid: '11111111-1111-1111-1111-111111111111', label: 'Project roadmap' },
      { uuid: '22222222-2222-2222-2222-222222222222', label: 'Design review' },
    ],
  });
  await dispatch(2, 'text.delta', { text: 'Here is the summary.' });
  await dispatch(3, 'turn.end', { stopReason: 'end' });

  const sources = page.locator('.lsai-rag-sources');
  const title = sources.locator('.lsai-rag-sources-title');
  const chips = sources.locator('.lsai-rag-source');
  await expect(title).toHaveAttribute('aria-expanded', 'false');
  await expect(chips).toHaveCount(2);
  await expect(chips.first()).toBeHidden();

  await title.click();
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  await expect(chips.nth(0)).toBeVisible();
  await expect(chips.nth(1)).toBeVisible();
});

test('thinking activity stays bounded and a long draft grows before it scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=working&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const thinking = page.locator('.lsai-thinking');
  await expect(thinking).toBeHidden();

  for (let pass = 0; pass < 8; pass += 1) {
    await page.evaluate((index) => {
      type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
      const dispatch = (window as FixtureWindow).__lsaiFixture?.dispatch;
      const seq = 20 + index * 2;
      dispatch?.({
        seq,
        epoch: 'fixture-epoch',
        type: 'thinking.delta',
        ts: 1_794_000_000_000 + seq * 100,
        turnId: 'fixture-turn',
        data: { text: `Reasoning pass ${index + 1}. ` },
      });
      dispatch?.({
        seq: seq + 1,
        epoch: 'fixture-epoch',
        type: 'tool.start',
        ts: 1_794_000_000_000 + (seq + 1) * 100,
        turnId: 'fixture-turn',
        data: { callId: `thinking-pass-${index}`, name: 'reading', label: 'reading context' },
      });
    }, pass);
  }
  await expect(thinking).toBeVisible();
  await expect(thinking.locator('.lsai-thinking-row')).toHaveCount(5);
  expect(await thinking.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(112);

  const input = page.locator('.lsai-input');
  await input.fill(Array.from({ length: 12 }, (_, index) => `Draft line ${index + 1}`).join('\n'));
  const draft = await input.evaluate((el) => {
    const textarea = el as HTMLTextAreaElement;
    return { clientHeight: textarea.clientHeight, scrollHeight: textarea.scrollHeight, overflowY: getComputedStyle(textarea).overflowY };
  });
  expect(draft.overflowY).toBe('auto');
  expect(draft.scrollHeight).toBeGreaterThan(draft.clientHeight);
  expect(draft.clientHeight).toBeLessThanOrEqual(136);
});

test('a cropped tab reveals its full title on hover', async ({ page }) => {
  await page.setViewportSize({ width: 150, height: 800 });
  await page.goto('/harness.html?state=complete&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const tab = page.locator('.lsai-tab').first();
  await expect.poll(() => tab.locator('.lsai-tab-label').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await tab.hover();
  await expect(page.locator('.lsai-tab-hover')).toHaveText('Review current page');
  await expect(tab).toHaveAttribute('aria-label', 'Review current page');
  await page.locator('.lsai-head').hover();
  await expect(page.locator('.lsai-tab-hover')).toBeHidden();
});

test('composer focus is quiet and its changing status row never changes height', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const composer = page.locator('.lsai-composer');
  const under = page.locator('.lsai-under');
  const before = await composer.evaluate((el) => el.getBoundingClientRect().toJSON());
  await page.locator('.lsai-composer .lsai-input').focus();
  const after = await composer.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return { top: rect.top, height: rect.height, transitionDuration: style.transitionDuration, boxShadow: style.boxShadow };
  });
  expect(after.top).toBeCloseTo(before.y, 5);
  expect(after.height).toBeCloseTo(before.height, 5);
  expect(after.transitionDuration).toBe('0s');
  expect(after.boxShadow).not.toContain('0px 0px 0px 1px');
  const row = await under.evaluate((el) => ({ clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, overflowX: getComputedStyle(el).overflowX }));
  expect(row.overflowX).toBe('auto');
  expect(row.scrollHeight).toBeLessThanOrEqual(row.clientHeight + 1);
});

test('opening a change from Needs review scrolls only the chat, never Logseq around it', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/harness.html?state=review&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  // Like Logseq: the panel sits in a layout box that hides overflow but can still be scrolled.
  await page.evaluate(() => {
    const panel = document.getElementById('lsai-panel') as HTMLElement;
    const outer = document.createElement('div');
    outer.id = 'fixture-outer';
    outer.style.cssText = 'height:800px;overflow:hidden;';
    panel.before(outer);
    outer.append(panel, Object.assign(document.createElement('div'), { style: 'height:400px' }));
    const log = document.querySelector('.lsai-log') as HTMLElement;
    for (let i = 0; i < 30; i += 1) log.prepend(Object.assign(document.createElement('div'), { textContent: `earlier ${i}`, style: 'height:40px' }));
    log.scrollTop = 0;
  });
  await page.locator('.lsai-review-item:visible').first().click();
  await expect.poll(() => page.locator('.lsai-log').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await page.locator('#fixture-outer').evaluate((el) => el.scrollTop)).toBe(0);
  expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);
});

test('a slow local model says what it is doing, how long it has taken, and what it thinks', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dispatch = (seq: number, type: string, data: Record<string, unknown>) =>
    page.evaluate(([s, t, d]) => {
      type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
      (window as FixtureWindow).__lsaiFixture?.dispatch({ seq: s, epoch: 'fixture-epoch', type: t, ts: 1_794_000_000_000 + Number(s), turnId: 'fixture-turn', data: d });
    }, [seq, type, data] as const);
  const summary = page.locator('.lsai-run-summary').first();
  await dispatch(40, 'status', { text: 'Loading gemma4:12b into memory' });
  await expect(summary).toHaveText(/^Loading gemma4:12b into memory · \d+s$/);
  await expect(summary).not.toHaveText(/· 1s$/, { timeout: 4000 });

  await dispatch(41, 'thinking.delta', { text: 'The user asks for a summary. ' });
  await dispatch(42, 'thinking.delta', { text: 'I will read the page first.' });
  const said = page.locator('.lsai-thinking-said');
  await expect(said).toHaveCount(1);
  await expect(said).toHaveText('The user asks for a summary. I will read the page first.');
  // Text from a model is shown as text, never as markup.
  await dispatch(43, 'thinking.delta', { text: ' <img src=x onerror="document.title=1">' });
  await expect(said).toContainText('<img src=x');
  await expect(page.locator('.lsai-thinking img')).toHaveCount(0);
});

test('in a chat longer than the window, a running reply keeps its full height', async ({ page }) => {
  // The log is a flex column: anything in it that hides overflow could be squeezed to a line.
  await page.setViewportSize({ width: 800, height: 400 });
  await page.goto('/harness.html?state=starting&theme=dark&width=wide');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.evaluate(() => {
    const log = document.querySelector('.lsai-log') as HTMLElement;
    for (let i = 0; i < 30; i += 1) log.prepend(Object.assign(document.createElement('div'), { className: 'lsai-msg', textContent: `earlier ${i}` }));
  });
  const run = page.locator('.lsai-run').first();
  await expect(run.locator('.lsai-run-summary')).toHaveText(/^Still working · \d+s$/);
  const [box, head] = await run.evaluate((el) => [el.getBoundingClientRect().height, (el.querySelector('.lsai-run-head') as HTMLElement).getBoundingClientRect().height]);
  expect(box).toBeGreaterThanOrEqual(head);
});

test('a banned-words card sends only the blocks you accepted, and ⌘↩ never accepts one', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await page.goto('/harness.html?state=banned&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const card = page.locator('.lsai-card').first();
  await expect(card.locator('.lsai-ban-item')).toHaveCount(2);
  await expect(card.locator('.lsai-ban-matches').first()).toHaveText('Matches: bank');
  // ⌘↩ answers the oldest Apply button; a banned-words card has none.
  await expect(card.locator('.lsai-apply')).toHaveCount(0);
  const send = card.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  await card.locator('.lsai-ban-item').nth(0).getByRole('button', { name: 'Deny' }).click();
  await expect(send).toBeDisabled();
  await card.locator('.lsai-ban-item').nth(1).getByRole('button', { name: 'Accept' }).click();
  await expect(send).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('banned-card.png') });
  await send.click();
  const decisions = await page.evaluate(() => window.__lsaiFixture?.decisions);
  expect(decisions).toEqual([{ id: 'fixture-banned', decision: 'apply', accepted: ['1'] }]);
});

test('Abort question on a banned-words card stops the question', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 900 });
  await page.goto('/harness.html?state=banned&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.getByRole('button', { name: 'Abort question' }).click();
  const decisions = await page.evaluate(() => window.__lsaiFixture?.decisions);
  expect(decisions).toEqual([{ id: 'fixture-banned', decision: 'abort' }]);
});
