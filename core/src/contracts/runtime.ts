/**
 * The shared engine receives these capabilities instead of importing Node
 * crypto. Browser implementations use globalThis.crypto; the Companion uses
 * Node crypto behind its adapter.
 */
export interface IdentityPort {
  randomUUID(): string;
}

export interface DigestPort {
  sha256(value: string): Promise<string>;
}
