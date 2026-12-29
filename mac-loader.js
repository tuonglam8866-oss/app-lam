// APPLAM macOS Core OTA Loader
// Loads OTA-updated main.js from ~/Library/Application Support/AppLam/ota_core/ when available,
// with automatic fallback to bundled main.js if anything fails.
'use strict';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

global.__APPLAM_BUNDLED_DIR__ = __dirname;

function stripBuild(v) {
  return String(v || '').trim().replace(/^(\d+\.\d+\.\d+)\.\d+$/, '$1');
}
function cmpVer(a, b) {
  const pa = String(a).replace(/^[vV]/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^[vV]/, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

let bundledVer = '0.0.0';
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  bundledVer = stripBuild(pkg.version || '0.0.0');
} catch {}
global.__APPLAM_BUNDLED_VERSION__ = bundledVer;

const dataDir = path.join(app.getPath('appData'), 'AppLam');
const otaCoreDir = path.join(dataDir, 'ota_core');
const otaMain = path.join(otaCoreDir, 'main.js');
const otaVerFile = path.join(otaCoreDir, 'ota_core_version.txt');

let useOta = false;
try {
  if (fs.existsSync(otaMain) && fs.existsSync(otaVerFile)) {
    const otaVer = stripBuild(fs.readFileSync(otaVerFile, 'utf8'));
    if (otaVer && cmpVer(otaVer, bundledVer) >= 0) {
      useOta = true;
    } else if (otaVer && cmpVer(otaVer, bundledVer) < 0) {
      // Newer bundled .pkg installed: clear stale OTA core files
      for (const f of fs.readdirSync(otaCoreDir)) {
        try { fs.unlinkSync(path.join(otaCoreDir, f)); } catch {}
      }
    }
  }
} catch {}

if (useOta) {
  try {
    global.__APPLAM_CORE_DIR__ = otaCoreDir;
    require(otaMain);
  } catch (err) {
    console.error('[APPLAM loader] OTA core failed, falling back to bundled main.js:', err);
    try { fs.unlinkSync(otaVerFile); } catch {}
    global.__APPLAM_CORE_DIR__ = __dirname;
    require(path.join(__dirname, 'main.js'));
  }
} else {
  global.__APPLAM_CORE_DIR__ = __dirname;
  require(path.join(__dirname, 'main.js'));
}
