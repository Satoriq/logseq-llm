#!/usr/bin/env bash
# Stops and removes the user service. It keeps notes, chats, RAG data and Node for a later reinstall.

set -euo pipefail

unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit="$unit_dir/logseq-ai-bridge.service"
autostart="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/logseq-ai-bridge.desktop"
data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/logseq-ai"
pid_file="$data_dir/bridge.pid"

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user disable --now logseq-ai-bridge.service >/dev/null 2>&1 || true
fi
rm -f -- "$unit" "$autostart" "$data_dir/run-bridge.sh"
if [[ -r "$pid_file" ]]; then
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" >/dev/null 2>&1; then
    command_line="$(ps -p "$pid" -o command= 2>/dev/null || true)"
    if [[ "$command_line" == *'logseq-ai-bridge.ts'* ]]; then
      kill "$pid" >/dev/null 2>&1 || true
    fi
  fi
fi
rm -f -- "$pid_file"
if command -v systemctl >/dev/null 2>&1; then systemctl --user daemon-reload; fi
printf '%s\n' 'Removed the Logseq AI Bridge user service. Local data and the downloaded Node runtime were kept.'
