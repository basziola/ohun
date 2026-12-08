#!/bin/bash
# Makes the Windows installer on this Mac: ~/Desktop/Ohun-Windows-Setup.exe
# Downloads the official Electron for Windows (once, kept in win/cache), adds Ohùn's page + Windows shell,
# and packs it with NSIS (brew install makensis). Log: build/win-installer-log.txt
set -e
cd "$(dirname "$0")"
WIN="$(pwd)"; ROOT="$(cd .. && pwd)"
CACHE="$WIN/cache"; STAGE="$ROOT/build/win-stage"; LOG="$ROOT/build/win-installer-log.txt"
VERSION="$(python3 -c 'import json;print(json.load(open("app/package.json"))["version"])')"
mkdir -p "$CACHE" "$ROOT/build"; : > "$LOG"
exec > >(tee -a "$LOG") 2>&1
export LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8   # makensis crashes without a UTF-8 locale

ELECTRON="${ELECTRON:-v45.6.1}"
ZIP="$CACHE/electron-$ELECTRON-win32-x64.zip"
if [ ! -f "$ZIP" ]; then
  echo "• Downloading Electron $ELECTRON for Windows"
  curl -fL --retry 3 -o "$ZIP.part" "https://github.com/electron/electron/releases/download/$ELECTRON/electron-$ELECTRON-win32-x64.zip"
  curl -fsSL -o "$CACHE/SHASUMS256-$ELECTRON.txt" "https://github.com/electron/electron/releases/download/$ELECTRON/SHASUMS256.txt"
  WANT="$(grep " \*electron-$ELECTRON-win32-x64.zip$" "$CACHE/SHASUMS256-$ELECTRON.txt" | cut -d' ' -f1)"
  GOT="$(shasum -a 256 "$ZIP.part" | cut -d' ' -f1)"
  [ -n "$WANT" ] && [ "$WANT" = "$GOT" ] || { echo "Checksum mismatch — download again"; rm -f "$ZIP.part"; exit 1; }
  mv "$ZIP.part" "$ZIP"
fi

echo "• Staging Ohùn $VERSION"
rm -rf "$STAGE"; mkdir -p "$STAGE"
ditto -x -k "$ZIP" "$STAGE"
mv "$STAGE/electron.exe" "$STAGE/Ohun.exe"
rm -f "$STAGE/resources/default_app.asar"
mkdir -p "$STAGE/resources/app"
cp app/main.js app/preload.js app/package.json "$STAGE/resources/app/"
cp -R "$ROOT/web" "$STAGE/resources/app/web"

echo "• Icons"
ICONSET="$ROOT/build/win-iconset"; rm -rf "$ICONSET"
swift "$ROOT/mac/make_icon.swift" "$ICONSET" >/dev/null
sips -z 48 48 "$ICONSET/icon_32x32@2x.png" --out "$ICONSET/icon_48.png" >/dev/null
sips -z 64 64 "$ICONSET/icon_32x32@2x.png" --out "$ICONSET/icon_64.png" >/dev/null
python3 "$WIN/make_ico.py" "$STAGE/resources/app/ohun.ico" \
  "$ICONSET/icon_16x16.png" "$ICONSET/icon_32x32.png" "$ICONSET/icon_48.png" "$ICONSET/icon_64.png" "$ICONSET/icon_128x128.png" "$ICONSET/icon_256x256.png"
cp "$ICONSET/icon_64.png" "$STAGE/resources/app/drag.png"
rm -rf "$ICONSET"

echo "• Packing the installer (NSIS)"
OUT="$ROOT/build/Ohun-Windows-Setup.exe"
makensis -V2 -DVERSION="$VERSION" -DSTAGE="$STAGE" -DOUTFILE="$OUT" "$WIN/ohun.nsi"
mv -f "$OUT" "$HOME/Desktop/Ohun-Windows-Setup.exe"
echo "Done: $HOME/Desktop/Ohun-Windows-Setup.exe ($(du -h "$HOME/Desktop/Ohun-Windows-Setup.exe" | cut -f1))"
