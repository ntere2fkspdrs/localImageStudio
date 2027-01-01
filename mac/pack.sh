#!/bin/bash
# Puts the current image-studio.sh into "Image Studio.zip". Run this after every edit to the script.
set -euo pipefail
cd "$(dirname "$0")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
unzip -q "Image Studio.zip" -d "$work"
cp image-studio.sh "$work/Image Studio.app/Contents/Resources/image-studio.sh"
chmod 755 "$work/Image Studio.app/Contents/Resources/image-studio.sh" "$work/Image Studio.app/Contents/MacOS/ImageStudio"
(cd "$work" && zip -qrX new.zip "Image Studio.app")
mv "$work/new.zip" "Image Studio.zip"
