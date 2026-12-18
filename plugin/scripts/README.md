# Logseq AI Bridge installers

These scripts are shipped beside the plugin so the copied setup command can run the exact Bridge
version packaged with that plugin.

- `install-macos.sh` registers the Bridge as a macOS LaunchAgent. It runs on the Node inside Logseq (the app's
  helper program with `ELECTRON_RUN_AS_NODE=1`), or on an installed Node 24+ if Logseq's does not work. It
  never downloads one.
- `logseq-ai-setup.command` and `logseq-ai-uninstall.command` are what the panel's Bridge service buttons open on
  macOS; Terminal runs them (an unsigned `.app` from a download is refused by Gatekeeper). Both use
  `run-in-background.sh`: it runs `install-macos.sh` or `uninstall-macos.sh` with the PATH of your login shell,
  logs to `~/Library/Application Support/logseq-ai/logs/setup.log` (never the token), writes `started`, `ok` or
  `failed` to `bridge/setup-result.txt` for the panel, and shows an alert if it fails. They must stay executable.
- `bridge.sh` runs any Bridge command on the same runtime, for example `bash bridge.sh doctor`.
- `install-linux.sh` uses an installed Node 24+, else Logseq's own program (found through the `logseq` command it
  installs), else downloads a user-only Node. It then runs the Bridge's own `agent install`: a systemd user service,
  else an XDG autostart entry.
- `logseq-ai-setup.sh` and `logseq-ai-uninstall.sh` are what the panel's buttons start on Linux. A desktop shows a
  script in an editor, so the panel registers it for a `logseq-ai-setup:` link in `~/.local/share/applications` and
  opens that link (`src/app/bridge-service/linux-setup-link.ts`). They use `run-in-background.sh`, log to
  `~/.local/share/logseq-ai/logs/setup.log` and never download a Node. The script removes the registration first, and
  runs only when the panel has just written `pending` to `bridge/setup-result.txt`, because a web page can open a
  link too.
- `install-windows.ps1` uses the running or installed Logseq, else an installed Node 24+, else downloads one to
  `%LOCALAPPDATA%\LogseqAI` (not with `-NoDownload`). Then `agent install` puts one file in the user's Startup folder.
- `logseq-ai-setup.cmd` and `logseq-ai-uninstall.cmd` are what the panel's buttons open on Windows. They run
  `run-in-background.ps1`, the same idea as `run-in-background.sh`; its log is `%LOCALAPPDATA%\LogseqAI\setup.log`.
- `lib.sh` and `lib.ps1` hold what the scripts of one kind share, and `bridge.ps1` is `bridge.sh` for Windows.
  Windows PowerShell 5.1 misreads anything but ASCII in these files, so a test keeps them ASCII.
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
