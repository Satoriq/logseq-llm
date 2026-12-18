# Starting the Bridge from Logseq without a separate installation

Tested on 18 December 2026 with Logseq Desktop 2.0.4, macOS 26.7.1, the staged Bridge 0.28.136 and Logseq Helper’s Node 24.19.0.

## Recommendation

Ship a small start-only macOS app inside the plugin. Reuse the existing `scripts/bridge.sh start` command. It locates the staged Bridge and runs Logseq Helper with `ELECTRON_RUN_AS_NODE=1`. No system Node, login service, global package or additional download was needed. The launcher is still a native entry point. The browser plugin cannot itself host the existing server.

Use a fixed path resolved from the installed plugin. Start only when Bridge features are enabled and the configured local service is offline. Leave browser-only sessions alone. Check for a running service first, serialize concurrent attempts and respect an explicit stop. Keep login startup optional for external MCP clients and jobs.

Use `logseq.App.openPath` when available, catching missing-method errors. The installed SDK proxy returns a function even for made-up names. Keep the existing desktop preload fallback. Do not retry another launcher just because the return value is undefined. Poll for Bridge health independently. Use the existing pairing handshake and keep the manual fallback.

## Live desktop results

Each run used a temporary copy of the packaged runtime, an isolated home and data directory, a distinct loopback port set in the temporary config, no graph CLI access and no writable graphs. The plugin frame had no user activation. A test supervisor stopped each process after the check or a short deadline. No real graph, credentials, user settings or login services were needed. Timings are individual observations, not a benchmark.

| Launch path | Time for open to return | Health observed by plugin | Result |
| --- | ---: | ---: | --- |
| Parent preload, launcher stayed alive | 30,048 ms | 30,063 ms | Independent health probe succeeded after 609 ms |
| Parent preload, launcher exited promptly | 67 ms | 679 ms | Paired |
| Parent preload, local ZIP unpacked into a path containing spaces | 476 ms | 1,087 ms | Paired |
| SDK openPath, same ZIP, existing desktop pairing writer | 72 ms | 682 ms | Paired |
| SDK openPath and Net.request only, no parent access | 68 ms | 884 ms | Healthy, unverified pairing rejected |

A short-lived launcher should detach the server with standard streams redirected and exit. Waiting for the launcher to finish can delay the panel even when the server is ready. The existing installer already polls independently in [BridgeService](../plugin/src/app/bridge-service/index.ts).

### Authentication

The live frame generated a random one-time secret. The existing desktop `writeFileBytes` method wrote only its SHA-256 digest to the temporary Bridge's pairing request file. Unauthenticated chat listing returned 401. Pairing returned 200, authenticated chat listing returned 200 and replay returned 403. No tokens were printed or saved in plugin settings. `logseq.Net.request` reached the health endpoint. No SDK-only writer for the required package-relative proof file was established. SDK FileStorage uses separate storage.

Use the configured port. A different `--port` disables pairing in [start-command.ts](../bridge/src/cli/start-command.ts). Never grant a token merely because a caller can reach localhost.

## Other options checked

- The iframe and parent window lacked Node globals. A live Web Worker also reported undefined for require and process. Electron utilityProcess requires main-process support. Browser JS or WebAssembly alone cannot run the existing host CLI providers.
- SDK calls to App.spawn and App.runCli returned missing-method errors. The desktop doAction stat call worked. A Node version request via desktop runCli returned a null value. That response alone is inconclusive. Node is outside Logseq’s default command allowlist. No permissions changed.
- Launch Services mapped .ts and .sh to VS Code Insiders, .js to Brave, and .command, an extensionless script and a bare native executable to Terminal. These were association queries, not execution tests. A Node single executable would still need a suitable background launch mechanism.
- A custom protocol, login agent or local HTTP bootstrap requires prior registration or an already running process. A plugin-only browser engine remains an option for browser-local models.
- Windows and Linux were reviewed from source only. Windows has a runtime finder and bridge.ps1. Linux has Logseq runtime discovery and a setup URL handler that writes desktop registration files. Neither has been verified for silent first launch here.
- A local ZIP round trip preserved executable permissions. Gatekeeper separately rejected the unsigned probe with “no usable signature”. A downloaded Marketplace release, signing, notarization, permission prompts, lifecycle after quitting Logseq and simultaneous windows remain untested. Do not remove quarantine or disable Gatekeeper. Test the actual distribution path before promising unattended launch.

## References

[Logseq SDK declarations](https://github.com/logseq/logseq/blob/master/libs/src/LSPlugin.ts) · [Logseq command policy](https://github.com/logseq/logseq/blob/master/src/electron/electron/shell.cljs) · [Electron runtime variables](https://www.electronjs.org/docs/latest/api/environment-variables) · [Electron shell](https://www.electronjs.org/docs/latest/api/shell) · [Electron workers](https://www.electronjs.org/docs/latest/tutorial/multithreading) · [Electron utility processes](https://www.electronjs.org/docs/latest/api/utility-process) · [Apple distribution checks](https://support.apple.com/en-us/102445)
