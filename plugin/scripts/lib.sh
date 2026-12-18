#!/usr/bin/env bash
# Shared helpers for the user-invoked macOS/Linux bridge installers.
# On macOS Logseq itself runs the Bridge, so nothing is downloaded. On Linux, Node is downloaded into the
# current user's data directory only when there is no other.

set -euo pipefail

readonly LOGSEQ_AI_MIN_NODE_MAJOR=24
readonly LOGSEQ_AI_DOWNLOAD_NODE_MAJOR=26

script_directory() {
  cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P
}

plugin_directory() {
  cd -- "$(script_directory)/.." && pwd -P
}

bridge_root=""
bridge_script=""

find_bridge() {
  local plugin_root candidate
  plugin_root="$(plugin_directory)"
  # A release has the staged runtime inside the plugin. The sibling fallback makes this work
  # unchanged from a checked-out development repository too.
  for candidate in \
    "$plugin_root/bridge/bin/logseq-ai-bridge.ts" \
    "$(dirname -- "$plugin_root")/bridge/bin/logseq-ai-bridge.ts"; do
    if [[ -f "$candidate" ]]; then
      bridge_script="$(cd -- "$(dirname -- "$candidate")" && pwd -P)/$(basename -- "$candidate")"
      bridge_root="$(cd -- "$(dirname -- "$bridge_script")/.." && pwd -P)"
      return 0
    fi
  done
  printf '%s\n' 'Logseq AI Bridge was not found next to this installer.' >&2
  printf '%s\n' 'Reinstall the complete Logseq AI plugin package, then run this command again.' >&2
  return 1
}

logseq_ai_data_directory() {
  if [[ "$(uname -s)" == 'Darwin' ]]; then
    printf '%s' "$HOME/Library/Application Support/logseq-ai"
  else
    printf '%s' "${XDG_DATA_HOME:-$HOME/.local/share}/logseq-ai"
  fi
}

node_major() {
  "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true
}

node_is_supported() {
  local candidate major
  candidate="$1"
  [[ -x "$candidate" ]] || return 1
  major="$(node_major "$candidate")"
  [[ "$major" =~ ^[0-9]+$ ]] && (( major >= LOGSEQ_AI_MIN_NODE_MAJOR ))
}

node_bin=""

find_existing_node() {
  local candidate
  if command -v node >/dev/null 2>&1; then
    candidate="$(command -v node)"
    if node_is_supported "$candidate"; then
      node_bin="$candidate"
      return 0
    fi
  fi
  local data_dir
  data_dir="$(logseq_ai_data_directory)"
  shopt -s nullglob
  for candidate in "$data_dir"/node/node-v*/bin/node; do
    if node_is_supported "$candidate"; then
      node_bin="$candidate"
      shopt -u nullglob
      return 0
    fi
  done
  shopt -u nullglob
  return 1
}

download_file() {
  local url output
  url="$1"
  output="$2"
  if command -v curl >/dev/null 2>&1; then
    curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error "$url" --output "$output"
  elif command -v wget >/dev/null 2>&1; then
    wget --https-only --quiet --output-document="$output" "$url"
  else
    printf '%s\n' 'This installer needs curl or wget to download Node from nodejs.org.' >&2
    return 1
  fi
}

sha256_matches() {
  local file expected actual
  file="$1"
  expected="$2"
  if command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  elif command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  else
    printf '%s\n' 'This installer needs shasum or sha256sum to verify the official Node download.' >&2
    return 1
  fi
  [[ "$actual" == "$expected" ]]
}

node_download_platform() {
  local os machine
  os="$(uname -s)"
  machine="$(uname -m)"
  case "$os:$machine" in
    Darwin:arm64) printf '%s\n' 'darwin-arm64 tar.gz' ;;
    Darwin:x86_64) printf '%s\n' 'darwin-x64 tar.gz' ;;
    Linux:aarch64|Linux:arm64) printf '%s\n' 'linux-arm64 tar.xz' ;;
    Linux:x86_64|Linux:amd64) printf '%s\n' 'linux-x64 tar.xz' ;;
    *)
      printf 'Unsupported processor for bundled Node setup: %s on %s\n' "$machine" "$os" >&2
      return 1
      ;;
  esac
}

# Every step checks itself: `set -e` does not stop a function whose result the caller tests.
install_official_node() {
  local platform extension base tmp manifest archive expected archive_path archive_stem extracted data_dir node_root
  read -r platform extension < <(node_download_platform) || return 1
  base="https://nodejs.org/dist/latest-v${LOGSEQ_AI_DOWNLOAD_NODE_MAJOR}.x"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/logseq-ai-node.XXXXXX")" || return 1
  manifest="$tmp/SHASUMS256.txt"
  printf '%s\n' "Downloading the official Node ${LOGSEQ_AI_DOWNLOAD_NODE_MAJOR}.x runtime for ${platform}…"
  download_file "$base/SHASUMS256.txt" "$manifest" || return 1
  archive="$(awk -v suffix="-${platform}.${extension}" '$2 ~ (suffix "$") { print $2; exit }' "$manifest")"
  if [[ -z "$archive" ]]; then
    printf '%s\n' "nodejs.org did not list a ${platform} ${extension} archive." >&2
    return 1
  fi
  expected="$(awk -v file="$archive" '$2 == file { print $1; exit }' "$manifest")"
  archive_path="$tmp/$archive"
  download_file "$base/$archive" "$archive_path" || return 1
  if ! sha256_matches "$archive_path" "$expected"; then
    printf '%s\n' 'The Node download checksum did not match nodejs.org. Nothing was installed.' >&2
    return 1
  fi
  archive_stem="${archive%.${extension}}"
  if [[ "$extension" == 'tar.gz' ]]; then
    tar -xzf "$archive_path" -C "$tmp" || return 1
  else
    tar -xJf "$archive_path" -C "$tmp" || return 1
  fi
  extracted="$tmp/$archive_stem"
  if [[ ! -x "$extracted/bin/node" ]]; then
    printf '%s\n' 'The downloaded Node archive had an unexpected layout.' >&2
    return 1
  fi
  data_dir="$(logseq_ai_data_directory)"
  node_root="$data_dir/node"
  mkdir -p "$node_root" || return 1
  if [[ ! -d "$node_root/$archive_stem" ]]; then
    mv "$extracted" "$node_root/$archive_stem" || return 1
  fi
  node_bin="$node_root/$archive_stem/bin/node"
  if ! node_is_supported "$node_bin"; then
    printf '%s\n' "Installed Node does not meet the required ${LOGSEQ_AI_MIN_NODE_MAJOR}+ version." >&2
    return 1
  fi
  printf '%s\n' "Installed Node at $node_bin"
  rm -rf -- "$tmp"
}

# Logseq is an Electron app, and its program acts as plain Node while ELECTRON_RUN_AS_NODE is set.
use_logseq_runtime() {
  ELECTRON_RUN_AS_NODE=1 node_is_supported "$1" || return 1
  node_bin="$1"
  export ELECTRON_RUN_AS_NODE=1
}

# The helper and not the main program, so the Bridge never looks like a second open Logseq.
find_macos_logseq() {
  local app
  for app in "${LOGSEQ_APP:-/Applications/Logseq.app}" "$HOME/Applications/Logseq.app"; do
    use_logseq_runtime "$app/Contents/Frameworks/Logseq Helper.app/Contents/MacOS/Logseq Helper" && return 0
  done
  return 1
}

# On Linux Logseq can be anywhere. It writes its own path into the `logseq` command it installs. While it runs, an
# AppImage also passes its own path on to what it starts, and any other kind shows in /proc.
linux_logseq_candidates() {
  local launcher="$HOME/.local/bin/logseq" process program image="${APPIMAGE:-}"
  if [[ -r "$launcher" ]]; then
    sed -n "s/^ELECTRON_RUN_AS_NODE=1 exec '\([^']*\)' -e .*/\1/p" "$launcher" | head -n 1
  fi
  if [[ "${image##*/}" == [Ll]ogseq* ]]; then printf '%s\n' "$image"; fi
  for process in /proc/[0-9]*/exe; do
    program="$(readlink "$process" 2>/dev/null)" || continue
    if [[ "$program" == */[Ll]ogseq ]]; then printf '%s\n' "$program"; fi
  done
}

find_linux_logseq() {
  local program
  while IFS= read -r program; do
    # An AppImage unpacks itself to a folder that is gone once Logseq quits.
    [[ "$program" == /* && "$program" != */.mount_* ]] || continue
    if use_logseq_runtime "$program" </dev/null; then return 0; fi
  done < <(linux_logseq_candidates | awk '!seen[$0]++')
  return 1
}

report_node() {
  printf '%s\n' "Using $1 $("$node_bin" --version) at $node_bin"
}

ensure_macos_node() {
  if find_macos_logseq; then report_node "Logseq's built-in Node"; return 0; fi
  if find_existing_node; then report_node 'Node'; return 0; fi
  printf '%s\n' 'Logseq was not found in the Applications folder. Move Logseq there and try again.' >&2
  return 1
}

# An installed Node first: its path stays the same when a new Logseq AppImage replaces the old one.
ensure_linux_node() {
  local may_download="${1:-}"
  if find_existing_node; then report_node 'Node'; return 0; fi
  if find_linux_logseq; then report_node "Logseq's built-in Node"; return 0; fi
  if [[ "$may_download" == '--no-download' ]]; then
    printf '%s\n' "No Node ${LOGSEQ_AI_MIN_NODE_MAJOR} or newer was found. The setup command can download it." >&2
    return 1
  fi
  if install_official_node; then return 0; fi
  printf '\n%s\n' "Could not get Node by itself. Install Node ${LOGSEQ_AI_MIN_NODE_MAJOR} or newer with your package manager (the package is usually called nodejs), then run this command again." >&2
  return 1
}

ensure_node() {
  if [[ "$(uname -s)" == 'Darwin' ]]; then ensure_macos_node; else ensure_linux_node "$@"; fi
}

# Exactly what the panel writes (src/app/bridge-service/linux-setup-link.ts).
readonly SETUP_LINK_ASSOCIATION='[Default Applications]
x-scheme-handler/logseq-ai-setup=logseq-ai-setup.desktop'

# The panel registers its setup link in these files for one click; nothing needs them after that.
remove_setup_link() {
  local folder="$HOME/.local/share/applications" file
  rm -f -- "$folder/logseq-ai-setup.desktop"
  for file in "$folder/mimeapps.list" "$folder/defaults.list"; do
    # A list with anything else in it holds your own choices.
    if [[ -f "$file" && "$(<"$file")" == "$SETUP_LINK_ASSOCIATION" ]]; then rm -f -- "$file"; fi
  done
}

shell_quote() {
  local value="$1"
  printf "'%s'" "${value//\'/\'\"\'\"\'}"
}
