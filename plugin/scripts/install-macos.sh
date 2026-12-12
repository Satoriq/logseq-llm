#!/usr/bin/env bash
# Installs a user-only Node runtime when needed, then registers the Bridge as a LaunchAgent.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"

find_bridge
ensure_node

printf '%s\n' 'Installing or repairing the Logseq AI Bridge login service…'
"$node_bin" "$bridge_script" agent install

printf '\n%s\n' 'Bridge setup finished. Paste this token into the plugin’s Bridge token setting if it is empty:'
"$node_bin" "$bridge_script" token
