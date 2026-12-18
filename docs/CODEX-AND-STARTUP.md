# Codex sessions and desktop startup

## Codex

The Bridge starts the selected Codex binary with `app-server --stdio` when a file login
and symbolic links are available. Keychain-only setups and hosts that cannot create
the links keep the constrained `exec --json` path. The App Server path was tested with
Codex 0.178.0-alpha.5. Other builds must support the same experimental permission fields.
A failed profile check stops the turn before the user message is submitted.

The server gets a temporary home linking only the existing auth file and sessions folder.
This keeps personal configuration and project instructions out of the chat. The Bridge
checks the named profile, read-only sandbox, disabled network, empty instruction sources
and approval policy on both start and resume. Server requests cannot authorize actions.
Graph calls still go through the filtered lsq endpoint with the current turn's tool list.

Thread IDs survive process exits. Each turn gets a new process because its token, tool
list, prompt and web setting are turn-specific. A warm process would require a way to
replace all four and disconnect prior tools before accepting new work. Ordinary messages
remain queued. The panel sends explicit /steer text with the active Bridge turn ID and
the server checks the Codex turn ID. PDF attachments still use the Bridge PDF tools.

## Starting the Bridge from Logseq Desktop

The plugin launches the bundled server on desktop startup with the existing desktop preload or the
Linux setup link. This runs independently of the optional login service. See the
[desktop tests](BRIDGE-STARTUP-TESTS.md) for the platform constraints and measurements.
