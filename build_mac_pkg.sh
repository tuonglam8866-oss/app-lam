#!/bin/bash
set -e

ZIP_URL="https://github.com/tuonglam8866-oss/app-lam/releases/latest/download/APPLAM_macOS.zip"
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

echo "1/5 Dang tai APPLAM_macOS.zip moi nhat..."
curl -fL --progress-bar "$ZIP_URL" -o "$WORK/APPLAM_macOS.zip"

echo "2/5 Dang giai nen va chuan hoa APPLAM.app..."
mkdir -p "$WORK/extract" "$WORK/payload" "$WORK/scripts"
/usr/bin/ditto -xk "$WORK/APPLAM_macOS.zip" "$WORK/extract"

APP_SRC="$(find "$WORK/extract" -maxdepth 3 -name 'APPLAM.app' -type d | head -n 1)"
if [ -z "$APP_SRC" ] || [ ! -d "$APP_SRC" ]; then
  echo "LOI: Khong tim thay APPLAM.app trong file zip!"
  exit 1
fi

/usr/bin/ditto "$APP_SRC" "$WORK/payload/APPLAM.app"
xattr -cr "$WORK/payload/APPLAM.app" 2>/dev/null || true
codesign --force --deep --sign - "$WORK/payload/APPLAM.app" 2>/dev/null || true

APP_VER="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$WORK/payload/APPLAM.app/Contents/Info.plist" 2>/dev/null || echo '8.6.730')"
if grep -q "APP_VERSION = '" "$WORK/payload/APPLAM.app/Contents/Resources/app/main.js" 2>/dev/null; then
  JS_VER="$(sed -n "s/.*APP_VERSION = '\([^']*\)'.*/\1/p" "$WORK/payload/APPLAM.app/Contents/Resources/app/main.js" | head -n 1)"
  if [ -n "$JS_VER" ]; then
    APP_VER="$JS_VER"
  fi
fi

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

echo "4/5 Dang tao file APPLAM_Setup.pkg (khong relocate)..."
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

echo "5/5 Hoan tat!"
ls -lh "$OUT_PKG"
open -R "$OUT_PKG"
