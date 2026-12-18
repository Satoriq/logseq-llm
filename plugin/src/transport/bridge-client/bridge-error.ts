import { isRecord } from '../../../../core/src/shared/guards.ts';

/** HTTP statuses the panel tells apart. */
export const BRIDGE_HTTP_STATUS = { unauthorized: 401, forbidden: 403, notFound: 404 } as const;

/** A Bridge answer that wasn't a success: `status` is the HTTP status, 0 when the Bridge wasn't reached. */
export class BridgeError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** True when the Bridge answered but does not accept this panel's token. */
export function isTokenRefused(error: unknown): boolean {
  const status = isRecord(error) ? error.status : undefined;
  return status === BRIDGE_HTTP_STATUS.unauthorized || status === BRIDGE_HTTP_STATUS.forbidden;
}
