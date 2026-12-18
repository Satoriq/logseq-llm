import type { IncomingMessage } from 'node:http';
import { HTTP_STATUS } from '../../../core/src/contracts/http-status.ts';
import { toBytes } from '../../../core/src/shared/units.ts';
import type { ServerDeps } from './bridge-http-server/types.ts';
import { HttpError } from './http-error.ts';
import { readJsonBody } from './request-body.ts';

const MAX_PAIRING_BODY_BYTES = toBytes({ kibibytes: 1 });

/**
 * `POST /v1/pair`: the panel's token, for the one-time secret whose hash it left beside the Bridge. The only
 * route that hands out a token, so every failure answers the same and says nothing about the request file.
 */
export async function pairingReply(
  request: IncomingMessage,
  { pairing, tokens, audit }: Pick<ServerDeps, 'pairing' | 'tokens' | 'audit'>,
): Promise<{ token: string }> {
  const { secret } = await readJsonBody(request, MAX_PAIRING_BODY_BYTES);
  if (!(await pairing?.claim(secret))) throw new HttpError(HTTP_STATUS.forbidden, 'pairing was not requested');

  void audit?.record({ kind: 'settings', chatId: 'bridge', tool: 'panel-pairing', outcome: 'connected' });
  return { token: tokens.plugin };
}
