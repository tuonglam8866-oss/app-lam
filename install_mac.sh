#!/bin/bash
set -e

ZIP_URL="https://github.com/tuonglam8866-oss/app-lam/releases/latest/download/APPLAM_macOS.zip"
TMP_DIR="$(mktemp -d /tmp/applam_mac_setup.XXXXXX)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo ""
echo "============================================"
echo "   CAI DAT TU DONG APPLAM CHO MACOS"
echo "============================================"
echo "1/4 Dang tai APPLAM_macOS.zip tu GitHub..."
curl -fL --progress-bar "$ZIP_URL" -o "$TMP_DIR/APPLAM_macOS.zip"

echo "2/4 Dang giai nen..."
/usr/bin/ditto -xk "$TMP_DIR/APPLAM_macOS.zip" "$TMP_DIR/out"

APP_SRC="$(find "$TMP_DIR/out" -maxdepth 3 -name 'APPLAM.app' -type d | head -n 1)"
if [ -z "$APP_SRC" ] || [ ! -d "$APP_SRC" ]; then
  echo "Khong tim thay APPLAM.app ben trong file zip!"
  exit 1
fi

echo "3/4 Dang cai dat vao /Applications/APPLAM.app..."
if pkill -x "APPLAM" 2>/dev/null; then
  sleep 1
fi

INSTALL_DIR="/Applications"
if [ ! -w "$INSTALL_DIR" ]; then
  INSTALL_DIR="$HOME/Applications"
  mkdir -p "$INSTALL_DIR"
fi
APP_DST="$INSTALL_DIR/APPLAM.app"

rm -rf "$APP_DST"
/usr/bin/ditto "$APP_SRC" "$APP_DST"

echo "4/4 Dang kich hoat & mo APPLAM..."
xattr -cr "$APP_DST" 2>/dev/null || true
codesign --force --deep --sign - "$APP_DST" 2>/dev/null || true

echo "Hoan tat! APPLAM da duoc cai tai: $APP_DST"
open "$APP_DST"
