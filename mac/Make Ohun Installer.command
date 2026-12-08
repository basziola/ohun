#!/bin/bash
# Makes the Mac installer: one universal Ohùn.app (Apple Silicon + Intel) inside ~/Desktop/Ohun-Mac.dmg.
# Double-click this file, or run it in Terminal. Needs Xcode Command Line Tools (swiftc). Log: build/installer-log.txt
set -e
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"
B="$ROOT/build/installer"
LOG="$ROOT/build/installer-log.txt"
mkdir -p "$ROOT/build"; : > "$LOG"
exec > >(tee -a "$LOG") 2>&1
echo "Making the Ohùn Mac installer…"
rm -rf "$B"; mkdir -p "$B"
APP="$B/stage/Ohùn.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "• Compiling for Apple Silicon"
swiftc -O -target arm64-apple-macos12.0 main.swift -o "$B/Ohun-arm64" -framework Cocoa -framework WebKit -framework AVFoundation
echo "• Compiling for Intel"
# newer macOS tools lack the x86_64 Swift compatibility libraries; macOS 12+ doesn't need them
swiftc -O -target x86_64-apple-macos12.0 -runtime-compatibility-version none main.swift -o "$B/Ohun-x86_64" -framework Cocoa -framework WebKit -framework AVFoundation
lipo -create "$B/Ohun-arm64" "$B/Ohun-x86_64" -output "$APP/Contents/MacOS/Ohun"
lipo -info "$APP/Contents/MacOS/Ohun"

cp Info.plist "$APP/Contents/Info.plist"
cp -R "$ROOT/web" "$APP/Contents/Resources/web"
if [ ! -f "$ROOT/build/AppIcon.icns" ]; then
  swift make_icon.swift "$B/AppIcon.iconset"
  iconutil -c icns "$B/AppIcon.iconset" -o "$ROOT/build/AppIcon.icns"
fi
cp "$ROOT/build/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
xattr -cr "$APP"
codesign --force --deep --sign - "$APP"
codesign --verify --verbose "$APP"

echo "• Making the disk image"
ln -s /Applications "$B/stage/Applications"
hdiutil create -volname "Ohùn" -srcfolder "$B/stage" -ov -format UDZO -fs HFS+ "$B/Ohun-Mac.dmg" >/dev/null
mv -f "$B/Ohun-Mac.dmg" "$HOME/Desktop/Ohun-Mac.dmg"
echo "Done: $HOME/Desktop/Ohun-Mac.dmg ($(du -h "$HOME/Desktop/Ohun-Mac.dmg" | cut -f1))"
