#!/usr/bin/env bash
# Stops the Bridge and removes it from login. It keeps notes, chats, RAG data and a downloaded Node.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"

# The Bridge itself knows best how to stop. Without a Node for it, removing the files is still enough.
if find_bridge 2>/dev/null && { find_existing_node || find_linux_logseq; }; then
  "$node_bin" "$bridge_script" agent uninstall || true
fi

config_dir="${XDG_CONFIG_HOME:-$HOME/.config}"
unit='logseq-ai-bridge.service'
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user disable --now "$unit" >/dev/null 2>&1 || true
fi
rm -f -- "$config_dir/systemd/user/$unit" "$config_dir/autostart/logseq-ai-bridge.desktop"
remove_setup_link
# Left by plugin versions before 0.1.123.
rm -f -- "$(logseq_ai_data_directory)/run-bridge.sh" "$(logseq_ai_data_directory)/bridge.pid"
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi
printf '%s\n' 'Removed the Logseq AI Bridge from login. Local data was kept.'
