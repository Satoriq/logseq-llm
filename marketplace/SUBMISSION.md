# Logseq Marketplace submission

This repository is ready to publish from `Satoriq/logseq-llm`.

## Release

1. Update `plugin/package.json` using SemVer.
2. Push a matching tag, for example `v0.1.0`.
3. The `Publish Logseq plugin release` workflow builds the plugin, stages the bundled Bridge,
   creates `logseq-ai-panel-<version>.zip`, writes a SHA-256 checksum, and attaches both to the
   GitHub release.
4. Download that ZIP and load it as an unpacked plugin once before submitting.

## Marketplace pull request

1. Fork [`logseq/marketplace`](https://github.com/logseq/marketplace).
2. Create `packages/logseq-ai-panel/manifest.json` in the fork.
3. Copy the contents of this directory's `manifest.json` into it.
4. Open a pull request to `logseq/marketplace`.

## Review notes

- This is a desktop-only, Logseq DB-only plugin: `web` is false and both DB flags are true.
- `effect` is intentionally true. The panel uses Logseq's host DOM so it can coexist with the
  editor; it does not grant the plugin permission to run arbitrary operating-system commands.
- Bridge installation remains user initiated. The plugin displays a copyable OS-specific terminal
  command; the script installs Node only under the current user's data directory when needed,
  starts the local Bridge, and registers a per-user start-at-login service.
- The repository README contains a real panel screenshot, as Marketplace asks for.
