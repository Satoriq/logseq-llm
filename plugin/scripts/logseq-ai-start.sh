#!/usr/bin/env bash
# Start the bundled server once. No service registration or runtime downloads.
set -euo pipefail
umask 077
cd "$(dirname -- "${BASH_SOURCE[0]}")"
source ./lib.sh
if [[ "$(uname -s)" == Linux ]]; then
  remove_setup_link
  # A public URL must never be enough to launch the server.
  ticket=../bridge/setup-result.txt
  [[ "$(cat -- "$ticket" 2>/dev/null)" == start-requested ]] || exit 0
  [[ $(( $(date +%s) - $(stat -c %Y "$ticket") )) -lt 30 ]] || exit 0
  printf started >"$ticket"
  unset LD_LIBRARY_PATH APPDIR ARGV0 OWD
fi
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
export LANG="${LANG:-en_US.UTF-8}"
find_bridge
ensure_node --no-download
nohup "$node_bin" "$bridge_script" start </dev/null >/dev/null 2>&1 &
