#!/usr/bin/env bash
# Stops and removes only this user's Logseq AI Bridge LaunchAgent. It keeps notes, chats and RAG data.

set -euo pipefail

label='local.logseq-ai.bridge'
plist="$HOME/Library/LaunchAgents/${label}.plist"
uid="$(id -u)"

launchctl bootout "gui/${uid}/${label}" >/dev/null 2>&1 || true
rm -f -- "$plist"
printf '%s\n' 'Removed the Logseq AI Bridge login service. Local data and the downloaded Node runtime were kept.'
