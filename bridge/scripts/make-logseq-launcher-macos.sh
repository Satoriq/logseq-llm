#!/usr/bin/env bash
# Builds "Logseq + Mic.app" in ~/Applications and puts it in the Dock where Logseq was, so Logseq opened
# from the Dock can use the microphone.
#
# Logseq's app signature lacks macOS's microphone entitlement: opened from the Dock or Finder it is never
# asked and records only silence. Logseq started by this launcher is covered by the launcher's own
# microphone permission instead (macOS asks once, the first time you dictate). Nothing in Logseq changes,
# so Logseq updates keep working. Uses only tools that ship with macOS: osacompile, PlistBuddy, codesign,
# defaults.
#
# Usage: bash make-logseq-launcher-macos.sh [--no-dock] [--no-reveal] [/path/to/Logseq.app]
#   --no-dock     leave the Dock as it is
#   --no-reveal   don't show the launcher in Finder (the Logseq AI Bridge runs it this way)
#   --dock-plist FILE   edit this exported Dock property list instead of the live Dock (for tests)
# The last line of the output is machine-readable: result dock=<replaced|added|already|skipped> app=<path>

set -euo pipefail

readonly LAUNCHER_NAME='Logseq + Mic'
readonly BUNDLE_ID='local.logseq-ai.logseq-mic'
readonly HELPER='open-logseq.sh'
readonly PLIST_BUDDY='/usr/libexec/PlistBuddy'
readonly MICROPHONE_REASON='Logseq, opened by Logseq + Mic, uses the microphone for voice input in Logseq AI.'
readonly STATE_DIR="$HOME/Library/Application Support/$LAUNCHER_NAME"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin ]] || fail 'This launcher is for macOS only; Windows and Linux need no launcher.'

change_dock=true
reveal=true
dock_plist=''
logseq_app='/Applications/Logseq.app'
while (($# > 0)); do
  case "$1" in
    --no-dock) change_dock=false ;;
    --no-reveal) reveal=false ;;
    --dock-plist)
      (($# > 1)) || fail '--dock-plist needs a file'
      dock_plist=$2
      shift
      ;;
    -*) fail "Unknown option: $1" ;;
    *) logseq_app=$1 ;;
  esac
  shift
done
logseq_app="${logseq_app%/}"
[[ -x "$logseq_app/Contents/MacOS/Logseq" ]] ||
  fail "Logseq was not found at $logseq_app. Pass its path: bash $0 /path/to/Logseq.app"

target_dir="$HOME/Applications"
launcher="$target_dir/$LAUNCHER_NAME.app"
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
built="$workdir/$LAUNCHER_NAME.app"

# An AppleScript string literal: backslashes and quotes escaped.
applescript_path="${logseq_app//\\/\\\\}"
applescript_path="${applescript_path//\"/\\\"}"

cat >"$workdir/launcher.applescript" <<APPLESCRIPT
-- Opens Logseq so that it may use the microphone (Logseq AI README, "Voice input").
property logseqApp : "$applescript_path"

on run
	set helper to POSIX path of (path to resource "$HELPER")
	set outcome to do shell script "/bin/sh " & quoted form of helper & " " & quoted form of logseqApp
	if outcome is "already-open" then
		display dialog "Logseq is already open without microphone access: it was opened from Finder or Spotlight, not from $LAUNCHER_NAME." & return & return & "Quit Logseq (Command-Q), then open $LAUNCHER_NAME again." buttons {"OK"} default button "OK" with title "$LAUNCHER_NAME" with icon caution
	else if outcome is "missing" then
		display dialog "Logseq was not found at " & logseqApp & "." & return & return & "Build $LAUNCHER_NAME again with the path to Logseq.app." buttons {"OK"} default button "OK" with title "$LAUNCHER_NAME" with icon stop
	end if
end run
APPLESCRIPT

# Runs inside the launcher, so Logseq becomes the launcher's child and shares its microphone permission.
# Prints one word: started, shown, already-open or missing.
cat >"$workdir/$HELPER" <<HELPER_SCRIPT
#!/bin/sh
logseq_app=\$1
executable="\$logseq_app/Contents/MacOS/Logseq"
state_dir="$STATE_DIR"
pid_file="\$state_dir/logseq.pid"

[ -x "\$executable" ] || { echo missing; exit 0; }

# The main process of the default Logseq; one started with its own --user-data-dir is a separate instance.
running=""
for pid in \$(pgrep -x Logseq); do
  args=\$(ps -o args= -p "\$pid") || continue
  case "\$args" in
    *--user-data-dir*) ;;
    "\$executable"*) running=\$pid; break ;;
  esac
done

if [ -n "\$running" ]; then
  # Started by this launcher earlier: bring it to the front. Otherwise it has no microphone.
  if [ -f "\$pid_file" ] && [ "\$(cat "\$pid_file")" = "\$running" ]; then
    open "\$logseq_app" >/dev/null 2>&1
    echo shown
  else
    echo already-open
  fi
  exit 0
fi

mkdir -p "\$state_dir"
nohup "\$executable" >/dev/null 2>&1 &
echo \$! >"\$pid_file"
echo started
HELPER_SCRIPT

osacompile -o "$built" "$workdir/launcher.applescript" 2>/dev/null
resources="$built/Contents/Resources"
install -m 0755 "$workdir/$HELPER" "$resources/$HELPER"

# Logseq's own icon, so the Dock looks as before. Dropping the compiled asset catalog makes macOS use the .icns.
icon_file="$("$PLIST_BUDDY" -c 'Print :CFBundleIconFile' "$logseq_app/Contents/Info.plist" 2>/dev/null || true)"
if [[ -n "$icon_file" ]]; then
  [[ "$icon_file" == *.icns ]] || icon_file="$icon_file.icns"
  if [[ -f "$logseq_app/Contents/Resources/$icon_file" ]]; then
    cp "$logseq_app/Contents/Resources/$icon_file" "$resources/applet.icns"
    rm -f "$resources/Assets.car"
    "$PLIST_BUDDY" -c 'Delete :CFBundleIconName' "$built/Contents/Info.plist" 2>/dev/null || true
  fi
fi

# macOS files the microphone permission under the bundle identifier; osacompile sets none. The usage text
# is what the permission prompt shows.
"$PLIST_BUDDY" -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$built/Contents/Info.plist"
"$PLIST_BUDDY" -c "Set :NSMicrophoneUsageDescription $MICROPHONE_REASON" "$built/Contents/Info.plist"
# Ad-hoc signature (no developer account): it seals the files changed above.
codesign --force --sign - "$built" 2>/dev/null
codesign --verify --strict "$built"

mkdir -p "$target_dir"
rm -rf "$launcher"
mv "$built" "$launcher"

# A file URL as the Dock writes it: every byte outside the unreserved set percent-encoded.
file_url() {
  local LC_ALL=C path=$1 encoded='' character code hex index
  for ((index = 0; index < ${#path}; index++)); do
    character=${path:index:1}
    case "$character" in
      [A-Za-z0-9/._~-]) encoded+=$character ;;
      *)
        # Bytes above 127 come out negative in the C locale: keep the low byte.
        printf -v code '%d' "'$character"
        printf -v hex '%%%02X' $((code & 255))
        encoded+=$hex
        ;;
    esac
  done
  printf 'file://%s/' "$encoded"
}

# Puts the launcher in the Dock where Logseq is (same place), or at the end when Logseq isn't there.
# Prints replaced, added or already.
swap_dock_tile() {
  local plist=$1 logseq_id index=0 logseq_index=-1 launcher_index=-1 tile_id
  local launcher_url
  launcher_url="$(file_url "$launcher")"
  logseq_id="$("$PLIST_BUDDY" -c 'Print :CFBundleIdentifier' "$logseq_app/Contents/Info.plist")"
  while "$PLIST_BUDDY" -c "Print :persistent-apps:$index" "$plist" >/dev/null 2>&1; do
    tile_id="$("$PLIST_BUDDY" -c "Print :persistent-apps:$index:tile-data:bundle-identifier" "$plist" 2>/dev/null || true)"
    [[ "$tile_id" == "$logseq_id" && $logseq_index -lt 0 ]] && logseq_index=$index
    [[ "$tile_id" == "$BUNDLE_ID" ]] && launcher_index=$index
    index=$((index + 1))
  done

  if ((launcher_index >= 0)); then
    # Already there: just take Logseq out, so the Dock never opens it without the microphone.
    ((logseq_index < 0)) || "$PLIST_BUDDY" -c "Delete :persistent-apps:$logseq_index" "$plist"
    echo already
    return
  fi
  local tile=":persistent-apps:$logseq_index:tile-data"
  if ((logseq_index >= 0)); then
    "$PLIST_BUDDY" -c "Delete $tile:book" "$plist" 2>/dev/null || true
    "$PLIST_BUDDY" -c "Set $tile:file-data:_CFURLString $launcher_url" "$plist"
    "$PLIST_BUDDY" -c "Set $tile:file-label $LAUNCHER_NAME" "$plist"
    "$PLIST_BUDDY" -c "Set $tile:bundle-identifier $BUNDLE_ID" "$plist"
    echo replaced
    return
  fi
  "$PLIST_BUDDY" -c "Add :persistent-apps array" "$plist" 2>/dev/null || true
  tile=":persistent-apps:$index:tile-data"
  "$PLIST_BUDDY" \
    -c "Add :persistent-apps:$index dict" \
    -c "Add :persistent-apps:$index:tile-type string file-tile" \
    -c "Add $tile dict" \
    -c "Add $tile:file-data dict" \
    -c "Add $tile:file-data:_CFURLString string $launcher_url" \
    -c "Add $tile:file-data:_CFURLStringType integer 15" \
    -c "Add $tile:file-label string $LAUNCHER_NAME" \
    -c "Add $tile:bundle-identifier string $BUNDLE_ID" \
    "$plist"
  echo added
}

dock=skipped
backup=''
if [[ $change_dock == true && -n "$dock_plist" ]]; then
  dock="$(swap_dock_tile "$dock_plist")"
elif [[ $change_dock == true ]]; then
  mkdir -p "$STATE_DIR"
  backup="$STATE_DIR/dock-before-$(date +%Y%m%d-%H%M%S).plist"
  defaults export com.apple.dock "$backup"
  cp "$backup" "$workdir/dock.plist"
  dock="$(swap_dock_tile "$workdir/dock.plist")"
  defaults import com.apple.dock "$workdir/dock.plist"
  killall Dock 2>/dev/null || true
fi

printf 'Built: %s\n' "$launcher"
case "$dock" in
  replaced) printf 'The Dock now opens "%s" where Logseq was.\n' "$LAUNCHER_NAME" ;;
  added) printf 'Logseq was not in the Dock; "%s" was added at its end.\n' "$LAUNCHER_NAME" ;;
  already) printf '"%s" was already in the Dock.\n' "$LAUNCHER_NAME" ;;
esac
[[ -z "$backup" ]] || printf 'The Dock as it was: %s\n  (put it back: defaults import com.apple.dock "%s" && killall Dock)\n' "$backup" "$backup"
cat <<DONE

Next: quit Logseq (Command-Q) and open it again from the Dock. The first time you dictate, macOS asks
whether "$LAUNCHER_NAME" may use the microphone: click Allow. If Logseq starts at login, swap it for
"$LAUNCHER_NAME" in System Settings → General → Login Items. Building it again makes macOS ask once more.

DONE
[[ $reveal == false ]] || open -R "$launcher" 2>/dev/null || true
printf 'result dock=%s app=%s\n' "$dock" "$launcher"
