#!/bin/sh
# Builds quietsync.zip for a GitHub Release: the extension folder, unzipping
# to a folder called "quietsync" (what the install page tells people to load).
# The install page links to releases/latest/download/quietsync.zip, so attach
# the file under exactly that name.
set -e
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
cp -R extension "$tmp/quietsync"
rm -f quietsync.zip
(cd "$tmp" && zip -qr - quietsync) > quietsync.zip
rm -rf "$tmp"
echo "Built quietsync.zip ($(grep '"version"' extension/manifest.json | tr -dc '0-9.'))"
