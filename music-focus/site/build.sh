#!/usr/bin/env bash
# Builds MusicFocus.exe and assembles the download site in music-focus/site/dist (deploy that folder).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dotnet build "$here/../MusicFocus.csproj" -c Release >/dev/null
rm -rf "$here/dist" && mkdir -p "$here/dist"
cp "$here"/index.html "$here"/_headers "$here"/netlify.toml "$here"/*.png "$here"/favicon.ico "$here/dist/"
cp "$here/../bin/Release/net472/MusicFocus.exe" "$here/dist/"
sha=$(sha256sum "$here/dist/MusicFocus.exe" | cut -d' ' -f1)
size_kb=$(( ($(stat -c %s "$here/dist/MusicFocus.exe") + 1023) / 1024 ))
sed -i "s/__SHA256__/$sha/; s/· [0-9]* KB ·/· $size_kb KB ·/" "$here/dist/index.html"
echo "site ready: $here/dist (MusicFocus.exe $size_kb KB, sha256 $sha)"
