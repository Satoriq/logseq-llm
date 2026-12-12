#!/usr/bin/env bash
# Installs a user-only Node runtime when needed, then starts the Bridge through a user systemd unit.

set -euo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"

find_bridge
ensure_node

data_dir="$(logseq_ai_data_directory)"
runner="$data_dir/run-bridge.sh"
pid_file="$data_dir/bridge.pid"
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit="$unit_dir/logseq-ai-bridge.service"
autostart_dir="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
autostart="$autostart_dir/logseq-ai-bridge.desktop"
mkdir -p "$data_dir/logs" "$unit_dir"

cat >"$runner" <<EOF
#!/usr/bin/env bash
exec $(shell_quote "$node_bin") $(shell_quote "$bridge_script") start
EOF
chmod 700 "$runner"

installed_with_systemd=false
if command -v systemctl >/dev/null 2>&1; then
  quoted_runner="$(systemd_exec_quote "$runner")"
  cat >"$unit" <<EOF
[Unit]
Description=Logseq AI Bridge
After=default.target

[Service]
Type=simple
ExecStart=$quoted_runner
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF

  if systemctl --user daemon-reload && systemctl --user enable --now logseq-ai-bridge.service; then
    installed_with_systemd=true
    rm -f -- "$autostart" "$pid_file"
    printf '%s\n' 'Logseq AI Bridge is enabled for this user through systemd and running.'
  fi
fi

if [[ "$installed_with_systemd" != true ]]; then
  # A graphical XDG session is the safe portable fallback for distributions without a usable
  # systemd --user manager. It intentionally creates only a per-user desktop autostart entry.
  mkdir -p "$autostart_dir"
  desktop_runner="${runner//\\/\\\\}"
  desktop_runner="${desktop_runner//\"/\\\"}"
  cat >"$autostart" <<EOF
[Desktop Entry]
Type=Application
Name=Logseq AI Bridge
Exec="$desktop_runner"
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
  nohup "$runner" >>"$data_dir/logs/bridge.log" 2>&1 &
  printf '%s\n' "$!" >"$pid_file"
  printf '%s\n' 'Logseq AI Bridge is running now and is registered for graphical desktop login.'
fi

printf '\n%s\n' 'Paste this token into the plugin’s Bridge token setting if it is empty:'
"$node_bin" "$bridge_script" token
