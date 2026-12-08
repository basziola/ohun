#!/bin/bash
# Builds Ohùn.app from main.swift + the web page, then opens it.
# Double-click this file, or run it in Terminal. Needs Xcode Command Line Tools (swiftc).
set -e
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"
OUT="$ROOT/build/Ohun.app"
echo "Building Ohùn…"
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"

ARCH="$(uname -m)"
swiftc -O -target "$ARCH-apple-macos12.0" main.swift -o "$OUT/Contents/MacOS/Ohun" \
  -framework Cocoa -framework WebKit -framework AVFoundation

cp Info.plist "$OUT/Contents/Info.plist"
cp -R "$ROOT/web" "$OUT/Contents/Resources/web"

# app icon (drawn once, then cached)
if [ ! -f "$ROOT/build/AppIcon.icns" ]; then
  TMP="$ROOT/build/AppIcon.iconset"
  swift make_icon.swift "$TMP"
  iconutil -c icns "$TMP" -o "$ROOT/build/AppIcon.icns"
  rm -rf "$TMP"
fi
cp "$ROOT/build/AppIcon.icns" "$OUT/Contents/Resources/AppIcon.icns"

codesign --force --deep --sign - "$OUT" >/dev/null 2>&1 || true
echo "Built: $OUT"
if [ "$1" != "--no-open" ]; then open "$OUT"; fi
