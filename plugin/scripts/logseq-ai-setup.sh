#!/usr/bin/env bash
# Started by Linux through the link that the panel's Install and Turn on buttons open
# (`src/app/bridge-service/linux-setup-link.ts`).

source "$(dirname -- "${BASH_SOURCE[0]}")/run-in-background.sh" || exit 1
run_from_link install-linux.sh 'Logseq AI could not set up the Bridge' --no-token --no-download
