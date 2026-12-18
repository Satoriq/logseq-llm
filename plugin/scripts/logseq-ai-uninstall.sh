#!/usr/bin/env bash
# Started by Linux through the link that the panel's Uninstall button opens
# (`src/app/bridge-service/linux-setup-link.ts`).

source "$(dirname -- "${BASH_SOURCE[0]}")/run-in-background.sh" || exit 1
run_from_link uninstall-linux.sh 'Logseq AI could not uninstall the Bridge'
