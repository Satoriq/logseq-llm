import type { IncomingMessage } from 'node:http';
import type {
  MicrophoneLauncherControl,
  MicrophoneLauncherResult,
  MicrophoneLauncherStatus,
} from '../automation/microphone-launcher/index.ts';
import type { AuditLog } from '../observability/audit-log/index.ts';
import { readJsonBody } from './request-body.ts';
import { HttpError } from './http-error.ts';
import { HTTP_STATUS } from '../../../core/src/contracts/http-status.ts';

export type MicrophoneLauncherReply = {
  status: number;
  body: { launcher: MicrophoneLauncherStatus | MicrophoneLauncherResult };
};

export type MicrophoneLauncherRequest = {
  method: string;
  request: IncomingMessage;
  /** Absent when this Bridge process may not build it (not the configured Bridge). */
  launcher: MicrophoneLauncherControl | undefined;
  audit: AuditLog | undefined;
};

/**
 * `GET /v1/microphone-launcher`: whether this Bridge can build "Logseq + Mic". `POST`: build it and put it in
 * the Dock in Logseq's place. The request carries no command, path or argument, only the acknowledgement that
 * the Dock changes, which the visible panel button sends. The caller has already required the plugin token,
 * so models and connected apps can't reach it.
 */
export async function microphoneLauncherReply({
  method,
  request,
  launcher,
  audit,
}: MicrophoneLauncherRequest): Promise<MicrophoneLauncherReply> {
  if (!launcher) throw new HttpError(HTTP_STATUS.notFound, 'Logseq + Mic is unavailable in this bridge process.');
  if (method === 'GET') return { status: HTTP_STATUS.ok, body: { launcher: await launcher.status() } };

  if ((await readJsonBody(request)).confirm !== true) {
    throw new HttpError(
      HTTP_STATUS.badRequest,
      'setting up Logseq + Mic changes the Dock and requires "confirm": true',
    );
  }

  let result: MicrophoneLauncherResult;

  try {
    result = await launcher.install();
  } catch (error) {
    throw new HttpError(HTTP_STATUS.conflict, error instanceof Error ? error.message : 'could not set up Logseq + Mic');
  }

  void audit?.record({
    kind: 'settings',
    chatId: 'bridge',
    tool: 'microphone-launcher',
    outcome: `dock ${result.dock}`,
  });
  return { status: HTTP_STATUS.ok, body: { launcher: result } };
}
