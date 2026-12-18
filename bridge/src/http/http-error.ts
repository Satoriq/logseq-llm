import { HTTP_STATUS } from '../../../core/src/contracts/http-status.ts';

/** A client-safe error response from the local HTTP API. */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function badRequest(message: string): HttpError {
  return new HttpError(HTTP_STATUS.badRequest, message);
}

export function notFound(message = 'not found'): HttpError {
  return new HttpError(HTTP_STATUS.notFound, message);
}
