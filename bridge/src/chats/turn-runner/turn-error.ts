/** A request the turn runner refuses, with the HTTP status that explains why. */
export class TurnError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
