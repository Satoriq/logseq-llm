#!/bin/bash
# Opened by the panel's Install, Turn on and Reinstall buttons on macOS. A script opens in Terminal, where an
# unsigned .app from a download would be refused by Gatekeeper.

source "$(dirname -- "${BASH_SOURCE[0]}")/run-in-background.sh" || exit 1
echo 'Setting up the Logseq AI Bridge…'
run_in_background install-macos.sh 'Logseq AI could not set up the Bridge' --no-token && echo 'Done. You can close this window.'
