#!/bin/bash
set -e

ZIP_URL="https://github.com/tuonglam8866-oss/app-lam/releases/download/v8.6.731/APPLAM_macOS.zip"
OUT_PKG="$HOME/Desktop/APPLAM_Setup.pkg"
WORK="$(mktemp -d /tmp/applam_pkg_build.XXXXXX)"
cleanup() {
  rm -rf "$WORK"
}
trap cleanup EXIT

echo ""
echo "============================================"
echo "   DONG GOI BO CAI MACOS (APPLAM_Setup.pkg)"
echo "============================================"

echo "1/5 Dang tai nen Electron APPLAM_macOS.zip..."
curl -fL --progress-bar "$ZIP_URL" -o "$WORK/APPLAM_macOS.zip"
echo "9b9d368b0f6d0daf2d390bb1eb6c4fe144dea5d54597dcdf63a018ad4e1dcb6f  $WORK/APPLAM_macOS.zip" | shasum -a 256 -c -

echo "2/5 Dang giai nen, nap loi OTA macOS & chuan hoa APPLAM.app..."
mkdir -p "$WORK/extract" "$WORK/payload" "$WORK/scripts"
/usr/bin/ditto -xk "$WORK/APPLAM_macOS.zip" "$WORK/extract"

APP_SRC="$(find "$WORK/extract" -maxdepth 3 -name 'APPLAM.app' -type d | head -n 1)"
if [ -z "$APP_SRC" ] || [ ! -d "$APP_SRC" ]; then
  echo "LOI: Khong tim thay APPLAM.app trong file zip!"
  exit 1
fi

/usr/bin/ditto "$APP_SRC" "$WORK/payload/APPLAM.app"

APP_RES="$WORK/payload/APPLAM.app/Contents/Resources/app"
WEB="$(cd "$(dirname "$0")" && pwd)"
ASSETS="$WEB"
if [ "${1:-}" = "--studio" ]; then
  node "$WEB/../tools/optimize.cjs"
  ASSETS="$WEB/../.output/web"
fi
test -f "$APP_RES/package.json"
mkdir -p "$APP_RES/web"
for f in loader main vtp-preload jnt-preload overlay-preload; do
  cp "$WEB/mac-$f.js" "$APP_RES/$f.js"
done
for f in index.html styles.css app.js; do cp "$ASSETS/$f" "$APP_RES/web/$f"; done
APP_VER="$(sed -n 's/^const APP_FRONTEND_VERSION = "\([0-9.]*\)";.*/\1/p' "$ASSETS/app.js" | head -n 1)"
test -n "$APP_VER"
sed -i '' -E "s/^const APP_VERSION = '[0-9.]+';/const APP_VERSION = '$APP_VER';/" "$APP_RES/main.js"
grep -Fq "const APP_VERSION = '$APP_VER';" "$APP_RES/main.js"
if [ -f "$APP_RES/package.json" ]; then
  /usr/bin/python3 -c "import json,sys; p=sys.argv[1]; v=sys.argv[2]; d=json.load(open(p,'r',encoding='utf-8')); d['main']='loader.js'; d['version']=v; json.dump(d,open(p,'w',encoding='utf-8'),indent=2)" "$APP_RES/package.json" "$APP_VER" 2>/dev/null || \
    sed -i '' -e 's/"main": *"main.js"/"main": "loader.js"/' -e "s/\"version\": *\"[^\"]*\"/\"version\": \"$APP_VER\"/" "$APP_RES/package.json"
fi
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $APP_VER" "$WORK/payload/APPLAM.app/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $APP_VER" "$WORK/payload/APPLAM.app/Contents/Info.plist" 2>/dev/null || true

xattr -cr "$WORK/payload/APPLAM.app" 2>/dev/null || true
codesign --force --deep --sign - "$WORK/payload/APPLAM.app"
codesign --verify --deep "$WORK/payload/APPLAM.app"

echo "3/5 Dang tao preinstall & postinstall..."
cat << 'EOF' > "$WORK/scripts/preinstall"
#!/bin/bash
pkill -x "APPLAM" 2>/dev/null || true
sleep 0.5
exit 0
EOF
chmod 755 "$WORK/scripts/preinstall"

cat << 'EOF' > "$WORK/scripts/postinstall"
#!/bin/bash
APP="/Applications/APPLAM.app"
if [ -d "$APP" ]; then
  xattr -cr "$APP" 2>/dev/null || true
  codesign --force --deep --sign - "$APP" 2>/dev/null || true
  CONSOLE_USER="$(stat -f "%Su" /dev/console 2>/dev/null || true)"
  if [ -n "$CONSOLE_USER" ] && [ "$CONSOLE_USER" != "root" ]; then
    sudo -u "$CONSOLE_USER" open "$APP" 2>/dev/null || true
  else
    open "$APP" 2>/dev/null || true
  fi
fi
exit 0
EOF
chmod 755 "$WORK/scripts/postinstall"

echo "4/5 Dang tao file APPLAM_Setup.pkg v$APP_VER (khong relocate)..."
pkgbuild --analyze --root "$WORK/payload" "$WORK/comp.plist" >/dev/null
/usr/libexec/PlistBuddy -c "Set :0:BundleIsRelocatable false" "$WORK/comp.plist" 2>/dev/null || true

if [ -e "$OUT_PKG" ]; then mv "$OUT_PKG" "$OUT_PKG.$(date +%s).bak"; fi
pkgbuild \
  --root "$WORK/payload" \
  --component-plist "$WORK/comp.plist" \
  --scripts "$WORK/scripts" \
  --identifier "com.applam.upyo.dashboard" \
  --version "$APP_VER" \
  --install-location "/Applications" \
  "$WORK/APPLAM_raw.pkg"

mv "$WORK/APPLAM_raw.pkg" "$OUT_PKG"

echo "5/5 Hoan tat! Ban v$APP_VER da co san OTA tu dong cap nhat loi macOS."
ls -lh "$OUT_PKG"
open -R "$OUT_PKG"
