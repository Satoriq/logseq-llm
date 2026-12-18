#!/usr/bin/env bash
# Registers the Bridge as a LaunchAgent that runs on Logseq's built-in Node. Downloads nothing.
#
# Usage: bash install-macos.sh [--no-token]
#   --no-token   don't print the Bridge token (the panel's setup app logs the output and pairs by itself)

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"

find_bridge
ensure_node

printf '%s\n' 'Installing or repairing the Logseq AI Bridge login service…'
"$node_bin" "$bridge_script" agent install

[[ "${1:-}" != '--no-token' ]] || exit 0

printf '\n%s\n' 'Bridge setup finished. Paste this token into the plugin’s Bridge token setting if it is empty:'
"$node_bin" "$bridge_script" token
