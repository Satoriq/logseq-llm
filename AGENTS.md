# Logseq AI project memory

## Local diagnostics

- Start with `~/Library/Application Support/logseq-ai/logs/Errors.md` on macOS or use **Settings → Open Error logs**. Match the reported local time to UTC. Check bridge version, failed turn steps, CLI attempts, worker counts and graph discovery fallback. The file drops oldest entries at 50 MB.
- Logseq Desktop uses DevTools port `9223` when launched with `--remote-debugging-port=9223`. Check `http://127.0.0.1:9223/json/version` after a restart. Confirm **AI Sandbox** is active before test writes.

## MCP connections

- Use the privacy-filtered Bridge for AI clients. The external server key is `logseq-ai` (Codex table `[mcp_servers.logseq-ai]`). The Bridge uses `lsq` inside provider turns.
- The local stdio adapter forwards JSON-RPC to `POST http://127.0.0.1:47615/mcp` by default. It uses the client’s bearer token from `~/Library/Application Support/logseq-ai/secrets/mcp-clients.json`. Keep secret values out of source control, chat and logs.
- Logseq Desktop’s separate native endpoint `http://127.0.0.1:12315/mcp` bypasses Bridge privacy filtering. Keep AI clients on the Bridge.

See [local testing notes](docs/HANDOFF.md) and [MCP client configuration](bridge/src/mcp/client-connections/index.ts).
