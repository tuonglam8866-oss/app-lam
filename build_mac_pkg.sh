#!/bin/bash
set -e

ZIP_URL="https://github.com/tuonglam8866-oss/app-lam/releases/latest/download/APPLAM_macOS.zip"
RAW_BASE="https://raw.githubusercontent.com/tuonglam8866-oss/app-lam/main"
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
if [ -d "$APP_RES" ]; then
  TS="$(date +%s)"
  curl -fsSL "$RAW_BASE/mac-loader.js?t=$TS" -o "$APP_RES/loader.js"
  curl -fsSL "$RAW_BASE/mac-main.js?t=$TS" -o "$APP_RES/main.js"
  curl -fsSL "$RAW_BASE/mac-vtp-preload.js?t=$TS" -o "$APP_RES/vtp-preload.js"
  curl -fsSL "$RAW_BASE/mac-jnt-preload.js?t=$TS" -o "$APP_RES/jnt-preload.js"
  curl -fsSL "$RAW_BASE/mac-overlay-preload.js?t=$TS" -o "$APP_RES/overlay-preload.js"
  mkdir -p "$APP_RES/web"
  curl -fsSL "$RAW_BASE/index.html?t=$TS" -o "$APP_RES/web/index.html"
  curl -fsSL "$RAW_BASE/styles.css?t=$TS" -o "$APP_RES/web/styles.css"
  curl -fsSL "$RAW_BASE/app.js?t=$TS" -o "$APP_RES/web/app.js"
fi

APP_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$WORK/payload/APPLAM.app/Contents/Info.plist" 2>/dev/null || echo '8.6.732')"
if grep -q "APP_VERSION = '" "$APP_RES/main.js" 2>/dev/null; then
  JS_VER="$(sed -n "s/.*APP_VERSION = '\([^']*\)'.*/\1/p" "$APP_RES/main.js" | head -n 1)"
  if [ -n "$JS_VER" ]; then
    APP_VER="$JS_VER"
  fi
fi

if [ -f "$APP_RES/package.json" ]; then
  /usr/bin/python3 -c "import json,sys; p=sys.argv[1]; v=sys.argv[2]; d=json.load(open(p,'r',encoding='utf-8')); d['main']='loader.js'; d['version']=v; json.dump(d,open(p,'w',encoding='utf-8'),indent=2)" "$APP_RES/package.json" "$APP_VER" 2>/dev/null || \
    sed -i '' -e 's/"main": *"main.js"/"main": "loader.js"/' -e "s/\"version\": *\"[^\"]*\"/\"version\": \"$APP_VER\"/" "$APP_RES/package.json"
fi
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $APP_VER" "$WORK/payload/APPLAM.app/Contents/Info.plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $APP_VER" "$WORK/payload/APPLAM.app/Contents/Info.plist" 2>/dev/null || true

xattr -cr "$WORK/payload/APPLAM.app" 2>/dev/null || true
codesign --force --deep --sign - "$WORK/payload/APPLAM.app" 2>/dev/null || true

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

rm -f "$OUT_PKG"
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
