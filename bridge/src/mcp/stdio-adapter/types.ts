import type { Readable, Writable } from 'node:stream';

export type StdioAnswer = { status: number; text: string };
export type StdioOptions = {
  port: number;
  token: () => Promise<string | undefined>;
  input: Readable;
  output: Writable;
};
