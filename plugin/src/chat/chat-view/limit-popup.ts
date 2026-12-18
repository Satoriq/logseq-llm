import { WARNING_POLICY } from '../../../../core/src/contracts/warning-codes.ts';
import { recordWarning, type WarningContext } from '../../shared/warning-log/index.ts';
import { CHAT_VIEW_CLASS, LIMIT_POPUP } from './chat-view-constants.ts';
import { createElement } from '../../shared/dom/element.ts';
import { createButton } from '../../shared/dom/buttons.ts';

const LIMIT_NOTICE =
  /limit|exceed|too (?:large|long|many)|larger than|quota|overload|out of (?:memory|space)|no space|could not (?:be )?(?:save|store)|disk space|maximum|context[_ ]length|context overflow|429|413|timed? out|timeout|truncat|retrying|context (?:window|budget)|resource warning|could not refresh/i;
const CONTENT_LIMIT =
  /truncat|cut off|too (?:large|long|many)|larger than|context[_ ](?:window|length|budget|limit|overflow)|(?:length|output|memory|result|attachment|token|line|character) limit|max(?:imum)?[ _-](?:lines|tokens|context|characters)|\b413\b/i;
let chatPopup: ((message: string) => void) | undefined;
export function onChatNotification(callback: (message: string) => void): void {
  chatPopup = callback;
}
let notify: ((message: string) => void) | undefined;

export function onContentLimit(callback: (message: string) => void): void {
  notify = callback;
}

// Keep exact messages in memory only. Reloading the plugin restores all popups.
const muted = new WeakMap<Document, Map<string, number>>();

export function isMutedNotice(doc: Document, message: string, replayTime?: number): boolean {
  const since = muted.get(doc)?.get(message);
  return since !== undefined && (replayTime === undefined || replayTime > since);
}

const visible = new WeakMap<Document, HTMLElement>();

/** Only live events reach here. Keep the transcript as the permanent record. */
export function showLimitPopup(
  doc: Document,
  message: string,
  options: { force?: boolean; context: WarningContext },
): void {
  const policy = options.context.code && WARNING_POLICY[options.context.code];
  if (policy === 'popup') {
    chatPopup?.(message.replace(/[<>]/g, '').slice(0, 300));
    return;
  }
  // Old bridges and untyped provider errors still arrive as plain text.
  if (
    policy === 'transcript' ||
    (!policy && message.startsWith('Attached notes omitted because the graph could not be read'))
  ) {
    recordWarning(message, options.context);
    return;
  }
  const content = policy ? policy === 'content' : CONTENT_LIMIT.test(message);
  if (!policy && !options.force && !content && !LIMIT_NOTICE.test(message)) return;

  recordWarning(message, options.context);
  if (isMutedNotice(doc, message)) return;
  if (content) notify?.(message);

  visible.get(doc)?.remove();
  const popup = createElement(doc, 'div', { className: CHAT_VIEW_CLASS.popup, attributes: { role: 'alert' } });

  popup.append(
    createElement(doc, 'strong', { text: LIMIT_POPUP.title }),
    createElement(doc, 'div', { text: message }),
    createElement(doc, 'div', {
      className: CHAT_VIEW_CLASS.limitActions,
      children: [
        createButton(doc, {
          className: CHAT_VIEW_CLASS.dismissLimit,
          label: LIMIT_POPUP.mute,
          title: LIMIT_POPUP.muteHint,
          onClick: () => {
            const messages = muted.get(doc) ?? new Map<string, number>();
            messages.set(message, Date.now());
            muted.set(doc, messages);
            popup.remove();
          },
        }),
        createButton(doc, {
          className: CHAT_VIEW_CLASS.dismissLimit,
          label: LIMIT_POPUP.dismiss,
          onClick: () => popup.remove(),
        }),
      ],
    }),
  );
  (doc.querySelector(LIMIT_POPUP.panel) ?? doc.body).append(popup);
  visible.set(doc, popup);
}
