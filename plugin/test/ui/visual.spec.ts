import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MARKDOWN_SAMPLE } from './markdown-sample.ts';
import {
  PANEL_MOUNT_CLASS,
  PANEL_MOUNT_ROLE,
  PANEL_MOUNT_TEXT,
  panelSideClass,
} from '../../src/app/panel-mount/panel-mount-constants.ts';
import { CHAT_OPTIONS_TEXT } from '../../src/chat/chat-options-dialog-constants.ts';
import { TAB_STRIP_CLASS, TAB_STRIP_TEXT } from '../../src/panel/tab-strip/tab-strip-constants.ts';
import { classNames } from '../../src/shared/dom/class-names.ts';
import { INBOX_CLASS, jobStateClass } from '../../src/chat/inbox-view/inbox-view-constants.ts';
import { APPROVAL_CLASS, APPROVAL_TEXT } from '../../src/chat/approval-cards/approval-cards-constants.ts';
import { MODEL_CONTROLS_CLASS, MODEL_CONTROLS_TEXT } from '../../src/chat/model-controls/model-controls-constants.ts';
import { SHARE_CLASS, SHARE_TEXT } from '../../src/chat/share-question/share-question-constants.ts';
import {
  ATTACHMENT_CLASS,
  ATTACHMENT_TEXT,
  attachmentKindClass,
} from '../../src/chat/attachment-tray/attachment-tray-constants.ts';

/** A CSS selector for an element carrying every class in `className`. */
const at = (className: string): string => `.${className.split(' ').join('.')}`;

const states = ['empty', 'working', 'detailed', 'review', 'queued', 'cancelling', 'complete', 'error'] as const;
const widths = [
  { name: 'rail', width: 420, height: 800, fixture: 'rail' },
  { name: 'wide', width: 1100, height: 800, fixture: 'wide' },
] as const;

for (const theme of ['dark', 'light'] as const) {
  for (const viewport of widths) {
    for (const state of states) {
      test(`${theme} ${viewport.name} ${state}`, async ({ page }) => {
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
        await expect(page.locator('#lsai-panel')).toHaveScreenshot(`${theme}-${viewport.name}-${state}.png`, {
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

test('the panel mount attaches, moves, hides, and cleans up its host state', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const result = await page.evaluate(() => window.__lsaiFixture?.inspectPanelMount());
  expect(result).toEqual({
    initial: {
      parent: 'app-container',
      className: panelSideClass('right'),
      role: PANEL_MOUNT_ROLE.landmark,
      label: PANEL_MOUNT_TEXT.landmark,
      size: '320px',
    },
    hidden: {
      className: classNames(panelSideClass('right'), { [PANEL_MOUNT_CLASS.hidden]: true }),
      pageOpenRight: false,
    },
    top: {
      parent: 'BODY',
      className: classNames(panelSideClass('top'), { [PANEL_MOUNT_CLASS.hidden]: true }),
      size: '410px',
    },
    destroyed: { parent: null, pageOpenRight: false, pageSize: '' },
  });
});

test('keyboard focus remains visible and motion has a no-animation fallback', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/harness.html?state=review&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toBeVisible();
  await expect(page.locator('#lsai-panel')).toHaveScreenshot('dark-rail-review-reduced-motion.png', {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixelRatio: 0.01,
  });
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

test('the tab strip labels icon controls and moves selection with arrow keys', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const tabs = page.locator(`.${TAB_STRIP_CLASS.tab}`);
  const newTabButton = page.locator(`.${TAB_STRIP_CLASS.newTabButton}`);
  await expect(newTabButton).toHaveAttribute('aria-label', TAB_STRIP_TEXT.newTab);
  await newTabButton.click();
  await expect(tabs).toHaveCount(2);
  const firstTab = tabs.first();
  const lastTab = tabs.last();
  await firstTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(lastTab).toHaveAttribute('aria-selected', 'true');
  await expect(lastTab).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(firstTab).toHaveAttribute('aria-selected', 'true');
  await expect(firstTab.getByRole('button')).toHaveCount(0);
  await expect(page.locator(`.${TAB_STRIP_CLASS.closeButton}`).first()).toHaveAttribute(
    'aria-label',
    TAB_STRIP_TEXT.closeTab,
  );
});

test('PDF drops render the same embedded glyphs in the host and plugin documents', async ({ page }) => {
  await page.setContent('<h1 style="font-family:serif">Resume Wi 2026</h1>');
  const data = (await page.pdf()).toString('base64');
  await page.goto('/harness.html?state=complete&theme=dark&width=wide');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const result = await page.evaluate(async (bytes) => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const render = async (doc: Document) => {
      const items = await window.__lsaiFixture!.convertPdfs([{ type: 'pdf', name: 'resume.pdf', data: bytes }], {
        doc,
        images: true,
      });
      const image = items.find((item) => item.type === 'image');
      const text = items.find((item) => item.type === 'file');
      return { image: image?.data, text: text?.text };
    };
    const local = await render(document);
    const host = await render(frame.contentDocument!);
    return { same: !!local.image && local.image === host.image, text: host.text };
  }, data);
  expect(result.same).toBe(true);
  expect(result.text).toContain('Resume Wi 2026');
});

test('PDF drops accept buffers from the Logseq host window alongside images and notes', async ({ page }) => {
  await page.setContent('<p>Sample resume</p>');
  const pdf = await page.pdf();
  await page.goto('/harness.html?state=complete&theme=dark&width=wide');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.locator('.lsai-input').evaluate((input, data) => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const host = frame.contentWindow as Window & typeof globalThis;
    const bytes = host.Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
    if (bytes.buffer instanceof ArrayBuffer) throw new Error('Expected a foreign buffer');
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(
        [
          Uint8Array.from(
            atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg=='),
            (ch) => ch.charCodeAt(0),
          ),
        ],
        'pixel.png',
        { type: 'image/png' },
      ),
    );
    transfer.items.add(new File(['# Note'], 'test.md', { type: 'text/markdown' }));
    transfer.items.add(new File([bytes], 'Online Resume.pdf', { type: 'application/pdf' }));
    Object.defineProperty(transfer.files[2], 'arrayBuffer', { value: async () => bytes.buffer });
    input.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, pdf.toString('base64'));
  await expect(page.locator(at(ATTACHMENT_CLASS.name))).toHaveText(['pixel.png', 'test.md', 'Online Resume.pdf']);
  await expect(page.locator(at(ATTACHMENT_CLASS.notice))).toBeHidden();
  await page.locator('.lsai-send').click();
  await expect
    .poll(() => page.evaluate(() => window.__lsaiFixture?.sentTurns))
    .toMatchObject([
      {
        attachments: [{ type: 'image' }, { type: 'file' }, { type: 'pdf', data: pdf.toString('base64') }],
      },
    ]);
});

test('PDF drops preserve image-only pages and keep the draft if text extraction fails', async ({ page }) => {
  await page.setContent('<div style="background:black;height:300px;width:300px"></div>');
  const file = await page.pdf({ printBackground: true });
  await page.goto('/harness.html?state=complete&theme=dark&width=wide&pdfModels&legacyPdf');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.locator('.lsai-input').drop({ files: { name: 'scan.pdf', mimeType: 'application/pdf', buffer: file } });
  await expect(page.locator(at(ATTACHMENT_CLASS.name))).toHaveText('scan.pdf');
  await page.locator('.lsai-model').click();
  await page.locator('.lsai-pop-item[data-value="ollama/gemma4:12b"]').click();
  await page.locator('.lsai-send').click();
  await expect(page.locator(at(ATTACHMENT_CLASS.notice))).toContainText('No readable text');
  expect(await page.evaluate(() => window.__lsaiFixture?.sentTurns)).toEqual([]);
  await page.locator('.lsai-model').click();
  await page.locator('.lsai-pop-item[data-value="codex/default"]').click();
  await page.locator('.lsai-send').click();
  await expect.poll(() => page.evaluate(() => window.__lsaiFixture?.sentTurns.length)).toBe(1);
  const pixel = await page.evaluate(async () => {
    const sent = window.__lsaiFixture?.sentTurns[0] as { attachments: { data: string }[] };
    const image = new Image();
    image.src = 'data:image/jpeg;base64,' + sent.attachments[0]?.data;
    await image.decode();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(100, 100, 1, 1).data[0];
  });
  expect(pixel).toBeLessThan(20);
});

for (const route of ['claude', 'codex', 'legacyCodex', 'ollama']) {
  test(`PDF drops use the selected ${route} format at send time`, async ({ page }) => {
    await page.setContent('<p>First page text</p><p style="break-before:page">Second page text</p>');
    const pdf = await page.pdf();
    await page.goto(
      '/harness.html?state=complete&theme=dark&width=wide&pdfModels' + (route === 'legacyCodex' ? '&legacyPdf' : ''),
    );
    await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
    const drop = async (buffer: Buffer) =>
      page.locator('.lsai-input').drop({ files: { name: 'notes.PDF', mimeType: 'application/octet-stream', buffer } });
    await drop(Buffer.from('invalid'));
    await expect(page.locator(at(ATTACHMENT_CLASS.notice))).toContainText('Could not read this PDF');
    await expect(page.locator('.lsai-send')).toBeDisabled();
    await drop(pdf);
    await expect(page.locator(at(ATTACHMENT_CLASS.name))).toHaveText('notes.PDF');
    expect(await page.evaluate(() => window.__lsaiFixture?.sentTurns)).toEqual([]);
    if (route !== 'claude') {
      await page.locator('.lsai-model').click();
      const model = route === 'ollama' ? 'ollama/gemma4:12b' : 'codex/default';
      await page.locator(`.lsai-pop-item[data-value="${model}"]`).click();
    }
    await page.locator('.lsai-input').fill('Summarize');
    await page.locator('.lsai-send').click();
    await expect.poll(() => page.evaluate(() => window.__lsaiFixture?.sentTurns.length)).toBe(1);
    const [message] = (await page.evaluate(() => window.__lsaiFixture?.sentTurns)) ?? [];
    if (route === 'claude' || route === 'codex') {
      expect(message).toMatchObject({
        provider: route,
        attachments: [{ type: 'pdf', name: 'notes.PDF', data: pdf.toString('base64') }],
      });
    } else if (route === 'legacyCodex') {
      expect(message).toMatchObject({
        provider: 'codex',
        attachments: [
          ...[1, 2].map((number) => ({
            type: 'image',
            name: `notes.PDF - page ${number}.jpg`,
            mediaType: 'image/jpeg',
            data: expect.stringMatching(/^\/9j\//),
          })),
          { type: 'file', name: 'notes.PDF.txt', text: '[Page 1]\nFirst page text\n\n[Page 2]\nSecond page text' },
        ],
      });
    } else {
      expect(message).toMatchObject({
        provider: route,
        attachments: [
          {
            type: 'file',
            name: 'notes.PDF.txt',
            text: '[Page 1]\nFirst page text\n\n[Page 2]\nSecond page text',
          },
        ],
      });
    }
  });
}

test('file drops anywhere in a chat stay out of the host and respect local model limits', async ({ page }) => {
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const files = [
    {
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg==',
        'base64',
      ),
    },
    { name: 'note.md', mimeType: 'text/markdown', buffer: Buffer.from('# Note') },
  ];
  await page.evaluate(() => {
    document.addEventListener('drop', () => {
      document.body.dataset.hostDrop = 'true';
    });
  });
  const names = page.locator(at(ATTACHMENT_CLASS.name));
  await page.locator('.lsai-workspace').drop({ files });
  await expect(names).toHaveText(['pixel.png', 'note.md']);
  await expect(page.locator('body')).not.toHaveAttribute('data-host-drop', 'true');
  await expect(page.locator('.lsai-composer')).not.toHaveClass(new RegExp(ATTACHMENT_CLASS.dropTarget));
  for (const file of files) await page.getByRole('button', { name: ATTACHMENT_TEXT.remove(file.name) }).click();

  await page.locator('.lsai-model').click();
  await page.locator('.lsai-pop-item[data-value="native-huggingface/onnx-community/Qwen3.5-0.8B-ONNX"]').click();
  await expect(page.getByRole('button', { name: 'Engine: Browser local' })).toBeVisible();
  await page.locator('.lsai-input').drop({ files });
  await expect(names).toHaveText(['pixel.png']);
  await expect(page.locator(at(ATTACHMENT_CLASS.notice))).toHaveText(ATTACHMENT_TEXT.imagesOnly);
  await expect(page.locator('.lsai-send')).toBeDisabled();
  await page.locator('.lsai-input').fill('Describe this image');
  await expect(page.locator('.lsai-send')).toBeEnabled();
});

test('the composer stages dropped text files and pasted images locally', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const composer = page.locator('.lsai-composer');
  const send = page.locator('.lsai-send');
  const notice = page.locator(at(ATTACHMENT_CLASS.notice));
  const staged = (type: 'file' | 'image') =>
    page.locator(`${at(attachmentKindClass(type))} ${at(ATTACHMENT_CLASS.name)}`);
  await composer.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['# A local Markdown note'], 'notes.md', { type: 'text/markdown' }));
    transfer.items.add(new File(['MZ'], 'tool.exe', { type: 'application/octet-stream' }));
    element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(composer).toHaveClass(new RegExp(ATTACHMENT_CLASS.dropTarget));
  await composer.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['# A local Markdown note'], 'notes.md', { type: 'text/markdown' }));
    transfer.items.add(new File(['MZ'], 'tool.exe', { type: 'application/octet-stream' }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(composer).not.toHaveClass(new RegExp(ATTACHMENT_CLASS.dropTarget));
  await expect(staged('file')).toHaveText('notes.md');
  await expect(notice).toHaveText(/^tool\.exe is not supported\./u);
  await expect(page.locator(at(ATTACHMENT_CLASS.card)).first()).toHaveAttribute('title', 'File: notes.md');
  await expect(send).toBeEnabled();

  await page.getByRole('button', { name: ATTACHMENT_TEXT.remove('notes.md') }).click();
  await expect(staged('file')).toHaveCount(0);
  await expect(notice).toBeHidden();
  await expect(page.locator(at(ATTACHMENT_CLASS.tray))).toBeHidden();
  await expect(send).toBeDisabled();

  await page.locator('.lsai-input').evaluate((element) => {
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg=='),
      (char) => char.charCodeAt(0),
    );
    transfer.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  });
  await expect(staged('image')).toHaveText('pasted.png');
  await expect(page.locator(at(ATTACHMENT_CLASS.preview))).toHaveAttribute('src', /^data:image\/png;base64,/);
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

test('the model picker wraps enabled choices with arrows and restores focus on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');

  const picker = page.locator('button[data-value="claude/opus"]');
  const items = page.getByRole('menuitem');
  await picker.click();
  await page.keyboard.press('ArrowUp');
  await expect(items.last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(picker).toBeFocused();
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
  const controls = await page
    .locator('.lsai-composer .lsai-actions > button')
    .evaluateAll((buttons) => buttons.map((button) => button.className));
  expect(controls.findIndex((classes) => classes.includes('lsai-plus'))).toBeLessThan(
    controls.findIndex((classes) => classes.includes('lsai-web')),
  );
  // Web search sits with the chat actions on the left, before the Fast toggle and Send.
  expect(controls.findIndex((classes) => classes.includes('lsai-web'))).toBeLessThan(
    controls.findIndex((classes) => classes.includes('lsai-fast')),
  );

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

test('a saved chat opened into an empty tab shows its own approval mode, the one its messages use', async ({
  page,
}) => {
  await page.goto('/harness.html?state=complete&theme=dark&width=wide&chatAuto=all');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const permission = page.locator(`${at(MODEL_CONTROLS_CLASS.permission)}:visible`);
  await page.getByRole('button', { name: TAB_STRIP_TEXT.closeTab }).click();
  await expect(permission).toHaveText(MODEL_CONTROLS_TEXT.permission.review);

  await page.getByRole('button', { name: 'Show or hide your chats' }).click();
  await page
    .getByText(/^Review current page/)
    .last()
    .click();
  await expect(permission).toHaveText(MODEL_CONTROLS_TEXT.permission.all);

  await page.locator('textarea:visible').fill('Go on');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.evaluate(() => window.__lsaiFixture?.sentTurns))
    .toEqual([expect.objectContaining({ options: { auto: { writes: true, edits: true, deletes: true } } })]);
});

for (const state of ['empty', 'complete']) {
  test(`slow send keeps the request visible with chat state ${state}`, async ({ page }) => {
    await page.clock.install();
    await page.goto(`/harness.html?state=${state}&slowSend`);
    await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
    await page.locator('textarea:visible').fill('Keep this message visible');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__lsaiFixture?.sentTurns.length)).toBe(1);
    await page.clock.runFor(3200);
    await expect(page.getByText('Keep this message visible', { exact: true })).toBeVisible({ timeout: 500 });
    await expect(page.locator('.lsai-empty')).toHaveCount(0);
  });
}

test('each message carries the effort, fast mode, approval and web choices the composer shows', async ({ page }) => {
  await page.goto('/harness.html?state=complete&theme=dark&width=wide');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const pick = async (control: string, value: string): Promise<void> => {
    await page.locator(at(control)).click();
    await page.getByRole('menu').locator(`[data-value="${value}"]`).click();
  };
  await pick(MODEL_CONTROLS_CLASS.effort, 'high');
  await pick(MODEL_CONTROLS_CLASS.permission, 'additions');
  await page.locator(at(MODEL_CONTROLS_CLASS.web)).click();
  await page.locator(at(MODEL_CONTROLS_CLASS.fast)).click();
  await expect(page.locator(at(MODEL_CONTROLS_CLASS.permission))).toHaveText(MODEL_CONTROLS_TEXT.permission.additions);
  await expect(page.getByText(/^Fast mode is on for this chat/)).toBeVisible();

  await page.locator('textarea:visible').fill('Go on');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.__lsaiFixture?.sentTurns.length)).toBe(1);
  const [sent] = (await page.evaluate(() => window.__lsaiFixture?.sentTurns)) ?? [];
  expect(sent).toMatchObject({
    provider: 'claude',
    model: 'opus',
    effort: 'high',
    options: { fast: true, auto: { writes: true, edits: false, deletes: false } },
  });
  expect(sent).not.toHaveProperty('web');
});

test('the Context picker keeps left and right page choices separate', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=wide');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');

  const contextButton = page.getByRole('button', { name: 'Context' });
  await contextButton.click();
  const picker = page.locator('.lsai-context-pop');
  await expect(picker).toBeVisible();
  await expect(picker).toContainText(
    'Claude and Codex can use open page metadata to decide which pages to read. They may skip a page. To include its text with your next message only, turn on Full page text on the left or Full pages text on the right.',
  );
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

test('full page text lasts for one send and metadata stays enabled', async ({ page }) => {
  await page.goto('/harness.html?state=complete&theme=dark&width=wide');
  const context = page.locator('.lsai-under-page button').first();
  await context.click();
  const switches = page.locator('.lsai-context-pop').getByRole('switch');
  await switches.nth(1).click();
  await switches.nth(3).click();
  await page.keyboard.press('Escape');
  await page.locator('.lsai-input').fill('Summarize');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.__lsaiFixture?.sentTurns.length)).toBe(1);
  const [sent] = (await page.evaluate(() => window.__lsaiFixture?.sentTurns)) ?? [];
  expect(sent).toMatchObject({
    context: {
      items: [
        { source: 'main', metadata: true, text: true },
        { source: 'sidebar', metadata: true, text: true },
      ],
    },
  });
  await context.click();
  for (const index of [0, 1, 2, 3]) {
    await expect(switches.nth(index)).toHaveAttribute('aria-checked', String(index % 2 === 0));
  }
});

test('the right gear edits instructions for this chat only', async ({ page }) => {
  await page.goto('/harness.html?state=complete&width=rail');
  const open = async () => {
    await page.locator('.lsai-open-settings').click();
    await page.getByRole('menuitem', { name: CHAT_OPTIONS_TEXT.instructions }).click();
  };
  const input = page.getByRole('textbox', { name: CHAT_OPTIONS_TEXT.instructions });
  await open();
  await input.fill('Answer in Ukrainian');
  await page.getByRole('button', { name: CHAT_OPTIONS_TEXT.apply }).click();
  await open();
  await expect(input).toHaveValue('Answer in Ukrainian');
  await input.fill('Discard this');
  await page.keyboard.press('Escape');
  await open();
  await expect(input).toHaveValue('Answer in Ukrainian');
  await input.fill('');
  await page.getByRole('button', { name: CHAT_OPTIONS_TEXT.apply }).click();
  await open();
  await expect(input).toHaveValue('');
});

test('Chat settings keeps switch changes as a draft until it is applied', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');

  const openChatSettings = async (): Promise<void> => {
    await page.getByTitle('How changes in this chat are reviewed').click();
    await page.getByRole('menuitem', { name: CHAT_OPTIONS_TEXT.title }).click();
  };
  await openChatSettings();
  const dialog = page.getByRole('dialog', { name: CHAT_OPTIONS_TEXT.dialogLabel });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await openChatSettings();
  const switches = dialog.getByRole('switch');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('textarea')).toHaveCount(0);
  await expect(switches).toHaveCount(3);
  await expect(switches.nth(0)).toHaveAttribute('aria-checked', 'false');
  await switches.nth(0).click();
  await expect(switches.nth(0)).toHaveAttribute('aria-checked', 'true');
  await dialog.getByTitle(CHAT_OPTIONS_TEXT.close).click();
  await expect(dialog).toHaveCount(0);

  await openChatSettings();
  await expect(dialog.getByRole('switch').nth(0)).toHaveAttribute('aria-checked', 'false');
  // The switch redraw drops focus to <body>; Escape still closes, and still discards the draft.
  await switches.nth(0).click();
  await expect(switches.nth(0)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await openChatSettings();
  await expect(dialog.getByRole('switch').nth(0)).toHaveAttribute('aria-checked', 'false');
});

test('Engine controls show every runtime and close with Escape, the close button, or the backdrop', async ({
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const engineButton = page.getByRole('button', { name: /Engine: Bridge/ });
  const dialog = page.getByRole('dialog', { name: 'Engine status and controls' });

  await engineButton.click();
  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "Engine status and controls":
      - strong: Engine
      - button "×"
      - text: "Current chat engine: Bridge CLI. Pick any available model from the single Model menu; this panel only shows engine status and controls."
      - strong: Browser-local Hugging Face
      - text: Not loaded Install models in Logseq AI settings, then choose one from the Model menu.
      - strong: Ollama connection
      - text: "Connected 1 local model via Bridge: gemma4:12b."
      - strong: Bridge service
      - text: Connected Bridge fixture is available. Its Ollama and CLI models appear in the same Model menu.
      - button "Restart Bridge"
      - strong: Claude
      - text: Signed in · Pro
      - radiogroup "Which Claude the Bridge runs":
        - radio "Claude Desktop 2.1.347" [checked]
        - radio "Standalone CLI 2.1.317"
      - text: /desktop/claude
      - strong: Codex
      - text: Program missing
      - radiogroup "Which Codex the Bridge runs":
        - radio "ChatGPT extension Found, 26.5.1"
        - radio "Standalone CLI Not found" [checked]
      - text: "No standalone Codex CLI was found. To install it, run one of these in a terminal, then press Refresh status:"
      - code: npm install --global @openai/codex
      - button "Copy"
      - button "Refresh status"
  `);
  const group = dialog.getByRole('radiogroup', { name: 'Which Claude the Bridge runs' });
  const columns = () => group.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
  expect(await columns()).toBe(2);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(engineButton).toBeFocused();

  await engineButton.click();
  await dialog.getByTitle('Close engine controls').click();
  await expect(dialog).toHaveCount(0);

  await engineButton.click();
  await dialog.locator('xpath=..').click({ position: { x: 4, y: 4 } });
  await expect(dialog).toHaveCount(0);
});

test('Engine controls stack three installations and select an editor extension', async ({ page }) => {
  await page.goto('/harness.html?state=empty&theme=light&width=rail&extraSources=1');
  await page.getByRole('button', { name: /Engine: Bridge/ }).click();
  const group = page.getByRole('radiogroup', { name: 'Which Claude the Bridge runs' });
  await expect(group.getByRole('radio')).toHaveCount(3);
  expect(await group.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
  const editor = group.getByRole('radio', { name: /VS Code Insiders extension 2.1.348/ });
  await editor.click();
  await expect(editor).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('dialog')).toContainText('/editor/claude');
});

test('Engine controls copy the Codex install command, switch Codex, and restart the Bridge', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.getByRole('button', { name: /Engine: Bridge/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Engine status and controls' });
  await expect(dialog).toContainText('Program missing');

  const claude = dialog.getByRole('radiogroup', { name: 'Which Claude the Bridge runs' });
  await claude.getByRole('radio', { name: /Standalone/ }).click();
  await expect(dialog).toContainText('Signed out');
  await expect(dialog.locator('.lsai-dot[data-state="offline"]')).toHaveCount(2);
  await expect(dialog).toContainText('/bin/claude');
  await claude.getByRole('radio', { name: /Claude Desktop/ }).click();
  await expect(dialog).toContainText('Signed in · Pro');
  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('npm install --global @openai/codex');
  await expect(dialog.getByRole('button', { name: 'Copy' })).toBeVisible();

  const extension = dialog.getByRole('radio', { name: /ChatGPT extension/ });
  await extension.click();
  await expect(extension).toHaveAttribute('aria-checked', 'true');
  await expect(dialog).toContainText('Signed in · ChatGPT');
  await expect(dialog.locator('.lsai-dot[data-state="online"]')).toHaveCount(4);
  await expect(dialog).toContainText('Your choice: /Applications/Fixture.app/codex');
  await expect(dialog.getByRole('radio', { name: /Standalone CLI Not found/ })).toHaveAttribute(
    'title',
    'No standalone cli on this computer',
  );
  await expect(dialog.getByRole('button', { name: 'Copy' })).toHaveCount(0);

  const restart = dialog.getByRole('button', { name: 'Restart Bridge' });
  await restart.click();
  await expect(restart).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Refresh status' })).toBeDisabled();
  await expect(restart).toBeEnabled();
  await expect(dialog).toContainText('Bridge fixture is available.');
  await expect(dialog).toContainText('Restart Bridge finished.');
});

const SERVICE_BUTTONS = {
  missing: ['Install'],
  stopped: ['Turn on', 'Uninstall'],
  disconnected: ['Connect', 'Reinstall', 'Uninstall'],
  running: ['Reinstall', 'Restart', 'Uninstall'],
} as const;

async function openWithService(page: Page, state: string): Promise<void> {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto(`/harness.html?state=empty&theme=dark&width=rail&service=${state}`);
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
}

for (const [state, buttons] of Object.entries(SERVICE_BUTTONS)) {
  test(`a ${state} Bridge shows Open Error logs only in settings`, async ({ page }) => {
    await openWithService(page, state);
    await page.getByRole('button', { name: /Engine: Bridge/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Engine status and controls' });
    const inEngine = dialog.getByRole('region', { name: 'Bridge service' });
    await expect(inEngine.getByRole('button')).toHaveText([...buttons]);
    await expect(inEngine.locator('strong > .lsai-dot[data-state="online"]')).toHaveCount(state === 'running' ? 1 : 0);
    if (state === 'running') {
      await expect(inEngine.getByRole('button', { name: 'Reinstall' })).toHaveClass(/lsai-btn2/);
      await expect(dialog.locator('strong > .lsai-dot[data-state="online"]')).toHaveCount(3);
    }
    await expect(dialog.getByRole('button', { name: 'Restart Bridge' })).toHaveCount(0);
    const dialogBox = await dialog.boundingBox();
    for (const button of await inEngine.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(box?.height).toBeLessThan(40);
      expect((box?.x ?? Infinity) + (box?.width ?? 0)).toBeLessThanOrEqual(
        (dialogBox?.x ?? 0) + (dialogBox?.width ?? 0),
      );
    }

    await page.evaluate(() => window.__lsaiFixture?.openBridgeServiceCard());
    const settings = page.locator('[data-fixture="bridge-service-card"]');
    await expect(settings.getByRole('button')).toHaveText([...buttons, 'Open Error logs']);
    await settings.getByRole('button', { name: 'Open Error logs' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-opened-logs', 'yes');
  });
}

test('on Linux Install shows that it is working, and only a failure brings the setup command', async ({ page }) => {
  await openWithService(page, 'missing&system=linux');
  await page.getByRole('button', { name: /Engine: Bridge/ }).click();
  const card = page.getByRole('region', { name: 'Bridge service' });
  await expect(card.getByRole('button')).toHaveText(['Install']);
  await card.getByRole('button', { name: 'Install' }).click();
  await expect(card).toContainText('Installing…');
  await expect(card).toContainText('press OK');
  await expect(card.getByRole('button')).toHaveText(['Install']);
  await page.evaluate(() =>
    window.__lsaiFixture?.finishService({
      error: 'Could not install the Bridge: this system did not start the setup program.',
      actions: ['install', 'command'],
    }),
  );
  await expect(card).toContainText('did not start the setup program');
  await card.getByRole('button', { name: 'Copy setup command' }).click();
  await expect(card).toContainText('paste this command and press Enter');
  await expect(card.locator('code')).toHaveText("bash '/plugin/scripts/install-linux.sh'");
  await card.getByRole('button', { name: 'Stop waiting' }).click();
  await expect(card.locator('code')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Install' })).toBeEnabled();
});

test('Install shows its progress, explains a failure, and turns into Reinstall when done', async ({ page }) => {
  await openWithService(page, 'missing');
  await page.getByRole('button', { name: /Engine: Bridge/ }).click();
  const card = page.getByRole('region', { name: 'Bridge service' });
  const install = card.getByRole('button', { name: 'Install' });
  await expect(card).toContainText('nothing is downloaded');

  await install.click();
  await expect(card).toContainText('Installing…');
  await expect(install).toBeDisabled();
  await page.evaluate(() => window.__lsaiFixture?.finishService({ error: 'Could not install the Bridge: no.' }));
  await expect(card).toContainText('Could not install the Bridge: no.');

  await install.click();
  await page.evaluate(() => window.__lsaiFixture?.finishService({ state: 'running', version: '1.2.3' }));
  await expect(card).toContainText('Running · 1.2.3');
  await expect(card.getByRole('button', { name: 'Reinstall' })).toBeEnabled();
  expect(await page.evaluate(() => window.__lsaiFixture?.serviceActions)).toEqual(['install', 'install']);
});

test('after a plugin update the card asks to reinstall the old Bridge', async ({ page }) => {
  await openWithService(page, 'running');
  await page.getByRole('button', { name: /Engine: Bridge/ }).click();
  const card = page.getByRole('region', { name: 'Bridge service' });
  await page.evaluate(() => window.__lsaiFixture?.finishService({ version: '0.1.0', isOutdated: true }));
  await expect(card).toContainText('On, but it needs an update · 0.1.0');
  await expect(card).toContainText('the old Bridge is still running');
  await card.getByRole('button', { name: 'Reinstall' }).click();
  await expect(card).toContainText('Reinstalling…');
  await page.evaluate(() => window.__lsaiFixture?.finishService({ version: '1.2.3', isOutdated: false }));
  await expect(card).toContainText('Running · 1.2.3');
});

test('Uninstall asks first in Engine', async ({ page }) => {
  await openWithService(page, 'running');
  await page.getByRole('button', { name: /Engine: Bridge/ }).click();
  const dialog = page.getByRole('region', { name: 'Bridge service' });
  const actions = (): Promise<unknown> => page.evaluate(() => window.__lsaiFixture?.serviceActions);

  page.once('dialog', (question) => void question.dismiss());
  await dialog.getByRole('button', { name: 'Uninstall', exact: true }).click();
  expect(await actions()).toEqual([]);
  page.once('dialog', (question) => void question.accept());
  await dialog.getByRole('button', { name: 'Uninstall', exact: true }).click();
  expect(await actions()).toEqual(['uninstall']);

  await page.evaluate(() => window.__lsaiFixture?.finishService({ state: 'missing' }));
  await expect(dialog.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
});

test('on macOS a microphone of exact zeros stops dictation and explains the launcher', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail&mic=blocked');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const mic = page.getByRole('button', { name: /^Dictate/u });
  const dialog = page.getByRole('dialog', { name: "macOS is blocking Logseq's microphone" });

  await mic.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('code')).toHaveText("bash '/plugin/bridge/scripts/make-logseq-launcher-macos.sh'");
  await expect(dialog).toHaveScreenshot('dark-microphone-blocked-dialog.png', { animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Copy command' }).click();
  await expect(dialog).toContainText('Command copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "bash '/plugin/bridge/scripts/make-logseq-launcher-macos.sh'",
  );
  await dialog.getByRole('button', { name: 'Open the guide' }).click();
  expect(await page.evaluate(() => window.__lsaiFixture?.editorCalls.at(-1))).toBe(
    'external https://github.com/Satoriq/logseq-llm#voice-input',
  );
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  // The recording stopped by itself; the notice stays under the draft and the mic is ready again.
  await expect(page.getByRole('status').filter({ hasText: 'Logseq + Mic' })).toBeVisible();
  await expect(mic).toBeEnabled();
});

test('with a Bridge, one click sets up Logseq + Mic and asks to reopen Logseq from the Dock', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail&mic=blocked&launcher=bridge');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dialog = page.getByRole('dialog', { name: "macOS is blocking Logseq's microphone" });

  await page.getByRole('button', { name: /^Dictate/u }).click();
  await expect(dialog.getByRole('button', { name: 'Set up Logseq + Mic' })).toBeVisible();
  await expect(dialog.locator('code')).toHaveCount(0);
  await expect(dialog).toHaveScreenshot('dark-microphone-blocked-bridge-dialog.png', { animations: 'disabled' });

  await dialog.getByRole('button', { name: 'Set up Logseq + Mic' }).click();
  await expect(dialog).toContainText('Now quit Logseq (⌘Q) and open it again from the Dock.');
  expect(await page.evaluate(() => window.__lsaiFixture?.launcherSetUps)).toEqual(['set up']);
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
});

test('when the Bridge cannot set up Logseq + Mic, the dialog falls back to the Terminal command', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail&mic=blocked&launcher=failing');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dialog = page.getByRole('dialog', { name: "macOS is blocking Logseq's microphone" });

  await page.getByRole('button', { name: /^Dictate/u }).click();
  await dialog.getByRole('button', { name: 'Set up Logseq + Mic' }).click();
  await expect(dialog).toContainText(
    'The Bridge could not set it up: Logseq was not found at /Applications/Logseq.app.',
  );
  await expect(dialog.locator('code')).toHaveText("bash '/plugin/bridge/scripts/make-logseq-launcher-macos.sh'");
  await expect(dialog.getByRole('button', { name: 'Copy command' })).toBeVisible();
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

test('Markdown tables and common Mermaid diagrams render without a library, while source metadata stays horizontal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dispatch = (seq: number, type: string, data: Record<string, unknown>) =>
    page.evaluate(
      ([s, t, d]) => {
        type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
        (window as FixtureWindow).__lsaiFixture?.dispatch({
          seq: s,
          epoch: 'fixture-epoch',
          type: t,
          ts: 1_794_000_000_000 + Number(s),
          turnId: 'fixture-turn',
          data: d,
        });
      },
      [seq, type, data] as const,
    );

  await dispatch(1, 'rag.context', {
    sources: [
      { uuid: '11111111-1111-1111-1111-111111111111', label: 'Long source one' },
      { uuid: '22222222-2222-2222-2222-222222222222', label: 'Long source two' },
    ],
  });
  await dispatch(2, 'text.delta', {
    text: '| Model | RAM |\n| :--- | ---: |\n| Qwen 0.6B | 8 GB |\n\n```mermaid\nflowchart TD\n  A[Question] --> B{Relevant?}\n  B -->|Yes| C[Answer]\n```\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: Check context\n  Bob-->>Alice: Ready\n```',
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

for (const enabled of [false, true])
  test('the turn inspector respects its setting and keeps usage visible ' + enabled, async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 800 });
    await page.goto(`/harness.html?state=starting&theme=dark&width=rail${enabled ? '&inspector=1' : ''}`);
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
              {
                id: 'retrieval',
                kind: 'retrieval',
                operation: 'retrieve_notes',
                status: 'ok',
                startedAt: 1_794_000_000_000,
                durationMs: 240,
                label: 'private note title',
              },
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
    await expect(page.locator('.lsai-step-tokens')).toHaveText('Tokens: 1.2k/80, Cache: 900/–');
    const inspector = page.locator('.lsai-turn-inspector');
    if (!enabled) {
      await expect(inspector).toBeHidden();
      return;
    }
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText('Turn inspector');
    // Collapsed by default: only the summary shows until the header is opened.
    await expect(inspector).not.toContainText('Model response');
    await inspector.locator('.lsai-turn-inspector-head').click();
    await expect(inspector).toContainText('Model response');
    await expect(inspector).toContainText('first token 5s');
    await expect(inspector).toContainText('1,200 in');
    await expect(inspector).toContainText('Context 1,200 / 4,096 tokens (29%)');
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
    page.evaluate(
      ([s, t, d]) => {
        type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
        (window as FixtureWindow).__lsaiFixture?.dispatch({
          seq: s,
          epoch: 'fixture-epoch',
          type: t,
          ts: 1_794_000_000_000 + Number(s),
          turnId: 'fixture-turn',
          data: d,
        });
      },
      [seq, type, data] as const,
    );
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
    page.evaluate(
      ([s, t, d]) => {
        type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
        (window as FixtureWindow).__lsaiFixture?.dispatch({
          seq: s,
          epoch: 'fixture-epoch',
          type: t,
          ts: 1_794_000_000_000 + Number(s),
          turnId: 'fixture-turn',
          data: d,
        });
      },
      [seq, type, data] as const,
    );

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
  // A fixed 132px box (130px inside its border): more thinking scrolls inside it, the box never grows.
  expect(await thinking.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(130);

  const input = page.locator('.lsai-input');
  await input.fill(Array.from({ length: 12 }, (_, index) => `Draft line ${index + 1}`).join('\n'));
  const draft = await input.evaluate((el) => {
    const textarea = el as HTMLTextAreaElement;
    return {
      clientHeight: textarea.clientHeight,
      scrollHeight: textarea.scrollHeight,
      overflowY: getComputedStyle(textarea).overflowY,
    };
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
    return {
      top: rect.top,
      height: rect.height,
      transitionDuration: style.transitionDuration,
      boxShadow: style.boxShadow,
    };
  });
  expect(after.top).toBeCloseTo(before.y, 5);
  expect(after.height).toBeCloseTo(before.height, 5);
  expect(after.transitionDuration).toBe('0s');
  expect(after.boxShadow).not.toContain('0px 0px 0px 1px');
  const row = await under.evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    overflowX: getComputedStyle(el).overflowX,
  }));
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
    for (let i = 0; i < 30; i += 1) {
      log.prepend(Object.assign(document.createElement('div'), { textContent: `earlier ${i}`, style: 'height:40px' }));
    }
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
    page.evaluate(
      ([s, t, d]) => {
        type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
        (window as FixtureWindow).__lsaiFixture?.dispatch({
          seq: s,
          epoch: 'fixture-epoch',
          type: t,
          ts: 1_794_000_000_000 + Number(s),
          turnId: 'fixture-turn',
          data: d,
        });
      },
      [seq, type, data] as const,
    );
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
    for (let i = 0; i < 30; i += 1) {
      log.prepend(Object.assign(document.createElement('div'), { className: 'lsai-msg', textContent: `earlier ${i}` }));
    }
  });
  const run = page.locator('.lsai-run').first();
  await expect(run.locator('.lsai-run-summary')).toHaveText(/^Still working · \d+s$/);
  const [box, head] = await run.evaluate((el) => [
    el.getBoundingClientRect().height,
    (el.querySelector('.lsai-run-head') as HTMLElement).getBoundingClientRect().height,
  ]);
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

async function openSettingsFixture(page: Page): Promise<void> {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
}

test('API keys card saves a key on Enter and explains each failure', async ({ page }) => {
  await openSettingsFixture(page);
  const card = page.locator('[data-fixture="api-key-card"]');
  await page.evaluate(() => window.__lsaiFixture?.openApiKeyCard('saved'));
  await expect(card).toMatchAriaSnapshot(`
    - text: Anthropic Saved
    - textbox "Anthropic API key":
      - /placeholder: Paste a new key to replace it
    - button "Save"
    - button "Remove"
    - button "Get a key"
    - text: OpenAI Not set
    - textbox "OpenAI API key":
      - /placeholder: Paste a key
    - button "Save"
    - button "Get a key"
  `);
  const openAiKey = card.getByRole('textbox', { name: 'OpenAI API key' });
  await openAiKey.fill('  sk-test  ');
  await openAiKey.press('Enter');
  await expect(card.getByRole('status')).toHaveText('OpenAI key saved. It appears in the Model menu now.');
  await expect(card.getByRole('textbox', { name: 'OpenAI API key' })).toHaveValue('');

  await page.evaluate(() => window.__lsaiFixture?.openApiKeyCard('unencrypted'));
  await card.getByRole('textbox', { name: 'OpenAI API key' }).fill('sk-fixture-1234');
  await card.getByRole('textbox', { name: 'OpenAI API key' }).press('Enter');
  await expect(card).toContainText('Saved, not encrypted');
  await expect(card.getByRole('status')).toContainText('in a plain file that only your user account can open');

  await page.evaluate(() => window.__lsaiFixture?.openApiKeyCard('failing'));
  const anthropicKey = card.getByRole('textbox', { name: 'Anthropic API key' });
  await anthropicKey.fill('sk-test');
  await card.getByRole('button', { name: 'Save' }).first().click();
  await expect(card.getByRole('status')).toHaveText('The Keychain is locked.');
  await expect(anthropicKey).toHaveValue('sk-test');

  await page.evaluate(() => window.__lsaiFixture?.openApiKeyCard('outdated-bridge'));
  await expect(card.getByRole('status')).toContainText('This Bridge is older than the panel.');
  await page.evaluate(() => window.__lsaiFixture?.openApiKeyCard('no-bridge'));
  await expect(card.getByRole('status')).toHaveText('Set up the Bridge first: it keeps your keys.');
});

test('browser-local models card shows each model state and asks before deleting', async ({ page }) => {
  await openSettingsFixture(page);
  const card = page.locator('[data-fixture="native-model-card"]');
  await page.evaluate(() => {
    window.__lsaiFixture?.openNativeModelCard();
    window.__lsaiFixture?.showNativeModelState({
      rag: { state: 'working', phase: 'prepare', detail: 'Compiling shaders' },
      models: {
        missing: { state: 'missing' },
        installed: { state: 'installed' },
        partial: { state: 'partial', bytes: 1_234_567_890 },
        installing: { state: 'installing', bytes: 1_000_000_000 },
        removing: { state: 'removing' },
        error: { state: 'error', detail: 'Fingerprint mismatch for model.onnx' },
      },
    });
  });
  await expect(card).toMatchAriaSnapshot(`
    - checkbox "Model missing"
    - text: Model missing 700 MB · Note 0
    - checkbox "Model installed" [checked]
    - text: Model installed 1.4 GB · Note 1
    - status: Installed
    - checkbox "Model partial"
    - text: Model partial 2.1 GB · Note 2
    - status: Partly downloaded (1.2 GB). Tick to finish.
    - checkbox "Model installing" [checked] [disabled]
    - text: Model installing 2.8 GB · Note 3
    - status: Downloading… 35% of 2.8 GB
    - button "Cancel"
    - checkbox "Model removing" [disabled]
    - text: Model removing 3.5 GB · Note 4
    - status: Deleting…
    - checkbox "Model error"
    - text: Model error 4.2 GB · Note 5
    - status: Fingerprint mismatch for model.onnx
    - text: Note search · Qwen3-Embedding-0.6B
    - paragraph
    - text: 1. Load 2. Prepare 3. Build index
    - status: Compiling shaders
    - button "Preparing embedding…" [disabled]
    - button "Reinstall & rebuild" [disabled]
  `);
  const installed = card.getByRole('checkbox', { name: 'Model installed' });
  await installed.click();
  await expect(installed).toBeChecked();
  await expect(installed).toBeDisabled();
  await expect(card.getByText('Delete its files? You can download it again later.')).toBeVisible();
  await card.getByRole('button', { name: 'Keep' }).click();
  await expect(installed).toBeEnabled();
  await expect(card.getByRole('button', { name: 'Keep' })).toHaveCount(0);
  await installed.click();
  await card.getByRole('button', { name: 'Delete 1.4 GB' }).click();
  await card.getByRole('checkbox', { name: 'Model missing' }).click();
  expect(await page.evaluate(() => window.__lsaiFixture?.decisions.map((entry) => entry.decision))).toEqual([
    'remove',
    'install',
  ]);
});

test('privacy card saves edited static rules and removes a rule without focusing the field', async ({ page }) => {
  await openSettingsFixture(page);
  const card = page.locator('[data-fixture="privacy-card"]');
  await page.evaluate(() => window.__lsaiFixture?.openPrivacyCard('loaded'));
  await expect(card).toMatchAriaSnapshot(`
    - combobox "Privacy level":
      - option "Local models only · 2" [selected]
      - option "Cloud models · 1"
      - option "No model · 0"
    - text: "Cloud models can't read what matches. #private"
    - 'button "Remove #private"'
    - text: "#journal"
    - 'button "Remove #journal"'
    - textbox "Add a privacy rule"
    - text: "#private stays local by default. Banned words Checked in every note result before it reaches a model. A matching result must be reviewed in chat. password"
    - button "Remove password"
    - textbox "Add a banned word, phrase or regular expression"
    - text: Static rules One rule per line. Deny rules always hide matching notes; allow rules only restore notes denied by static rules.
    - textbox "Static deny rules": "#secret"
    - textbox "Static allow rules"
    - button "Save static rules"
  `);
  // Clicking Save moves focus to the button, and the first redraw refills both fields from the stored policy.
  // The edits must be read before that, or the old rules are saved again.
  await card.getByRole('textbox', { name: 'Static deny rules' }).fill('a\n\n  b  ');
  await card.getByRole('textbox', { name: 'Static allow rules' }).fill('c');
  await card.getByRole('button', { name: 'Save static rules' }).click();
  await expect(card.getByRole('textbox', { name: 'Static deny rules' })).toHaveValue('a\nb');
  await expect(card.getByRole('textbox', { name: 'Static allow rules' })).toHaveValue('c');
  expect(await page.evaluate(() => window.__lsaiFixture?.privacySaves.at(-1))).toMatchObject({
    staticRules: { deny: ['a', 'b'], allow: ['c'] },
  });

  await card.getByRole('button', { name: 'Remove #journal' }).click();
  await expect(card.getByRole('button', { name: 'Remove #journal' })).toHaveCount(0);
  await expect(card.getByRole('textbox', { name: 'Add a privacy rule' })).not.toBeFocused();
  await page.evaluate(() => window.__lsaiFixture?.openPrivacyCard('graph-changed'));
  const rule = card.getByRole('textbox', { name: 'Add a privacy rule' });
  await rule.fill('#new');
  await rule.press('Enter');
  await expect(card.getByRole('alert')).toHaveText(
    'The active graph changed. Reopen Settings before changing its privacy policy.',
  );
  await expect(rule).toHaveValue('#new');
});

test('settings cards follow Logseq re-rendering its settings page and the active graph', async ({ page }) => {
  await openSettingsFixture(page);
  expect(await page.evaluate(() => window.__lsaiFixture?.inspectSettingsSection())).toEqual({
    opened: { shownFor: 'Demo', isAfterHeading: true, destroyed: 0 },
    rerendered: { shownFor: 'Demo', isAfterHeading: true, destroyed: 1 },
    graphChanged: { shownFor: 'Other', isAfterHeading: true, destroyed: 2 },
    noGraph: { shownFor: null, isAfterHeading: false, destroyed: 3 },
    stopped: { shownFor: null, isAfterHeading: false, destroyed: 4 },
  });
});

test('model Markdown renders without links, images or markup, and chips open only what they show', async ({ page }) => {
  await openSettingsFixture(page);
  await page.evaluate((markdown) => window.__lsaiFixture?.showMarkdown(markdown), MARKDOWN_SAMPLE);
  const output = page.locator('[data-fixture="markdown"]');
  await expect(output.locator('a, img, script, style, iframe, video, audio, link')).toHaveCount(0);
  await expect(output).toContainText('<script>alert(1)</script> <img src=x onerror=alert(1)>');
  await expect(output).toContainText('[bad](javascript:alert(1))');
  await expect(output).toContainText('[image: a cat]');
  await expect(output.locator('svg[role="img"]')).toHaveCount(2);
  for (const chip of await output.getByRole('button').all()) await chip.click();
  expect(await page.evaluate(() => window.__lsaiFixture?.editorCalls)).toEqual([
    'external https://example.com/a?b=1',
    'page Project Alpha',
    'block 6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f',
    'page  6F1C2D3E-4A5B-4C6D-8E9F-0A1B2C3D4E5F',
    'external https://example.com/docs',
  ]);
});

test('the Inbox shows each request state, keeps a failed decision retryable, and opens notes and chats', async ({
  page,
}) => {
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await page.waitForFunction(() => Boolean(window.__lsaiFixture));
  await page.evaluate(() => window.__lsaiFixture!.openInbox());
  const inbox = page.locator('[data-fixture="inbox"]');
  const job = (id: string) => inbox.locator(`[data-job="${id}"]`);

  await expect(inbox.locator(at(INBOX_CLASS.head))).toHaveText('Inbox8');
  await expect(inbox.locator(at(INBOX_CLASS.head))).not.toHaveAttribute('aria-label');
  await expect(job('job-01')).toHaveClass(new RegExp(jobStateClass('queued')));
  await expect(job('job-01').locator(at(INBOX_CLASS.openChat))).toHaveCount(0);
  await expect(job('job-04').locator(at(INBOX_CLASS.jobText))).toHaveAttribute('title', 'Open this note');
  await expect(job('job-06').locator(`${at(INBOX_CLASS.warnings)} li`)).toHaveCount(2);
  await expect(job('job-08').locator(at(INBOX_CLASS.state))).toHaveText('waiting for you');

  await inbox.locator(at(INBOX_CLASS.head)).click();
  await expect(inbox).toHaveClass(new RegExp(INBOX_CLASS.collapsed));
  await inbox.locator(at(INBOX_CLASS.head)).click();
  await job('job-06').locator(at(INBOX_CLASS.openChat)).click();
  await job('job-04').locator(at(INBOX_CLASS.jobText)).click();

  await job('job-07').locator(at(INBOX_CLASS.apply)).click();
  await expect(job('job-07').locator(at(INBOX_CLASS.status)).last()).toHaveText('The Bridge could not save the reply.');
  await expect(job('job-07').locator(at(INBOX_CLASS.apply))).toBeEnabled();

  await job('job-06').locator(at(INBOX_CLASS.reject)).click();
  await expect(job('job-06')).toHaveCount(0);
  await expect(inbox.locator(at(INBOX_CLASS.head))).toHaveText('Inbox7');

  const record = await page.evaluate(() => ({
    decisions: window.__lsaiFixture!.decisions,
    editorCalls: window.__lsaiFixture!.editorCalls,
    inboxEvents: window.__lsaiFixture!.inboxEvents,
  }));
  expect(record.decisions).toEqual([
    { id: 'job-07', decision: 'apply' },
    { id: 'job-06', decision: 'reject' },
  ]);
  expect(record.editorCalls).toEqual(['block 00000000-0000-4000-8000-000000000204']);
  expect(record.inboxEvents).toEqual(['changed', 'closed true', 'closed false', 'open chat-d', 'changed']);
});

test('change cards answer, count and fold by kind, and a failed answer can be sent again', async ({ page }) => {
  await page.clock.install({ time: new Date(1_794_000_000_000) });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await page.waitForFunction(() => Boolean(window.__lsaiFixture));
  await page.evaluate(() => window.__lsaiFixture!.openApprovalCards());
  const cards = page.locator('[data-fixture="approval-cards"]');
  const card = (title: string) => cards.locator(at(APPROVAL_CLASS.card), { hasText: title });
  const event = async (type: string, data: Record<string, unknown>) =>
    page.evaluate(([eventType, eventData]) => window.__lsaiFixture!.approvalCardEvent(eventType, eventData), [
      type,
      data,
    ] as const);

  await expect(cards.locator(at(APPROVAL_CLASS.groupHead)).first()).toHaveText('5 changes · 5 in progress');
  await expect(card('Delete 1 block').locator(at(APPROVAL_CLASS.apply))).toHaveText(APPROVAL_TEXT.action.delete);
  await expect(card('Add 3 blocks').locator(at(APPROVAL_CLASS.applyAll))).toHaveCount(0);
  await page.clock.runFor(1000);
  await expect(card('Delete 2 pages').locator(at(APPROVAL_CLASS.state))).toHaveText(APPROVAL_TEXT.applyingIn(2));

  const failing = card('Update a failing block');
  await failing.locator(at(APPROVAL_CLASS.apply)).click();
  await expect(failing.locator(at(APPROVAL_CLASS.status))).toHaveText(
    APPROVAL_TEXT.sendFailed('The Bridge went away.'),
  );
  await expect(failing.locator(at(APPROVAL_CLASS.apply))).toBeEnabled();

  const review = card('Review 2 blocks');
  await expect(review.locator(at(APPROVAL_CLASS.banSend))).toBeDisabled();
  await review.locator(at(APPROVAL_CLASS.banAccept)).first().click();
  await review.locator(at(APPROVAL_CLASS.banDeny)).nth(1).click();
  await review.locator(at(APPROVAL_CLASS.banSend)).click();

  expect(await event('approval.resolved', { id: 'card-batch', outcome: 'applied', detail: '2 blocks' })).toBe(true);
  expect(await event('approval.resolved', { id: 'card-auto', outcome: 'aborted', detail: 'stopped after 1' })).toBe(
    true,
  );
  await expect(card('Update 2 blocks').locator(at(APPROVAL_CLASS.status))).toHaveText(APPROVAL_TEXT.done('2 blocks'));
  await expect(card('Delete 2 pages').locator(at(APPROVAL_CLASS.state))).toHaveText('aborted (stopped after 1)');
  await expect(cards.locator(at(APPROVAL_CLASS.groupHead)).first()).toHaveText('5 changes · 1 applied · 4 in progress');

  await card('Update 2 blocks').locator(at(APPROVAL_CLASS.dismiss)).click();
  await expect(card('Update 2 blocks')).toHaveCount(0);
  const decisions = await page.evaluate(() => window.__lsaiFixture!.decisions);
  expect(decisions).toEqual([
    { id: 'card-fail', decision: 'apply' },
    { id: 'card-banned-two', decision: 'apply', accepted: ['0'] },
  ]);
});

test('a memory saved without asking is one line with Undo, outside the group of changes', async ({ page }) => {
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await page.waitForFunction(() => Boolean(window.__lsaiFixture));
  await page.evaluate(() => window.__lsaiFixture!.openApprovalCards());
  const cards = page.locator('[data-fixture="approval-cards"]');
  const memory = cards.locator(at(APPROVAL_CLASS.card), { hasText: 'Remembered: Likes short answers' });
  await expect(memory.getByRole('button', { name: APPROVAL_TEXT.action.undo.label })).toHaveCount(0);
  await page.evaluate(() =>
    window.__lsaiFixture!.approvalCardEvent('approval.resolved', {
      id: 'card-memory',
      outcome: 'applied',
      detail: 'remembered',
    }),
  );

  const undo = memory.getByRole('button', { name: APPROVAL_TEXT.action.undo.label, exact: true });
  await expect(undo).toBeVisible();
  await expect(memory).toHaveClass(new RegExp(APPROVAL_CLASS.collapsed, 'u'));
  await expect(cards.locator(at(APPROVAL_CLASS.groupHead)).nth(1)).toHaveText('5 changes · 5 in progress');

  // A refusal opens the card to say why, and Undo can be tried again.
  await undo.click();
  await expect(memory.locator(at(APPROVAL_CLASS.status))).toHaveText('This memory was changed since.');
  await undo.click();
  await expect(memory.locator(at(APPROVAL_CLASS.state))).toHaveText(APPROVAL_TEXT.undone);
  await expect(undo).toHaveCount(0);
  const decisions = await page.evaluate(() => window.__lsaiFixture!.decisions);
  expect(decisions).toEqual([{ id: 'card-memory', decision: 'undo' }]);
});

test('a model that has not seen the chat asks first, holds Send, and keeps a failed answer retryable', async ({
  page,
}) => {
  await page.goto('/harness.html?state=complete&theme=dark&width=rail&share=3&shareLocal&shareFails');
  const share = page.locator(at(SHARE_CLASS.root));
  const send = page.getByRole('button', { name: /^Send/u });
  await expect(share.locator(at(SHARE_CLASS.text))).toHaveText(
    /^Share this chat with .+\? It hasn't seen 3 earlier messages\. They may quote your #private notes\.$/u,
  );
  await page.locator('textarea').first().fill('Next question');
  await expect(send).toBeDisabled();

  const no = share.getByRole('button', { name: SHARE_TEXT.no, exact: true });
  await expect(no).toHaveAttribute('title', /^Keep the earlier messages from /u);
  await no.click();
  await expect(share.locator(at(SHARE_CLASS.text))).toHaveText(SHARE_TEXT.saveFailed('The bridge is offline.'));
  await expect(no).toBeEnabled();
  await expect(send).toBeDisabled();

  await share.getByRole('button', { name: SHARE_TEXT.yes, exact: true }).click();
  await expect(share).toBeHidden();
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => window.__lsaiFixture!.shareAnswers)).toEqual(['claude yes']);

  await page.goto('/harness.html?state=complete&theme=dark&width=rail&share=1');
  await expect(page.locator(at(SHARE_CLASS.text))).toHaveText(/ It hasn't seen 1 earlier message\.$/u);
});

test('a failed Stop is visible and can be retried', async ({ page }) => {
  await page.goto('/harness.html?state=working&theme=dark&width=rail&failStop');
  const stop = page.locator('.lsai-stop');
  await stop.click();
  await expect(page.getByText('Could not stop the reply. Try Stop again.')).toBeVisible();
  await expect(stop).toBeEnabled();
  await stop.click();
  await expect(page.getByText('Could not stop the reply. Try Stop again.')).toHaveCount(2);
});

test('an Inbox outage keeps pending requests visible and warns about stale data', async ({ page }) => {
  await page.goto('/harness.html?state=empty&theme=dark&width=rail&failRefresh');
  await page.waitForFunction(() => Boolean(window.__lsaiFixture));
  await page.evaluate(() => window.__lsaiFixture!.openInbox());
  await expect(page.locator('[data-fixture="inbox"] [data-job]')).toHaveCount(8);
  expect(await page.evaluate(() => window.__lsaiFixture!.inboxEvents)).toEqual([
    'changed',
    'Could not refresh the Inbox. Pending requests may be out of date.',
  ]);
});

test('a rejected send clears the temporary run and restores the draft', async ({ page }) => {
  await page.goto('/harness.html?state=complete&theme=dark&width=wide&rejectSend');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const composer = page.locator('textarea:visible');
  await composer.fill('say hello');
  await composer.press('Enter');
  const popup = page.getByRole('alert').filter({ hasText: 'Unknown model.' });
  await expect(popup).toBeVisible();
  await popup.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByText('Could not send: Unknown model.')).toBeVisible();
  await expect(composer).toHaveValue('say hello');
  await expect(page.getByText('Working', { exact: true })).toHaveCount(0);
  await expect(page.getByText('say hello', { exact: true })).toHaveCount(0);
});

test('the model picker discovers new models without reopening the panel or changing the selection', async ({
  page,
}) => {
  await page.goto('/harness.html?state=empty&theme=dark&width=rail&newModel');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const picker = page.locator('.lsai-model');
  await picker.click();
  const fresh = page.getByRole('menuitem', { name: 'Fresh' });
  await expect(fresh).toBeVisible();
  await expect(picker).toHaveAttribute('data-value', 'claude/opus');
  await fresh.click();
  await expect(picker).toHaveAttribute('data-value', 'ollama/fresh');
});

test('the model picker checks again while open and preserves keyboard focus', async ({ page }) => {
  await page.clock.install();
  await page.goto('/harness.html?state=empty&theme=dark&width=rail&newModel=later');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.locator('.lsai-model').click();
  const fresh = page.getByRole('menuitem', { name: 'Fresh' });
  await expect(fresh).toHaveCount(0);
  await page.keyboard.press('ArrowUp');
  const focused = page.getByRole('menuitem', { name: 'gemma4:12b' });
  await expect(focused).toBeFocused();
  await page.clock.fastForward(31_000);
  await expect(fresh).toBeVisible();
  await expect(focused).toBeFocused();
});

test('a live context limit shows a dismissible explanation and leaves the transcript intact', async ({ page }) => {
  await page.goto('/harness.html?state=error&limitError=1');
  const warning = page.getByRole('alert').filter({ hasText: 'context window limit' });
  await expect(page.locator('html')).toHaveAttribute('data-limit-toast', /Context limit reached.*warnings.jsonl/);
  await expect(page.locator('html')).toHaveAttribute('data-warning-file', 'warnings.jsonl');
  const line = await page.locator('html').getAttribute('data-warning-data');
  expect(JSON.parse(line!)).toMatchObject({
    source: 'chat',
    message: 'The context window limit was reached. Reduce attachments.',
  });
  expect(line).not.toContain('private-token');
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByText('The context window limit was reached. Reduce attachments.')).toBeVisible();
});

for (const [tool, label, alternate] of [
  ['continue_api_rounds', 'Continue', 'Stop'],
  ['retry_api_request', 'Retry', 'Stop'],
  ['retry_graph_read', 'Retry', 'Skip'],
] as const) {
  test(`limit card for ${tool} requires an explicit decision`, async ({ page }) => {
    await page.goto('/harness.html?state=review&limitAction=' + tool);
    const card = page.locator('.lsai-card');
    await expect(card.getByRole('button', { name: alternate, exact: true })).toBeVisible();
    await expect(card.getByText('Apply all')).toHaveCount(0);
    await card.getByRole('button', { name: label, exact: true }).click();
    expect(await page.evaluate(() => window.__lsaiFixture!.decisions)).toEqual([
      { id: 'fixture-approval', decision: 'apply' },
    ]);
  });
}

test('a live line limit notice includes the count and report file', async ({ page }) => {
  await page.goto('/harness.html?state=error&limitError=lines');
  await expect(page.locator('html')).toHaveAttribute(
    'data-limit-toast',
    /Result limit reached .*50 lines.*warnings.jsonl/,
  );
  await expect(page.locator('html')).toHaveAttribute('data-warning-data', /result limit.*50 lines/);
  await expect(page.getByRole('alert').filter({ hasText: 'More matches are available' })).toBeVisible();
});

test('activity includes token usage after the action count by default', async ({ page }) => {
  await page.goto('/harness.html?state=starting&theme=light&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.evaluate(() => {
    const send = (seq: number, type: string, data: unknown) =>
      window.__lsaiFixture?.dispatch({
        seq,
        epoch: 'fixture-epoch',
        type,
        ts: Date.now(),
        turnId: 'fixture-turn',
        data,
      });
    send(1, 'tool.start', { callId: 'search', name: 'web_search', label: 'searching the web' });
    send(2, 'tool.end', { callId: 'search', ok: true });
    send(3, 'turn.end', {
      stopReason: 'end',
      elapsedMs: 11000,
      usage: { input_tokens: 125, output_tokens: 12, cache_read_input_tokens: 24, cache_creation_input_tokens: 25 },
    });
  });
  const activity = page.locator('.lsai-steps-head');
  const tokens = page.locator('.lsai-step-tokens');
  await expect(activity).toHaveText('Activity · 11s · 1 action');
  await expect(tokens).toHaveText('Tokens: 125/12, Cache: 24/25');
  for (const width of [420, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(tokens).toBeVisible();
    const head = (await activity.boundingBox())!;
    const usage = (await tokens.boundingBox())!;
    const row = (await page.locator('.lsai-steps').boundingBox())!;
    expect(usage.x).toBeGreaterThan(head.x + head.width);
    expect(Math.abs(usage.y + usage.height / 2 - head.y - head.height / 2)).toBeLessThan(2);
    expect(Math.abs(row.x + row.width - usage.x - usage.width)).toBeLessThan(2);
    expect(await tokens.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test('static SVG drawings render while active markup stays as code', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  const dispatch = (seq: number, type: string, data: Record<string, unknown>) =>
    page.evaluate(
      ([s, t, d]) => {
        type FixtureWindow = Window & { __lsaiFixture?: { dispatch: (event: unknown) => void } };
        (window as FixtureWindow).__lsaiFixture?.dispatch({
          seq: s,
          epoch: 'fixture-epoch',
          type: t,
          ts: 1_794_000_000_000 + Number(s),
          turnId: 'fixture-turn',
          data: d,
        });
      },
      [seq, type, data] as const,
    );

  await dispatch(1, 'text.delta', {
    text: [
      '```svg',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="#123456"/></svg>',
      '```',
      '```svg',
      '<svg><image href="https://example.invalid/"/></svg>',
      '```',
      '```svg',
      '<svg><path onload="alert(1)"/></svg>',
      '```',
      '```svg',
      '<svg><rect fill="url(#external)"/></svg>',
      '```',
    ].join('\n'),
  });
  await dispatch(2, 'turn.end', { stopReason: 'end' });
  await expect(page.locator('.lsai-drawing')).toHaveCount(1);
  await expect(page.locator('.lsai-drawing circle')).toHaveAttribute('fill', '#123456');
  await expect(page.locator('pre code')).toHaveCount(3);
});

test('Claude chat notifications and yes/no approval cards are distinct from warnings', async ({ page }) => {
  await page.goto('/harness.html?state=starting&theme=dark&width=rail');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.evaluate(() => {
    const place = { epoch: 'fixture-epoch', ts: Date.now(), turnId: 'fixture-turn' };
    window.__lsaiFixture?.dispatch({
      ...place,
      seq: 2,
      type: 'notice',
      data: { code: 'chat.notification', message: 'Report ready' },
    });
    window.__lsaiFixture?.dispatch({
      ...place,
      seq: 3,
      type: 'approval.request',
      data: {
        id: 'question',
        chatId: 'fixture-chat',
        turnId: 'fixture-turn',
        createdAt: Date.now(),
        title: 'Question from Claude',
        target: 'Claude',
        tool: 'claude_AskUserQuestion',
        alwaysAsk: true,
        warnings: [],
        body: { kind: 'text', text: 'Include the summary?' },
      },
    });
  });
  await expect(page.locator('html')).toHaveAttribute('data-chat-popup', 'Report ready');
  await expect(page.getByRole('button', { name: 'Yes', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'No', exact: true })).toBeVisible();
  await expect(page.getByText('Include the summary?', { exact: true })).toBeVisible();
});

test('mute repeats hides identical popups and inline notices until reload', async ({ page }) => {
  await page.goto('/harness.html?state=error&limitError=lines');
  const popup = page.locator('.lsai-limit-popup');
  const message = 'Search reached the result limit of 50 lines. More matches are available.';
  const send = (seq: number, text: string) =>
    page.evaluate(
      ([seq, message]) => {
        delete document.documentElement.dataset.limitToast;
        delete document.documentElement.dataset.warningData;
        window.__lsaiFixture?.dispatch({
          seq,
          epoch: 'fixture-epoch',
          ts: Date.now(),
          turnId: 'fixture-turn',
          type: 'notice',
          data: { message },
        });
      },
      [seq, text] as const,
    );
  await popup.getByRole('button', { name: 'Dismiss' }).click();
  await send(2, message);
  await popup.getByRole('button', { name: 'Mute repeats this session' }).click();
  const notices = page.getByText(message, { exact: true });
  await expect(notices).toHaveCount(2);
  await send(3, message);
  await expect(page.locator('html')).toHaveAttribute('data-warning-data', /result limit/);
  await expect(page.locator('html')).not.toHaveAttribute('data-limit-toast', /.+/);
  await expect(popup).toHaveCount(0);
  await expect(notices).toHaveCount(2);
  await send(4, message.replace('50', '15'));
  await expect(popup).toContainText('15 lines');
  await page.reload();
  await expect(popup).toContainText('50 lines');
});

test('microphone shortcut invokes dictation in the focused chat', async ({ page }) => {
  await page.goto('/harness.html?state=empty&theme=dark&width=rail&mic=blocked');
  await expect(page.locator('html')).toHaveAttribute('data-ui-ready', 'true');
  await page.getByRole('textbox').focus();
  await page.keyboard.press('Control+m');
  await expect(page.getByRole('dialog', { name: "macOS is blocking Logseq's microphone" })).toBeVisible();
});

test('context preview leaves the draft intact and activity opens the matching prompt', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto('/harness.html?state=empty&theme=dark&width=rail');
  await page.locator('.lsai-input').fill('My draft');
  await page.locator('.lsai-composer .lsai-plus').click();
  await page.getByRole('menuitem', { name: 'Preview context' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Preview model');
  await dialog.locator('summary').click();
  await expect(dialog.locator('pre')).toHaveText('Use <safe> text.');
  await page.keyboard.press('Escape');
  await expect(page.locator('.lsai-input')).toHaveValue('My draft');
  await page.goto('/harness.html?state=working&theme=dark&width=rail&receipt');
  await page.locator('button.lsai-step-tokens').click({ timeout: 5000 });
  await expect(dialog).toContainText('Receipt model');
  await expect(dialog).toContainText('8,745');
});

for (const theme of ['light', 'dark']) {
  test(`turn context fits the narrow panel in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`/harness.html?state=working&theme=${theme}&width=rail&receipt`);
    await page.locator('button.lsai-step-tokens').click();
    const dialog = page.getByRole('dialog', { name: 'Turn context' });
    await expect(dialog).toContainText('2,762 tokens');
    await expect(dialog.getByRole('meter')).toHaveCount(7);
    await expect(dialog.getByRole('meter', { name: 'System rules' })).toHaveAttribute('value', '1367');
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}
