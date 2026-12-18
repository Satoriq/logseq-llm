import type { IncomingMessage } from 'node:http';
import { HTTP_STATUS } from '../../../core/src/contracts/http-status.ts';
import { toBytes } from '../../../core/src/shared/units.ts';
import { badRequest, HttpError } from './http-error.ts';

/** Enough for a few normal screenshots after base64 encoding, still bounded on localhost. */
export const MAX_HTTP_BODY_BYTES = toBytes({ mebibytes: 12 });

export { isUuid } from '../../../core/src/shared/guards.ts';

export async function readJsonBody(
  request: IncomingMessage,
  limit = MAX_HTTP_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const contentType = (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();

  if (contentType !== 'application/json') {
    throw new HttpError(HTTP_STATUS.unsupportedMediaType, 'Content-Type must be application/json');
  }

  const bodyText = await readBoundedText(request, limit);
  return bodyText.trim() === '' ? {} : requireObject(parseJson(bodyText), 'body must be a JSON object');
}

async function readBoundedText(request: IncomingMessage, limit: number): Promise<string> {
  const declaredLength = Number(request.headers['content-length'] ?? '0');

  if (declaredLength > limit) {
    throw new HttpError(
      HTTP_STATUS.payloadTooLarge,
      `Request too large. The limit is ${limit.toLocaleString('en-US')} bytes including encoded attachments.`,
    );
  }

  const bodyChunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const chunkBuffer = chunk as Buffer;
    totalBytes += chunkBuffer.length;

    if (totalBytes > limit) {
      throw new HttpError(
        HTTP_STATUS.payloadTooLarge,
        `Request too large. The limit is ${limit.toLocaleString('en-US')} bytes including encoded attachments.`,
      );
    }

    bodyChunks.push(chunkBuffer);
  }

  return Buffer.concat(bodyChunks).toString('utf8');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('invalid JSON');
  }
}

/** Checks that a value is a plain JSON object, not null or a list. */
export function requireObject(value: unknown, message: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw badRequest(message);

  return value as Record<string, unknown>;
}

export function optionalString(body: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw badRequest(`"${key}" must be a string`);
  if (value.length > max) throw badRequest(`"${key}" is too long`);

  return value;
}
