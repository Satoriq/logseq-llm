#!/usr/bin/env bash
# Runs any Bridge command with the same runtime the setup uses, so no separate Node is needed.
#
# Usage: bash bridge.sh doctor | token | connect claude-desktop | …

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"

find_bridge
ensure_node >&2
exec "$node_bin" "$bridge_script" "$@"
