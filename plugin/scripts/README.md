# Logseq AI Bridge installers

These scripts are shipped beside the plugin so the copied setup command can run the exact Bridge
version packaged with that plugin.

- `install-macos.sh` installs/uses Node 26+ in the current user's data directory if needed, then
  registers the Bridge as a macOS LaunchAgent.
- `install-linux.sh` installs/uses the same user-only Node runtime, then registers a systemd user
  service.
- `install-windows.ps1` installs/uses it under `%LOCALAPPDATA%\\LogseqAI`, then registers a
  current-user Scheduled Task.
- The matching uninstall scripts stop and remove only that auto-start registration. They retain
  the Bridge's local data (chats, settings, tokens) and the downloaded Node runtime.

`stage-bridge.mjs` copies the runtime-only Bridge files into `plugin/bridge/`, and the shared
`core/` source into `plugin/core/`, during the plugin build. Marketplace/release packaging must include that generated directory and this `scripts/`
directory; no `node_modules` are needed at runtime. It excludes tests, dependencies, Git files and
macOS Finder metadata.

`package-release.mjs` creates the Marketplace ZIP from an explicit runtime allow-list. It includes
the bundled Bridge, installer scripts, built panel, license, icon and README preview, and rejects
development files such as tests and `node_modules`.

`pin-native-models.mjs` regenerates `src/engine/gpu/native-model-manifests.ts`, the pinned commit,
size and SHA-256 of every file each browser-local model loads. Run it only after deliberately changing
a model or its revision (`--check` compares without writing). It contacts huggingface.co; the plugin
never runs it, so shipped fingerprints come from the repo, not from the server that serves the files.
