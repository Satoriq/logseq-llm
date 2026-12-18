/** Error codes from the JSON-RPC 2.0 specification; `server` is the first of its server-defined range. */
export const JSON_RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  server: -32000,
} as const;
