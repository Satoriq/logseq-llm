#!/bin/sh
# Builds the helper into voice/build/. Needs only Apple's command line tools.
set -eu
cd "$(dirname "$0")"
swift build -c release
app="build/Logseq AI Voice.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp .build/release/LogseqAIVoice "$app/Contents/MacOS/"
cp Info.plist "$app/Contents/"
# Ad-hoc: it changes with every build, so macOS may ask for the microphone again after one.
codesign --force --sign - "$app"
echo "Built: voice/$app"
