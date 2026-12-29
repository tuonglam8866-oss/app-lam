// APPLAM - UPYO Dashboard v8.6.727 - macOS port (Electron)
// Port 1:1 của Program.cs (bản Windows): local server :8618, quét đơn, TTS, popup, pháo hoa, tray, VTP/J&T, OTA web.
'use strict';
const { app, BrowserWindow, Tray, Menu, nativeImage, screen, ipcMain, shell, clipboard, session } = require('electron');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const APP_VERSION = '8.6.738';
const APP_ROOT = global.__APPLAM_BUNDLED_DIR__ || __dirname;
const BUNDLED_VERSION = global.__APPLAM_BUNDLED_VERSION__ || APP_VERSION;
const APPS_SCRIPT_BASE = 'https://script.google.com/macros/s/AKfycbxCZ-Dv4-ywGIyfoB7Vm5RHmKWlpi4T3S5pdkeyl5iN656CbTj7LHtr1EjXTIYUJGLr/exec';
const DEFAULT_UPDATE_BASE = 'https://raw.githubusercontent.com/tuonglam8866-oss/app-lam/main';
const DATA_DIR = path.join(app.getPath('appData'), 'AppLam');
fs.mkdirSync(DATA_DIR, { recursive: true });
app.setPath('userData', path.join(DATA_DIR, 'WV2Profile'));
app.setName('APPLAM');

// ---------------------------------------------------------------- state
let running = true;
let batVoice = true, batPopup = true, batFireworks = false;
let currentApiKey = '';
let sessionUnlocked = false;
let serverPort = 8618;
let httpServer = null;
let tray = null;
let mainWin = null;
let uiRevealed = false;
let allowQuit = false;
let revealTimer = null;
let remoteVersion = APP_VERSION;
let lastUpdateStatus = `Đang dùng bản mới nhất (v${APP_VERSION})`;
let isCheckingUpdate = false;
let lastNotifiedOta = null;
const pendingEvents = [];
const ttsCache = new Map();
let audioChain = Promise.resolve();
const isAutoStartLaunch = process.argv.includes('--autostart') || (os.uptime() * 1000 < 90000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const file = (n) => path.join(DATA_DIR, n);
const RE_HASH = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------- persistence
function readTxt(p) { try { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; } }
function readHashFile(p) { const t = readTxt(p).trim().toLowerCase(); return RE_HASH.test(t) ? t : ''; }
function saveHashFile(p, v) {
  try {
    const t = (v || '').trim().toLowerCase();
    if (!RE_HASH.test(t)) { if (fs.existsSync(p)) fs.unlinkSync(p); } else fs.writeFileSync(p, t, 'utf8');
  } catch {}
}
const readAuthHash = () => readHashFile(file('auth_session.txt'));
const saveAuthHash = (v) => saveHashFile(file('auth_session.txt'), v);
const readApiKey = () => readHashFile(file('api_key.txt'));
const saveApiKey = (v) => saveHashFile(file('api_key.txt'), v);

function loadUserSettings() {
  for (const line of readTxt(file('user_settings.txt')).split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim().toLowerCase();
    if (k === 'voice') { if (v === 'true') batVoice = true; else if (v === 'false') batVoice = false; }
    else if (k === 'popup') { if (v === 'true') batPopup = true; else if (v === 'false') batPopup = false; }
  }
}
function saveUserSettings() {
  try { fs.writeFileSync(file('user_settings.txt'), `voice=${batVoice}\r\npopup=${batPopup}`, 'utf8'); } catch {}
}
function readExtraCodes() {
  const out = [];
  for (const l of readTxt(file('sanpham.txt')).split(/\r?\n/)) {
    const t = l.trim().toUpperCase();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
function saveExtraCode(code) {
  const t = (code || '').trim().toUpperCase();
  if (!t || readExtraCodes().includes(t)) return false;
  try { fs.appendFileSync(file('sanpham.txt'), t + os.EOL, 'utf8'); return true; } catch { return false; }
}

// ---------------------------------------------------------------- autostart (đã tắt hoàn toàn trên macOS)
function isAutoStartEnabled() { return false; }
function setAutoStart() {
  try { app.setLoginItemSettings({ openAtLogin: false }); } catch {}
  return false;
}
function syncAutoStartOnLaunch() {
  if (!app.isPackaged) return;
  try { app.setLoginItemSettings({ openAtLogin: false }); } catch {}
}

// ---------------------------------------------------------------- http helpers
const PRIVATE_UPDATES = 'https://applam-update.nguyen27004.workers.dev';
async function releaseBytes(base,name,num) {
  if (!base.startsWith(PRIVATE_UPDATES + '/')) return fetchBytes(base+'/'+name+'?t='+num);
  try { return await fetchBytes(base+'/'+name,{signedUpdate:true,timeout:30000}); }
  catch(e) {
    if ([401,403].includes(e.status)) throw e;
    return fetchBytes(DEFAULT_UPDATE_BASE+'/'+name+'?t='+num);
  }
}
function fetchBytes(url, { signedUpdate=false, timeout = 60000, ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', redirects = 8 } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const headers = { 'User-Agent': ua, 'Accept-Encoding': 'identity' };
    if (signedUpdate) {
      if (!sessionUnlocked || !currentApiKey || new URL(url).origin!==PRIVATE_UPDATES) throw Object.assign(Error('Session'),{status:401});
      redirects=0;
      const stamp=Date.now();
      const derived=sha256('applam-update-v1:'+currentApiKey);
      const signature=crypto.createHmac('sha256',derived).update('GET\n'+new URL(url).pathname+'\n'+stamp).digest('hex');
      headers.Authorization='Bearer '+stamp+'.'+signature;
    }
    const req = lib.get(url, { headers, timeout }, (res) => {
      if(signedUpdate && res.statusCode!==200){
        res.resume();
        return reject(Object.assign(Error('Update refused'),{status:res.statusCode}));
      }
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(fetchBytes(new URL(res.headers.location, url).toString(), { timeout, ua, redirects: redirects - 1 }));
      }
      if (res.statusCode >= 400) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}
const fetchUtf8 = async (url) => (await fetchBytes(url)).toString('utf8');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const buildScriptUrl = (extra) => currentApiKey ? `${APPS_SCRIPT_BASE}?key=${encodeURIComponent(currentApiKey)}&${extra}` : '';

function httpCall(urlStr, method = 'GET', headers = {}, bodyStr = null, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const reqHeaders = Object.assign({ 'Accept-Encoding': 'identity' }, headers || {});
    let bodyBuf = null;
    if (bodyStr !== null && bodyStr !== undefined && String(method).toUpperCase() === 'POST') {
      bodyBuf = Buffer.from(String(bodyStr), 'utf8');
      reqHeaders['Content-Length'] = Buffer.byteLength(bodyBuf);
    }
    const req = lib.request(u, { method: String(method).toUpperCase(), headers: reqHeaders, timeout }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function extractJwtExp(jwt) {
  try {
    if (!jwt) return 0;
    const parts = String(jwt).split('.');
    if (parts.length < 2) return 0;
    let payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (payload.length % 4) payload += '=';
    const obj = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    const exp = Number(obj && obj.exp);
    return Number.isFinite(exp) ? exp : 0;
  } catch { return 0; }
}

function maskToken(tk) {
  if (!tk) return '';
  return tk.length > 8 ? `${tk.slice(0, 4)}...${tk.slice(-4)}` : '****';
}

// ---------------------------------------------------------------- Viettel Post & J&T Express backend (macOS)
let _vtpCachedJwt = '';
let _vtpCachedJwtAt = 0;
let _vtpJwtPromise = null;
let _vtpUiChain = Promise.resolve();
let _jntUiChain = Promise.resolve();

const vtpTokenPath = () => file('vtp_token.txt');
const vtpWebSessionPath = () => file('vtp_web_session.txt');
const jntTokenPath = () => file('jnt_token.txt');

const readVtpWebToken = () => readTxt(vtpTokenPath()).trim();
function writeVtpWebToken(tk) {
  try { fs.writeFileSync(vtpTokenPath(), String(tk || '').trim(), 'utf8'); } catch {}
}
function writeVtpWebSession(tk) {
  try { fs.writeFileSync(vtpWebSessionPath(), String(tk || '').trim(), 'utf8'); } catch {}
}
function isVtpWebSessionValid() {
  try {
    const p = vtpWebSessionPath();
    if (!fs.existsSync(p)) return false;
    const tk = readTxt(p).trim();
    if (!tk) return false;
    const exp = extractJwtExp(tk);
    return exp === 0 || exp > Math.floor(Date.now() / 1000) + 60;
  } catch { return false; }
}

function readJntAuthToken() {
  try {
    const p = jntTokenPath();
    if (!fs.existsSync(p)) return '';
    const tk = readTxt(p).trim();
    if (!tk) return '';
    const exp = extractJwtExp(tk);
    if (exp === 0 || exp > Math.floor(Date.now() / 1000)) return tk;
  } catch {}
  return '';
}
function writeJntAuthToken(tk) {
  try { fs.writeFileSync(jntTokenPath(), String(tk || '').trim(), 'utf8'); } catch {}
}

async function vtpHttpCall(urlStr, method = 'GET', jsonBody = null, tokenHeader = '') {
  const hdrs = { 'Content-Type': 'application/json; charset=utf-8', 'User-Agent': 'APPLAM/8.6' };
  if (tokenHeader) hdrs.Token = tokenHeader;
  const r = await httpCall(urlStr, method, hdrs, jsonBody, 15000);
  return r.body || '';
}

async function getVtpPartnerJwt(forceRefresh = false) {
  if (!forceRefresh && _vtpCachedJwt && (Date.now() - _vtpCachedJwtAt) < 25 * 60000) {
    return _vtpCachedJwt;
  }
  if (_vtpJwtPromise) return _vtpJwtPromise;
  _vtpJwtPromise = (async () => {
    try {
      const webToken = readVtpWebToken();
      if (!webToken) return '';
      const resp = await vtpHttpCall('https://partner.viettelpost.vn/v2/user/LoginVTP', 'POST', JSON.stringify({ token: webToken }), '');
      let jwt = '';
      try {
        const d = JSON.parse(resp || '{}');
        jwt = (d && d.data && d.data.token) || (d && d.token) || '';
      } catch {
        jwt = jsonField(resp, 'token');
      }
      if (jwt) {
        _vtpCachedJwt = jwt;
        _vtpCachedJwtAt = Date.now();
        return jwt;
      }
      return '';
    } finally {
      _vtpJwtPromise = null;
    }
  })();
  return _vtpJwtPromise;
}

async function jntHttpCall(urlStr, method = 'GET', jsonBody = null, authToken = '') {
  const hdrs = {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'APPLAM/8.6',
    Referer: 'https://khachhang.jtexpress.vn/',
    langtype: 'VN',
  };
  if (authToken) hdrs.authtoken = authToken;
  const r = await httpCall(urlStr, method, hdrs, jsonBody, 20000);
  if (r.statusCode === 401 && (!r.body || !r.body.includes('"httpStatus"'))) {
    return '{"code":401,"httpStatus":401,"fail":true,"authExpired":true,"msg":"Phiên đăng nhập J&T đã hết hạn hoặc bị đăng xuất (401)"}';
  }
  return r.body || '';
}

function centerBounds(w, h) {
  const wa = screen.getPrimaryDisplay().workArea;
  return {
    x: wa.x + Math.max(0, Math.round((wa.width - w) / 2)),
    y: wa.y + Math.max(0, Math.round((wa.height - h) / 2)),
    width: Math.min(w, wa.width),
    height: Math.min(h, wa.height),
  };
}

function runVtpWindowTask({ mvds = [], startTime = '', endTime = '', loginOnly = false, forceClear = false, forceDecrypt = false }) {
  const run = async () => {
    const ses = session.fromPartition('persist:vtp');
    if (forceClear) {
      try { await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'sessionstorage'] }); } catch {}
    }
    const chunksCsv = [];
    if (Array.isArray(mvds) && mvds.length > 0) {
      for (let i = 0; i < mvds.length; i += 250) {
        chunksCsv.push(mvds.slice(i, i + 250).join(','));
      }
    } else if (!loginOnly) {
      chunksCsv.push('');
    }
    const b = centerBounds(1080, 740);
    const win = new BrowserWindow({
      width: b.width,
      height: b.height,
      x: b.x,
      y: b.y,
      show: loginOnly,
      title: loginOnly ? 'Đăng nhập Viettel Post' : 'Kết nối Viettel Post (Trạng thái & COD)...',
      icon: path.join(APP_ROOT, 'assets', 'icon.png'),
      backgroundColor: '#FFFFFF',
      webPreferences: {
        partition: 'persist:vtp',
        preload: resolveCoreFile('vtp-preload.js'),
        contextIsolation: false,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    win.removeMenu?.();

    let netToken = '';
    const hdrHandler = (details, cb) => {
      try {
        const h = details.requestHeaders || {};
        for (const k of Object.keys(h)) {
          if (k.toLowerCase() === 'token') {
            const v = String(h[k] || '').trim();
            if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v)) netToken = v;
          }
        }
      } catch {}
      cb({ requestHeaders: details.requestHeaders });
    };
    ses.webRequest.onBeforeSendHeaders({ urls: ['https://*.viettelpost.vn/*'] }, hdrHandler);

    return new Promise((resolve) => {
      let settled = false;
      let pollTimer = null;
      let pollBusy = false;
      let revealed = loginOnly;
      let waitingDecrypt = false;
      let exportTriggered = false;
      let readyAtMs = 0;
      const startedMs = Date.now();

      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        try { ses.webRequest.onBeforeSendHeaders({ urls: ['https://*.viettelpost.vn/*'] }, null); } catch {}
        try { if (!win.isDestroyed()) win.close(); } catch {}
        resolve(res);
      };

      const revealWin = (title, isDec) => {
        if (win.isDestroyed()) return;
        revealed = true;
        if (isDec) waitingDecrypt = true;
        try {
          win.setTitle(title);
          if (!win.isVisible()) win.show();
          win.focus();
        } catch {}
      };

      win.on('closed', () => {
        if (!settled) {
          finish({ ok: false, cancelled: true, message: loginOnly ? 'Người dùng đã đóng cửa sổ đăng nhập Viettel Post.' : 'Bạn đã hủy đăng nhập Viettel Post.' });
        }
      });

      const targetUrl = forceClear ? 'https://viettelpost.vn/login' : 'https://viettelpost.vn/quan-ly-van-don';
      win.loadURL(targetUrl).catch(() => {});

      pollTimer = setInterval(async () => {
        if (settled || win.isDestroyed() || pollBusy) return;
        pollBusy = true;
        try {
          const probe = await win.webContents.executeJavaScript(`(function(){
            var bt = (document.body && document.body.innerText) ? document.body.innerText.toLowerCase() : '';
            var dec = (bt.indexOf('được giải mã trong') >= 0 || bt.indexOf('duoc giai ma trong') >= 0);
            var encBanner = (!dec && (bt.indexOf('giải mã') >= 0 || bt.indexOf('giai ma') >= 0 || bt.indexOf('đang được mã hóa') >= 0 || bt.indexOf('dang duoc ma hoa') >= 0));
            return {
              href: String(location.href || ''),
              ready: Boolean(window.__vtpToken && window.__vtpDpopPrivKey && window.__vtpDpopJwk),
              token: String(window.__vtpToken || ''),
              started: Boolean(window.__vtpExportStarted),
              done: window.__vtpExportDone || null,
              decrypted: dec,
              needsDecrypt: encBanner
            };
          })()`).catch(() => null);
          if (!probe || settled || win.isDestroyed()) return;

          const tok = probe.token || netToken || '';
          const done = probe.done;

          if (done) {
            if (done.ok) {
              return finish({ ok: true, files: Array.isArray(done.files) ? done.files : [] });
            }
            if (done.needDecrypt) {
              exportTriggered = false;
              revealWin("Viettel Post đang bật Mã hóa — Bấm nút 'Giải mã' ở góc dưới trái, app sẽ TỰ ĐỘNG tải COD ngay!", true);
              await win.webContents.executeJavaScript('(function(){ window.__vtpExportStarted=false; window.__vtpExportDone=null; })()').catch(() => {});
              return;
            }
            if (done.needLogin) {
              exportTriggered = false;
              waitingDecrypt = false;
              revealWin('Đăng nhập Viettel Post (1 lần để tự lấy Trạng thái & COD)', false);
              await win.webContents.executeJavaScript("(function(){ window.__vtpToken=''; window.__vtpExportStarted=false; window.__vtpExportDone=null; location.href='https://viettelpost.vn/login'; })()").catch(() => {});
              return;
            }
            return finish({ ok: false, message: done.error || 'Không xuất được dữ liệu từ Viettel Post.' });
          }

          if (waitingDecrypt) {
            if (!probe.decrypted || !probe.ready) return;
            waitingDecrypt = false;
          }

          if (probe.ready && !probe.started && !exportTriggered) {
            if (!loginOnly) {
              if (!readyAtMs) readyAtMs = Date.now();
              if (probe.needsDecrypt || (forceDecrypt && !probe.decrypted)) {
                revealWin("Viettel Post đang bật Mã hóa — Bấm nút 'Giải mã' ở góc dưới trái, app sẽ TỰ ĐỘNG tải COD ngay!", true);
                return;
              }
              if (!probe.decrypted && (Date.now() - readyAtMs) < 1600) {
                return;
              }
            }
            exportTriggered = true;
            if (tok) {
              writeVtpWebToken(tok);
              writeVtpWebSession(tok);
              _vtpCachedJwt = '';
              _vtpCachedJwtAt = 0;
            }
            if (loginOnly) {
              return finish({ ok: true, token: tok });
            }
            try { if (win.isVisible()) win.hide(); } catch {}
            const argJson = `${JSON.stringify(chunksCsv)},${JSON.stringify(startTime)},${JSON.stringify(endTime)}`;
            await win.webContents.executeJavaScript(`window.__vtpStartExport(${argJson});`).catch((err) => {
              finish({ ok: false, message: 'Lỗi gọi xuất dữ liệu Viettel Post: ' + (err && err.message || err) });
            });
            return;
          }

          const hrefLower = String(probe.href || '').toLowerCase();
          const isLoginUrl = hrefLower.includes('/login') || hrefLower.includes('/dang-nhap') || hrefLower.includes('sso.viettelpost');
          const elapsedSec = (Date.now() - startedMs) / 1000;
          if (!probe.ready && (isLoginUrl || elapsedSec >= 5.5)) {
            revealWin('Đăng nhập Viettel Post (1 lần để tự lấy Trạng thái & COD)', false);
          } else if (!revealed && elapsedSec >= 60) {
            finish({ ok: false, message: 'Hết thời gian chờ kết nối Viettel Post.' });
          }
        } finally {
          pollBusy = false;
        }
      }, 400);
    });
  };
  const next = _vtpUiChain.then(run, run);
  _vtpUiChain = next.catch(() => {});
  return next;
}

function runJntLoginDialog(forceClear = false) {
  const run = async () => {
    const initialTk = readJntAuthToken();
    const ses = session.fromPartition('persist:jnt');
    if (forceClear) {
      try { await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'sessionstorage'] }); } catch {}
    }

    const b = centerBounds(1080, 740);
    const win = new BrowserWindow({
      width: b.width,
      height: b.height,
      x: b.x,
      y: b.y,
      show: true,
      title: 'Đăng nhập J&T Express',
      icon: path.join(APP_ROOT, 'assets', 'icon.png'),
      backgroundColor: '#FFFFFF',
      webPreferences: {
        partition: 'persist:jnt',
        preload: resolveCoreFile('jnt-preload.js'),
        contextIsolation: false,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    win.removeMenu?.();
    win.focus();

    let netJntToken = '';
    const rejectedTokens = new Set();
    if (!forceClear && initialTk) {
      // Nếu phiên cũ vẫn hợp lệ ở ngoài nhưng user bấm Đăng nhập lại -> không chấp nhận token cũ
    }
    const hdrHandler = (details, cb) => {
      try {
        const h = details.requestHeaders || {};
        for (const k of Object.keys(h)) {
          if (k.toLowerCase() === 'authtoken') {
            const v = String(h[k] || '').trim();
            if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v)) netJntToken = v;
          }
        }
      } catch {}
      cb({ requestHeaders: details.requestHeaders });
    };
    ses.webRequest.onBeforeSendHeaders({ urls: ['https://*.jtexpress.vn/*'] }, hdrHandler);

    return new Promise((resolve) => {
      let settled = false;
      let pollTimer = null;
      let pollBusy = false;
      let verifying = false;

      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        try { ses.webRequest.onBeforeSendHeaders({ urls: ['https://*.jtexpress.vn/*'] }, null); } catch {}
        try { if (!win.isDestroyed()) win.close(); } catch {}
        resolve(res);
      };

      win.on('closed', () => {
        if (!settled) {
          finish({ ok: false, cancelled: true, message: 'Người dùng đã đóng cửa sổ đăng nhập J&T' });
        }
      });

      win.loadURL('https://khachhang.jtexpress.vn/login').catch(() => {});

      pollTimer = setInterval(async () => {
        if (settled || win.isDestroyed() || pollBusy || verifying) return;
        pollBusy = true;
        try {
          const probe = await win.webContents.executeJavaScript(`(function(){
            var lsTok = '';
            try {
              for (var i = 0; i < localStorage.length; i++) {
                var v = String(localStorage.getItem(localStorage.key(i)) || '').trim();
                if (/^eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/.test(v)) { lsTok = v; break; }
              }
            } catch(e){}
            return { href: String(location.href || ''), hookTok: String(window.__applamCapturedJntToken || ''), lsTok: lsTok };
          })()`).catch(() => null);
          if (!probe || settled || win.isDestroyed()) return;

          const href = String(probe.href || '').toLowerCase();
          if (href.includes('/login')) return;

          const cand = (probe.hookTok || netJntToken || probe.lsTok || '').trim();
          if (!cand || rejectedTokens.has(cand)) return;

          const nowSec = Math.floor(Date.now() / 1000);
          const exp = extractJwtExp(cand);
          if (exp > 0 && exp <= nowSec + 60) {
            rejectedTokens.add(cand);
            return;
          }

          verifying = true;
          try { win.setTitle('Đăng nhập J&T Express — Đang xác nhận phiên...'); } catch {}
          let valid = false;
          try {
            const testResp = await jntHttpCall('https://ylvipapi.jtexpress.vn/api/baseData/settlement', 'GET', null, cand);
            if (testResp && testResp.includes('"code":1')) valid = true;
          } catch {}

          if (settled || win.isDestroyed()) return;
          verifying = false;
          if (valid) {
            writeJntAuthToken(cand);
            return finish({ ok: true, token: cand });
          }
          rejectedTokens.add(cand);
          try { win.setTitle('Đăng nhập J&T Express'); } catch {}
        } finally {
          pollBusy = false;
        }
      }, 350);
    });
  };
  const next = _jntUiChain.then(run, run);
  _jntUiChain = next.catch(() => {});
  return next;
}

function jsonField(json, field) {
  const m = new RegExp('"' + field + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"').exec(json || '');
  if (!m) return '';
  try { return JSON.parse('"' + m[1] + '"'); } catch { return m[1]; }
}

// ---------------------------------------------------------------- CSV (giống ParseCsvLines)
function parseCsv(text) {
  const rows = []; if (!text) return rows;
  let row = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; cur += ' '; }
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = ''; rows.push(row); row = [];
    } else cur += c;
  }
  if (cur.length > 0 || row.length > 0) { row.push(cur); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------- order helpers
const chuanHoaMkt = (m) => {
  const t = (m || '').trim(); if (!t) return '';
  return ['MKT', 'MARKETER', 'TÊN MKT', 'SALE', 'TÊN', 'NAME'].includes(t.toUpperCase()) ? '' : t;
};
const chuanHoaSp = (s) => {
  const t = (s || '').trim(); if (!t) return 'Sản phẩm';
  return ['DÒNG SP', 'DONG SP', 'SẢN PHẨM', 'SAN PHAM', 'MÃ SP'].includes(t.toUpperCase()) ? 'Sản phẩm' : t;
};
const TIME_RES = [
  [/^(\d{4})-(\d{2})-(\d{2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/, [1, 2, 3, 4, 5, 6]],
  [/^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/, [3, 2, 1, 4, 5, 6]],
  [/^(\d{4})\/(\d{2})\/(\d{2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/, [1, 2, 3, 4, 5, 6]],
];
// trả về mili-giây "giờ VN" coi như UTC để so sánh với (now + 7h)
function parseOrderTimeVn(s) {
  const t = (s || '').trim(); if (!t) return null;
  for (const [re, ix] of TIME_RES) {
    const m = re.exec(t); if (!m) continue;
    const g = ix.map((i) => (m[i] === undefined ? 0 : parseInt(m[i], 10)));
    return Date.UTC(g[0], g[1] - 1, g[2], g[3], g[4], g[5]);
  }
  return null;
}
const buildRowKey = (tg, sdt, ten) =>
  `${(tg || '').trim()}_${(sdt || '').replace(/\D/g, '').replace(/^0+/, '')}_${(ten || '').trim().toUpperCase()}`;

// ---------------------------------------------------------------- audio (macOS)
const FIREWORKS_WAV = path.join(os.tmpdir(), 'applam_chime_v231.wav');
function ensureChimeWav() {
  if (fs.existsSync(FIREWORKS_WAV)) return FIREWORKS_WAV;
  const sr = 44100, n = Math.floor(sr * 0.72);
  const L = new Float32Array(n);
  const starts = [0, 0.11], freqs = [1046.5, 1318.51], amps = [0.34, 0.38], decay = [8.5, 5.8];
  for (let i = 0; i < 2; i++) {
    const s0 = Math.floor(starts[i] * sr);
    for (let j = s0; j < n; j++) {
      const t = (j - s0) / sr;
      const env = Math.min(1, t / 0.006) * Math.exp(-t * decay[i]);
      const v = Math.sin(2 * Math.PI * freqs[i] * t) * 0.85 + Math.sin(2 * Math.PI * freqs[i] * 2 * t) * 0.15;
      L[j] += v * env * amps[i];
    }
  }
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeInt32LE(16, 16); buf.writeInt16LE(1, 20); buf.writeInt16LE(2, 22); buf.writeInt32LE(sr, 24);
  buf.writeInt32LE(sr * 4, 28); buf.writeInt16LE(4, 32); buf.writeInt16LE(16, 34); buf.write('data', 36); buf.writeInt32LE(n * 4, 40);
  for (let k = 0; k < n; k++) {
    const v = Math.max(-0.95, Math.min(0.95, L[k] * 0.6));
    const s = Math.trunc(v * 32767);
    buf.writeInt16LE(s, 44 + k * 4); buf.writeInt16LE(s, 46 + k * 4);
  }
  try { fs.writeFileSync(FIREWORKS_WAV, buf); } catch {}
  return FIREWORKS_WAV;
}
function playFile(p, wait) {
  return new Promise((resolve) => {
    try {
      const c = spawn('/usr/bin/afplay', [p], { stdio: 'ignore' });
      c.on('error', () => resolve(false));
      c.on('exit', (code) => resolve(code === 0));
      if (!wait) resolve(true);
    } catch { resolve(false); }
  });
}
const playChime = (force) => { if (!batVoice && !force) return; try { playFile(ensureChimeWav(), false); } catch {} };
function sayFallback(text) {
  return new Promise((resolve) => {
    execFile('/usr/bin/say', [text], () => resolve());
  });
}
const TU_DIEN = [['victora', 'vích to ra'], ['victoria', 'vích to ri a'], ['upyo', 'úp đo'], ['combo', 'com bo'],
  ['piany', 'pi a ni'], ['set', 'sét'], ['vip', 'víp'], ['pro', 'prồ']];
function chuanHoaTiengAnh(text) {
  let t = (text || '').toLowerCase();
  for (const [k, v] of TU_DIEN) t = t.split(k).join(v);
  return t;
}
async function fetchGoogleTts(text) {
  const t = chuanHoaTiengAnh(text);
  const c = ttsCache.get(t); if (c && c.length > 200) return c;
  const q = encodeURIComponent(t);
  for (const url of [
    `https://translate.google.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q=${q}`,
    `https://translate.googleapis.com/translate_tts?client=gtx&ie=UTF-8&tl=vi&q=${q}`]) {
    try {
      const b = await fetchBytes(url, { timeout: 2500, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' });
      if (b && b.length > 200) { if (ttsCache.size > 40) ttsCache.clear(); ttsCache.set(t, b); return b; }
    } catch {}
  }
  return null;
}

// Hạ âm lượng các app khác (Spotify / Music) khi đọc thông báo, rồi khôi phục
function osa(script) {
  return new Promise((resolve) => execFile('/usr/bin/osascript', ['-e', script], { timeout: 4000 }, (e, out) => resolve(e ? '' : String(out).trim())));
}
async function fadeOutOthers() {
  const restore = [];
  for (const appName of ['Spotify', 'Music']) {
    const running = await osa(`application "${appName}" is running`);
    if (running !== 'true') continue;
    const state = await osa(`tell application "${appName}" to player state as string`);
    if (state !== 'playing') continue;
    const vol = parseInt(await osa(`tell application "${appName}" to sound volume`), 10);
    if (!(vol > 1)) continue;
    restore.push({ appName, vol });
    (async () => {
      for (let i = 1; i <= 6; i++) {
        const v = Math.round(vol * (1 - i / 6));
        await osa(`tell application "${appName}" to set sound volume to ${v}`);
      }
    })();
  }
  if (restore.length) await sleep(350);
  return restore;
}
async function fadeInOthers(restore) {
  for (const r of restore || []) {
    (async () => {
      for (let i = 1; i <= 6; i++) {
        await osa(`tell application "${r.appName}" to set sound volume to ${Math.round(r.vol * i / 6)}`);
      }
    })();
  }
}

const withAudioLock = (fn) => { const p = audioChain.then(fn, fn); audioChain = p.catch(() => {}); return p; };

async function playVoiceMp3(ttsBytes, text) {
  if (ttsBytes && ttsBytes.length > 0) {
    const tmp = path.join(os.tmpdir(), `applam_${Date.now()}.mp3`);
    try {
      fs.writeFileSync(tmp, ttsBytes);
      if (await playFile(tmp, true)) return;
    } catch {} finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  await sayFallback(text);
}

// ThongBaoDonMoiTronGoi
async function thongBaoDonMoi(title, message, voiceText, force, onAfterFadeOut, skipFireworks) {
  const showPopup = batPopup || force;
  const playVoice = !!(voiceText && voiceText.trim()) && (batVoice || force);
  const playFw = playVoice;
  let called = false;
  const after = () => { if (!called) { called = true; try { onAfterFadeOut && onAfterFadeOut(); } catch {} } };
  if (!(showPopup || playVoice || playFw)) { after(); return; }
  // Bật popup góc màn hình ngay lập tức, không bị giữ bởi AudioLock hay mạng TTS
  let popupShownEarly = false;
  if (skipFireworks && showPopup) {
    showCornerPopupVisualOnly(title, message, force, skipFireworks);
    popupShownEarly = true;
  }
  await withAudioLock(async () => {
    let restore = [];
    try {
      const [tts] = await Promise.all([
        playVoice ? fetchGoogleTts(voiceText).catch(() => null) : Promise.resolve(null),
        (async () => {
          if (playFw) { try { ensureChimeWav(); } catch {} }
          if (playFw || playVoice) { try { restore = await fadeOutOthers(); } catch {} }
        })(),
      ]);
      if (!popupShownEarly && (showPopup || playFw)) showCornerPopupVisualOnly(title, message, force, skipFireworks);
      after();
      if (playFw) { playChime(force); if (tts || playVoice) await sleep(320); }
      if (tts) await playVoiceMp3(tts, voiceText);
      else if (playVoice) await sayFallback(voiceText);
      else if (playFw) await sleep(1400);
    } finally { await fadeInOthers(restore); }
  });
  after();
}
async function docAmThanh(text, force) {
  if (!text || !text.trim() || (!batVoice && !force)) return;
  await withAudioLock(async () => {
    try { ensureChimeWav(); } catch {}
    const tts = await fetchGoogleTts(text).catch(() => null);
    const restore = await fadeOutOthers().catch(() => []);
    try {
      playChime(force); await sleep(320);
      await playVoiceMp3(tts, text);
    } finally { await fadeInOthers(restore); }
  });
}

// ---------------------------------------------------------------- toast + fireworks windows
const activeToasts = [];
function showCornerPopupVisualOnly(title, message, force, skipFireworks) {
  const popup = batPopup || force;
  const fw = batFireworks && !skipFireworks;
  if (!popup && !fw) return;
  try {
    if (fw) showFireworks();
    if (popup) showToast(title, message);
  } catch {}
}
function showFireworks() {
  const wa = screen.getPrimaryDisplay().workArea;
  const w = Math.min(960, wa.width), h = Math.min(680, wa.height);
  const win = new BrowserWindow({
    x: wa.x + wa.width - w, y: wa.y + wa.height - h, width: w, height: h,
    frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, show: false, alwaysOnTop: true, backgroundColor: '#00000000',
    webPreferences: { preload: resolveCoreFile('overlay-preload.js'), contextIsolation: true },
  });
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(APP_ROOT, 'overlay', 'fireworks.html'), { query: { w: String(w), h: String(h) } });
  win.once('ready-to-show', () => win.showInactive());
}
function showToast(title, message) {
  const wa = screen.getPrimaryDisplay().workArea;
  const lines = String(message || '').split(/[\n\r]+/).filter(Boolean);
  let rows = [];
  if (lines.length === 0) rows.push(['Vừa có đơn hàng mới!', '']);
  else if (lines.length === 1) rows.push([lines[0].trim(), '']);
  else for (let i = 0; i < lines.length; i += 2) rows.push([lines[i].trim(), i + 1 < lines.length ? lines[i + 1].trim() : '']);
  const extra = Math.max(0, rows.length - 3);
  rows = rows.slice(0, 3);
  const cardH = 54 + rows.length * 30 + (extra > 0 ? 18 : 0) + 20;
  const formW = 388, formH = cardH + 60;
  let off = 0;
  for (let i = activeToasts.length - 1; i >= 0; i--) {
    const t = activeToasts[i];
    if (!t || t.isDestroyed()) activeToasts.splice(i, 1);
    else off += t.getBounds().height - 60 + 10;
  }
  if (off > wa.height - formH - 40) off = 0;
  const targetY = wa.y + wa.height - formH - 4 - off;
  const startY = targetY + 24;
  const x = wa.x + wa.width - formW - 4;
  const win = new BrowserWindow({
    x, y: startY, width: formW, height: formH, frame: false, transparent: true, hasShadow: false,
    resizable: false, movable: false, focusable: false, skipTaskbar: true, show: false, alwaysOnTop: true,
    backgroundColor: '#00000000', opacity: 1,
    webPreferences: { preload: resolveCoreFile('overlay-preload.js'), contextIsolation: true },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const hh = String(new Date().getHours()).padStart(2, '0'), mm = String(new Date().getMinutes()).padStart(2, '0');
  const data = { title: (title && title.trim()) || 'UPYO NỔ ĐƠN MỚI!', time: `${hh}:${mm}`, rows, extra, cardH };
  win.loadFile(path.join(APP_ROOT, 'overlay', 'toast.html'), { query: { d: JSON.stringify(data) } });
  activeToasts.push(win);
  win._toastId = win.id;
  win.once('ready-to-show', () => {
    win.showInactive();
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (win.isDestroyed()) return clearInterval(iv);
      const a = Math.min(1, (Date.now() - t0) / 220), q = a - 1, e = q * q * q + 1;
      win.setPosition(x, Math.round(startY + (targetY - startY) * e));
      if (a >= 1) clearInterval(iv);
    }, 15);
  });
  win.on('closed', () => { const i = activeToasts.indexOf(win); if (i >= 0) activeToasts.splice(i, 1); });
}
ipcMain.on('toast-close', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w && !w.isDestroyed()) w.close(); });
ipcMain.on('toast-expire', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender); if (!w || w.isDestroyed()) return;
  const b = w.getBounds(), t0 = Date.now();
  const iv = setInterval(() => {
    if (w.isDestroyed()) return clearInterval(iv);
    const a = Math.min(1, (Date.now() - t0) / 150);
    w.setOpacity(1 - a); w.setPosition(b.x, Math.round(b.y + 6 * a));
    if (a >= 1) { clearInterval(iv); w.close(); }
  }, 15);
});
ipcMain.on('overlay-done', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w && !w.isDestroyed()) w.close(); });

// ---------------------------------------------------------------- OTA web & macOS core update
const otaDir = () => { const d = path.join(DATA_DIR, 'ota_web'); fs.mkdirSync(d, { recursive: true }); return d; };
const otaCoreDir = () => { const d = path.join(DATA_DIR, 'ota_core'); fs.mkdirSync(d, { recursive: true }); return d; };
const MAC_CORE_FILES = [
  ['mac-main.js', 'main.js'],
  ['mac-vtp-preload.js', 'vtp-preload.js'],
  ['mac-jnt-preload.js', 'jnt-preload.js'],
  ['mac-overlay-preload.js', 'overlay-preload.js'],
];
function resolveCoreFile(name) {
  try {
    const p = path.join(otaCoreDir(), name);
    if (fs.existsSync(p) && fs.statSync(p).size > 32) return p;
  } catch {}
  return path.join(APP_ROOT, name);
}
function loadCoreFileBytes(name) {
  try { return fs.readFileSync(resolveCoreFile(name)); } catch { return Buffer.alloc(0); }
}
function cmpVer(a, b) {
  const pa = String(a).replace(/^[vV]/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^[vV]/, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}
const stripBuild = (v) => String(v || '').trim().replace(/^(\d+\.\d+\.\d+)\.\d+$/, '$1');
function ensureOtaFresh() {
  try {
    const p = path.join(otaDir(), 'ota_version.txt');
    const cur = fs.existsSync(p) ? stripBuild(readTxt(p)) : '';
    if (cur && cmpVer(cur, BUNDLED_VERSION) >= 0) return;
    for (const f of fs.readdirSync(otaDir())) { try { fs.unlinkSync(path.join(otaDir(), f)); } catch {} }
    fs.writeFileSync(p, BUNDLED_VERSION, 'utf8');
  } catch {}
}
function normalizeGithubRawBase(raw) {
  let t = (raw || '').trim(); if (!t) return '';
  try {
    if (/\/version\.json$/i.test(t)) t = t.slice(0, -'/version.json'.length);
    if (/\.git$/i.test(t)) t = t.slice(0, -4);
    let m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:blob|tree)\/([^/]+)(?:\/(.*))?$/i.exec(t);
    if (m) { let r = `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`; if (m[4]) r += '/' + m[4].replace(/\/+$/, ''); return r; }
    m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/?$/i.exec(t);
    if (m) return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/main`;
    if (/^https:\/\/raw\.githubusercontent\.com\//i.test(t)) return t.replace(/\/+$/, '');
  } catch {}
  return t.replace(/\/+$/, '');
}
function getUpdateBase() {
  const t = readTxt(file('update_config.txt')).trim();
  return normalizeGithubRawBase(t || DEFAULT_UPDATE_BASE);
}
function saveUpdateBase(raw) { try { fs.writeFileSync(file('update_config.txt'), normalizeGithubRawBase(raw), 'utf8'); } catch {} }

function loadStaticAsset(name) {
  let bundled = null;
  try { bundled = fs.readFileSync(path.join(APP_ROOT, 'web', name)); } catch {}
  try {
    const p = path.join(otaDir(), 'ota_version.txt');
    const v = fs.existsSync(p) ? stripBuild(readTxt(p)) : '';
    if (v && cmpVer(v, BUNDLED_VERSION) >= 0) {
      const f = path.join(otaDir(), name);
      if (fs.existsSync(f)) { const b = fs.readFileSync(f); if (b.length > 32) return b; }
    }
  } catch {}
  return bundled;
}

async function checkAndApplyUpdates(manual) {
  if(!sessionUnlocked||!currentApiKey)return {updated:false,status:'Đăng nhập để cập nhật'};
  let status = lastUpdateStatus;
  let base = getUpdateBase();
  if (!base) { lastUpdateStatus = 'Chưa cấu hình nguồn cập nhật GitHub'; return { updated: false, status: lastUpdateStatus }; }
  if (isCheckingUpdate && !manual) return { updated: false, status };
  isCheckingUpdate = true;
  try {
    const num = Date.now();
    let vjson = null;
    if(sessionUnlocked && currentApiKey){
      try {
        const raw=(await fetchBytes(PRIVATE_UPDATES+'/version.json',{signedUpdate:true,timeout:4500})).toString('utf8');
        const m=JSON.parse(raw);
        if(/^[a-f0-9]{32}$/.test(m.release_id)&&/^\d+\.\d+\.\d+$/.test(m.version)){
          base=PRIVATE_UPDATES+'/releases/'+m.release_id;
          vjson=raw;
        }
      } catch(e){
        if([401,403].includes(e.status))return {updated:false,status:'Phiên cập nhật bị từ chối'};
      }
    }
    try { if(!vjson) vjson = await fetchUtf8(`${base}/version.json?t=${num}`); }
    catch (err) {
      for (const alt of ['app-lam/main', 'app-lam/master', 'applam.exe/main', 'applam.exe/master', 'applam/main', 'applam/master']
        .map((s) => 'https://raw.githubusercontent.com/tuonglam8866-oss/' + s)) {
        if (alt.toLowerCase() === base.toLowerCase()) continue;
        try { const t = await fetchUtf8(`${alt}/version.json?t=${num}`); if (t && t.trim()) { vjson = t; base = alt; saveUpdateBase(base); break; } } catch {}
      }
      if (!vjson || !vjson.trim()) throw err;
    }
    if (!vjson || !vjson.trim()) { lastUpdateStatus = status = 'Không đọc được version.json'; return { updated: false, status }; }
    const ver = stripBuild(jsonField(vjson, 'version'));
    if (ver) remoteVersion = cmpVer(ver, APP_VERSION) >= 0 ? ver : APP_VERSION;
    const installed=stripBuild(readTxt(path.join(otaDir(),'ota_version.txt'))||BUNDLED_VERSION);
    if (ver && (cmpVer(ver, APP_VERSION)<0 || cmpVer(ver, installed)<0)) {
      lastUpdateStatus = status = 'Phiên bản hiện tại đã là mới nhất hoặc mới hơn máy chủ.';
      return { updated: false, status };
    }

    // 1. Cập nhật giao diện web (index.html / styles.css / app.js) qua OTA
    const need = [];
    for (const f of ['index.html', 'styles.css', 'app.js']) {
      const want = jsonField(vjson, f + '_sha256');
      const have = sha256(loadStaticAsset(f) || Buffer.alloc(0));
      if (want ? want.toLowerCase() !== have : manual) need.push([f, have]);
    }
    let changed = false;
    if (need.length) {
      const got = await Promise.all(need.map(async ([f, old]) => {
        try { const b = await releaseBytes(base,f,num); if (b && b.length > 32 && sha256(b) === jsonField(vjson,f+'_sha256').toLowerCase() && sha256(b) !== old) return [f, b]; } catch {}
        return null;
      }));
      if (got.every(Boolean)) for (const g of got) if (g) { fs.writeFileSync(path.join(otaDir(), g[0]), g[1]); changed = true; }
    }
    if (changed) {
      fs.writeFileSync(path.join(otaDir(), 'ota_version.txt'), remoteVersion.replace(/^[vV]/, ''), 'utf8');
    }

    // 2. Cập nhật lõi macOS (mac-main.js, mac-vtp-preload.js, mac-jnt-preload.js, mac-overlay-preload.js) qua OTA
    let coreChanged = false;
    let mainCoreChanged = false;
    if (global.__APPLAM_BUNDLED_DIR__) {
      const coreNeed = [];
      for (const [remoteName, localName] of MAC_CORE_FILES) {
        const want = jsonField(vjson, remoteName + '_sha256');
        if (!want) continue;
        const have = sha256(loadCoreFileBytes(localName));
        if (want.toLowerCase() !== have) coreNeed.push([remoteName, localName, want.toLowerCase()]);
      }
      if (coreNeed.length) {
        const coreGot = await Promise.all(coreNeed.map(async ([remoteName, localName, wantHash]) => {
          try {
            const b = await releaseBytes(base,remoteName,num);
            if (b && b.length > 32 && sha256(b) === wantHash) return [localName, b];
          } catch {}
          return null;
        }));
        if (coreGot.every(Boolean)) for (const item of coreGot) {
          if (!item) continue;
          const [localName, buf] = item;
          const dest = path.join(otaCoreDir(), localName);
          const tmp = dest + '.tmp';
          fs.writeFileSync(tmp, buf);
          fs.renameSync(tmp, dest);
          coreChanged = true;
          if (localName === 'main.js') mainCoreChanged = true;
        }
        if (coreChanged) {
          fs.writeFileSync(path.join(otaCoreDir(), 'ota_core_version.txt'), remoteVersion.replace(/^[vV]/, ''), 'utf8');
        }
      }
    }

    if (mainCoreChanged) {
      const cleanVer = remoteVersion.replace(/^[vV]/, '');
      lastUpdateStatus = status = `Đã tự động cập nhật lõi macOS (v${cleanVer}), đang khởi động lại...`;
      setTimeout(() => {
        running = false;
        allowQuit = true;
        try { if (httpServer) httpServer.close(); } catch {}
        try { if (tray) tray.destroy(); } catch {}
        try { app.relaunch(); } catch {}
        app.exit(0);
      }, 450);
      return { updated: true, status };
    }

    if (changed || coreChanged) {
      lastUpdateStatus = status = `Đã tự động cập nhật bản mới (v${remoteVersion.replace(/^[vV]/, '')}) lúc ${new Date().toTimeString().slice(0, 5)}`;
      if (mainWin && !mainWin.isDestroyed()) mainWin.setTitle('APPLAM');
      if (tray) tray.setToolTip('APPLAM');
      if (!manual && lastNotifiedOta !== remoteVersion) {
        lastNotifiedOta = remoteVersion;
        pendingEvents.push(JSON.stringify({ silentUpdate: true, version: remoteVersion }));
      }
      return { updated: true, status };
    }
    lastUpdateStatus = status = `Đang ở bản mới nhất (v${APP_VERSION})`;
    return { updated: false, status };
  } catch (e) {
    lastUpdateStatus = status = 'Lỗi kiểm tra cập nhật: ' + e.message;
    return { updated: false, status };
  } finally { isCheckingUpdate = false; }
}
async function autoUpdateLoop() {
  await sleep(isAutoStartLaunch ? 18000 : 10000);
  while (running) {
    try { await checkAndApplyUpdates(false); } catch {}
    for (let i = 0; i < 45 && running; i++) await sleep(1000);
  }
}

// ---------------------------------------------------------------- order scanner (QuetDonLoop)
const COL = {
  time: ['thời gian', 'thoi gian', 'ngày'],
  name: ['họ tên', 'ho ten', 'tên khách', 'khách hàng'],
  phone: ['số điện thoại', 'so dien thoai', 'sđt', 'sdt'],
  mkt: ['mkt', 'marketer', 'tên mkt'],
  sp: ['dòng sp', 'dong sp', 'sản phẩm', 'san pham'],
};
const vnHour = () => new Date(Date.now() + 7 * 3600e3).getUTCHours();
const cell = (r, i) => (i >= 0 && i < r.length ? (r[i] || '').trim() : '');
async function quetDonLoop() {
  await sleep(isAutoStartLaunch ? 5000 : 2200);
  if (!running) return;
  try { ensureChimeWav(); } catch {}
  const seen = new Set(), queue = [];
  let primed = false;
  const header = (hdr) => {
    let iT = 0, iN = 1, iP = 2, iM = 6, iS = 7;
    hdr.forEach((h, i) => {
      const k = (h || '').trim().toLowerCase();
      if (COL.time.includes(k)) iT = i; else if (COL.name.includes(k)) iN = i;
      else if (COL.phone.includes(k)) iP = i; else if (COL.mkt.includes(k)) iM = i; else if (COL.sp.includes(k)) iS = i;
    });
    return { iT, iN, iP, iM, iS };
  };
  while (running && !primed) {
    if (vnHour() < 6) { await sleep(30000); continue; }
    const base = buildScriptUrl('gid=0&mini=1');
    if (!base) { await sleep(1500); continue; }
    try {
      const txt = await fetchUtf8(`${base}&t=${Date.now()}`);
      if (!txt.trim() || txt.trim().toLowerCase() === 'unauthorized') { await sleep(1500); continue; }
      const rows = parseCsv(txt);
      if (rows.length >= 1) {
        const { iT, iN, iP } = header(rows[0]);
        for (let j = 1; j < rows.length; j++) {
          const k = buildRowKey(cell(rows[j], iT), cell(rows[j], iP), cell(rows[j], iN));
          if (k && !seen.has(k)) { seen.add(k); queue.push(k); }
        }
        primed = true; break;
      }
    } catch {}
    await sleep(1500);
  }
  while (running) {
    await sleep(5000);
    if (!running) break;
    if (vnHour() < 6) { await sleep(25000); continue; }
    const base = buildScriptUrl('gid=0&mini=1');
    if (!base) continue;
    try {
      const txt = await fetchUtf8(`${base}&t=${Date.now()}`);
      if (!txt.trim() || txt.trim().toLowerCase() === 'unauthorized') continue;
      const rows = parseCsv(txt);
      if (rows.length < 2) continue;
      const { iT, iN, iP, iM, iS } = header(rows[0]);
      const nowVn = Date.now() + 7 * 3600e3;
      const names = [], toasts = [];
      for (let l = 1; l < rows.length; l++) {
        const r = rows[l];
        const tg = cell(r, iT), ten = cell(r, iN), sdt = cell(r, iP), mkt = cell(r, iM), sp = cell(r, iS);
        if (!sdt && !ten && !mkt && !sp) continue;
        const dt = parseOrderTimeVn(tg);
        if (dt !== null) { const min = (nowVn - dt) / 60000; if (min > 30 || min < -15) continue; }
        const key = buildRowKey(tg, sdt, ten);
        if (seen.has(key)) continue;
        seen.add(key); queue.push(key);
        while (queue.length > 600) seen.delete(queue.shift());
        const m = chuanHoaMkt(mkt), s = chuanHoaSp(sp);
        if (m) { names.push(m); toasts.push(`MKT ${m}\n${s}`); } else toasts.push(`Đơn mới\n${s}`);
      }
      if (toasts.length <= 0) continue;
      let msg = toasts.join('\n');
      if (msg.length > 140) msg = msg.slice(0, 137) + '...';
      let voice;
      if (toasts.length >= 3) voice = `Có ${toasts.length} đơn mới`;
      else if (names.length === 1 && toasts.length === 1) voice = `${names[0]}, đơn mới`;
      else if (names.length > 0) voice = names.join(', ') + ', có đơn mới';
      else voice = 'Có đơn mới';
      thongBaoDonMoi('UPYO NỔ ĐƠN MỚI!', msg, voice, false, () => {
        pendingEvents.push(JSON.stringify({ title: 'UPYO NỔ ĐƠN MỚI!', toast: msg, newOrder: true, voiceHandled: true, fireworksHandled: true }));
      }, true).catch(() => {});
    } catch {}
  }
}

// ---------------------------------------------------------------- local HTTP server
const J = (res, code, obj, ct = 'application/json; charset=utf-8') => {
  const body = typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': ct, 'Content-Length': Buffer.byteLength(body), 'Content-Language': 'vi',
    'Cache-Control': 'no-store, no-cache, must-revalidate', 'Access-Control-Allow-Origin': '*', Connection: 'close',
  });
  res.end(body);
};
const OK = (res) => J(res, 200, '{"ok":true}');
const esc = (s) => JSON.stringify(String(s ?? '')).slice(1, -1);

async function handle(req, res, body) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname, m = req.method.toUpperCase(), q = u.searchParams;
  const wasSuccess = () => {};
  if (p === '/api/show') { showMain(); return OK(res); }
  if (p === '/api/title' && m === 'POST') { if (jsonField(body, 'title') && mainWin && !mainWin.isDestroyed()) mainWin.setTitle('APPLAM'); return OK(res); }
  if (p === '/api/codes' && m === 'GET') {
    const isMac = process.platform === 'darwin';
    return J(res, 200, `{"nativeExe":true,"platform":"${esc(process.platform)}","hideAutoStart":${isMac},"voice":${batVoice},"popup":${batPopup},"fireworks":${batFireworks},"autostart":false,"codes":[${readExtraCodes().map((c) => '"' + esc(c) + '"').join(',')}]}`);
  }
  if (p === '/api/codes' && m === 'POST') return J(res, 200, `{"saved":${saveExtraCode(jsonField(body, 'code'))}}`);
  if (p === '/api/settings' && m === 'POST') {
    if (body.includes('"voice":true')) batVoice = true; else if (body.includes('"voice":false')) batVoice = false;
    if (body.includes('"popup":true')) batPopup = true; else if (body.includes('"popup":false')) batPopup = false;
    if (body.includes('"fireworks":true')) batFireworks = true; else if (body.includes('"fireworks":false')) batFireworks = false;
    // Bỏ hoàn toàn tính năng khởi động cùng hệ điều hành trên macOS
    saveUserSettings();
    return OK(res);
  }
  if (p === '/api/popup' && m === 'POST') {
    const title = jsonField(body, 'title') || 'UPYO NỔ ĐƠN MỚI!';
    const message = jsonField(body, 'message'), voice = jsonField(body, 'voice');
    const force = body.includes('"force":true');
    const mainVisible = !!(mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && !mainWin.isMinimized());
    await Promise.race([
      new Promise((resolve) => { thongBaoDonMoi(title, message, voice, force, resolve, mainVisible).catch(resolve); }),
      sleep(3200)]);
    return OK(res);
  }
  if (p === '/api/tts') {
    const text = q.get('q') || '';
    if (!text.trim()) return J(res, 400, 'Bad Request', 'text/plain; charset=utf-8');
    await docAmThanh(text, q.get('force') === '1');
    return J(res, 200, '{"ok":true,"played":true}');
  }
  if (p === '/api/events') {
    const out = `{"events":[${pendingEvents.join(',')}]}`; pendingEvents.length = 0;
    return J(res, 200, out);
  }
  if (p === '/api/csv') {
    const type = q.get('type') || 'thong_ke';
    const gid = type === 'thong_bao' ? 'gid=0' : type === 'nguon_tag' ? 'gid=1400554532' : 'gid=1227181736';
    const url = buildScriptUrl(gid);
    if (!url) return J(res, 401, 'Unauthorized', 'text/plain; charset=utf-8');
    try { return J(res, 200, await fetchUtf8(`${url}&t=${Date.now()}`), 'text/csv; charset=utf-8'); }
    catch (e) { return J(res, 502, e.message, 'text/plain; charset=utf-8'); }
  }
  if (p === '/api/auth-session' && m === 'GET') {
    return J(res, 200, `{"hash":"${esc(readAuthHash())}","apiKey":"${esc(currentApiKey || readApiKey())}"}`);
  }
  if (p === '/api/auth-session' && m === 'POST') {
    const hash = jsonField(body, 'hash');
    const key = (jsonField(body, 'apiKey') || '').trim().toLowerCase();
    const persist = !body.includes('"persist":false');
    const keyOk = RE_HASH.test(key);
    if (persist && hash && keyOk) { saveAuthHash(hash); saveApiKey(key); currentApiKey = key; sessionUnlocked = true; setImmediate(syncAutoStartOnLaunch); }
    else if (!persist && keyOk) { saveAuthHash(''); saveApiKey(''); currentApiKey = key; sessionUnlocked = true; setImmediate(syncAutoStartOnLaunch); }
    else { saveAuthHash(''); saveApiKey(''); currentApiKey = ''; sessionUnlocked = false; }
    return OK(res);
  }
  if (p === '/api/session-unlocked' && m === 'POST') {
    const key = (jsonField(body, 'apiKey') || '').trim().toLowerCase();
    if (RE_HASH.test(key)) currentApiKey = key;
    sessionUnlocked = true; setImmediate(syncAutoStartOnLaunch);
    return OK(res);
  }
  if (p === '/api/ui-ready' && m === 'POST') { revealWhenReady(); return OK(res); }
  if (p === '/api/update-status' && m === 'GET') {
    return J(res, 200, `{"version":"${esc(remoteVersion)}","baseUrl":"${esc(getUpdateBase())}","status":"${esc(lastUpdateStatus)}"}`);
  }
  if ((p === '/api/update-config' || p === '/api/check-update') && m === 'POST') {
    if (p === '/api/update-config') saveUpdateBase(jsonField(body, 'baseUrl'));
    const r = await checkAndApplyUpdates(true);
    return J(res, 200, `{"ok":true,"updated":${r.updated},"version":"${esc(remoteVersion)}","baseUrl":"${esc(getUpdateBase())}","status":"${esc(r.status)}"}`);
  }

  // ---- Viettel Post routes ----
  if (p === '/api/vtp-token' && m === 'GET') {
    const tk = readVtpWebToken();
    const has = Boolean(tk);
    const out = { ok: true, hasToken: has, masked: maskToken(tk) };
    if (q.get('sync') === '1') out.token = tk;
    return J(res, 200, out);
  }
  if (p === '/api/vtp-token' && m === 'POST') {
    try {
      const parsed = JSON.parse(body || '{}');
      const tk = String(parsed.token || '').trim();
      writeVtpWebToken(tk);
      _vtpCachedJwt = '';
      _vtpCachedJwtAt = 0;
      return OK(res);
    } catch (ex) {
      return J(res, 500, { ok: false, error: ex.message });
    }
  }
  if (p === '/api/vtp-web-status' && m === 'GET') {
    return J(res, 200, { ok: true, valid: isVtpWebSessionValid() });
  }
  if (p === '/api/vtp-web-logout' && m === 'POST') {
    try {
      if (fs.existsSync(vtpWebSessionPath())) fs.unlinkSync(vtpWebSessionPath());
      if (fs.existsSync(vtpTokenPath())) fs.unlinkSync(vtpTokenPath());
      _vtpCachedJwt = '';
      _vtpCachedJwtAt = 0;
      try { await session.fromPartition('persist:vtp').clearStorageData({ storages: ['cookies', 'localstorage', 'sessionstorage'] }); } catch {}
      return OK(res);
    } catch (ex) {
      return J(res, 500, { ok: false, error: ex.message });
    }
  }
  if (p === '/api/vtp-login-window' && m === 'POST') {
    try {
      let forceClr = q.get('force') === '1';
      if (!forceClr && body && /"force"\s*:\s*true/i.test(body)) forceClr = true;
      const resWin = await runVtpWindowTask({ loginOnly: true, forceClear: forceClr });
      return J(res, 200, resWin);
    } catch (ex) {
      return J(res, 500, { ok: false, message: ex.message });
    }
  }
  if (p === '/api/vtp-export-excel' && m === 'POST') {
    try {
      const reqObj = JSON.parse(body || '{}');
      const rawArr = Array.isArray(reqObj.mvds) ? reqObj.mvds : [];
      const mvds = [];
      const seen = new Set();
      for (const item of rawArr) {
        const s = String(item || '').trim();
        if (s && !seen.has(s.toUpperCase())) {
          seen.add(s.toUpperCase());
          mvds.push(s);
        }
      }
      const startTime = String(reqObj.startTime || '').trim();
      const endTime = String(reqObj.endTime || '').trim();
      const forceDecrypt = Boolean(reqObj.forceDecrypt);
      const resExp = await runVtpWindowTask({ mvds, startTime, endTime, loginOnly: false, forceClear: false, forceDecrypt });
      return J(res, 200, {
        ok: Boolean(resExp.ok),
        cancelled: Boolean(resExp.cancelled),
        files: resExp.files || [],
        message: resExp.message || '',
      });
    } catch (ex) {
      return J(res, 200, { ok: false, message: ex.message });
    }
  }
  if (p === '/api/vtp-batch-status' && m === 'POST') {
    try {
      const reqObj = JSON.parse(body || '{}');
      const rawArr = Array.isArray(reqObj.mvds) ? reqObj.mvds : [];
      const mvds = [];
      const seen = new Set();
      for (const item of rawArr) {
        const s = String(item || '').trim();
        if (s && !seen.has(s.toUpperCase())) { seen.add(s.toUpperCase()); mvds.push(s); }
      }
      let jwt = await getVtpPartnerJwt(false);
      if (!jwt) return J(res, 200, { ok: false, message: 'Chưa cấu hình hoặc Token Viettel Post không hợp lệ' });

      const includeTimes = Boolean(reqObj && reqObj.includeTimes);
      const results = [];
      let nextIdx = 0;
      let authExpiredFlag = false;
      const workerCount = Math.min(includeTimes ? 18 : 8, Math.max(1, mvds.length));
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIdx < mvds.length && !authExpiredFlag) {
          const curMvd = mvds[nextIdx++];
          try {
            const fetchVtpDetail = async (codeToQuery) => {
              const url = 'https://partner.viettelpost.vn/v2/order/detail-v2?o=' + encodeURIComponent(codeToQuery);
              let respStr = await vtpHttpCall(url, 'GET', null, jwt);
              if (respStr && (respStr.includes('"status":201') || respStr.includes('"status":202') || respStr.includes('"status": 201'))) {
                const refreshed = await getVtpPartnerJwt(true);
                if (refreshed) {
                  jwt = refreshed;
                  respStr = await vtpHttpCall(url, 'GET', null, jwt);
                }
                if (respStr && (respStr.includes('"status":201') || respStr.includes('"status":202') || respStr.includes('"status": 201'))) {
                  authExpiredFlag = true;
                  return null;
                }
              }
              if (!respStr) return null;
              const parsed = JSON.parse(respStr);
              let dMap = parsed && parsed.data;
              if (Array.isArray(dMap)) dMap = dMap[0] || null;
              return dMap && typeof dMap === 'object' ? dMap : null;
            };
            let dataMap = await fetchVtpDetail(curMvd);
            if (!dataMap && !authExpiredFlag) {
              const altMvd = /^PKE(?=\d)/i.test(curMvd)
                ? curMvd.slice(3)
                : /^\d{6,}$/.test(curMvd)
                  ? 'PKE' + curMvd
                  : '';
              if (altMvd) dataMap = await fetchVtpDetail(altMvd);
            }
            if (!dataMap) continue;
            const ordStatus = parseInt(dataMap.ORDER_STATUS, 10) || 0;
            const qParsed = parseInt(dataMap.PRODUCT_QUANTITY, 10);
            const prodQty = qParsed > 0 ? qParsed : 1;
            const svcAdd = dataMap.ORDER_SERVICE_ADD != null ? String(dataMap.ORDER_SERVICE_ADD) : '';
            const ordNote = dataMap.ORDER_NOTE != null ? String(dataMap.ORDER_NOTE) : '';
            let moneyCol = 0;
            let codMasked = false;
            for (const ck of ['MONEY_COLLECTION', 'ORDER_COD', 'COD']) {
              if (dataMap[ck] == null) continue;
              const rawMc = String(dataMap[ck]).trim();
              if (!rawMc) continue;
              if (rawMc.includes('*')) { codMasked = true; moneyCol = 0; break; }
              const mcNum = Number(rawMc);
              if (Number.isFinite(mcNum)) {
                if (mcNum < 0) { codMasked = true; moneyCol = 0; break; }
                if (mcNum > 0) { moneyCol = Math.round(mcNum); break; }
                continue;
              }
              if (rawMc.startsWith('-')) { codMasked = true; moneyCol = 0; break; }
              const digits = rawMc.replace(/[^\d]/g, '');
              if (digits && Number(digits) > 0) { moneyCol = Number(digits); break; }
            }
            const rec = { mvd: curMvd, orderStatus: ordStatus, serviceAdd: svcAdd, note: ordNote, qty: prodQty, moneyCollection: moneyCol, codMasked };
            if (includeTimes) {
              rec.acceptDate = dataMap.ORDER_ACCEPTDATE != null ? String(dataMap.ORDER_ACCEPTDATE) : '';
              rec.collectedDate = dataMap.COLLECTED_DATE != null ? String(dataMap.COLLECTED_DATE) : '';
              rec.systemDate = dataMap.ORDER_SYSTEMDATE != null ? String(dataMap.ORDER_SYSTEMDATE) : '';
              rec.successDate = dataMap.ORDER_SUCCESSDATE != null ? String(dataMap.ORDER_SUCCESSDATE) : '';
              rec.statusDate = dataMap.ORDER_STATUSDATE != null ? String(dataMap.ORDER_STATUSDATE) : '';
              rec.receiverProvince = parseInt(dataMap.RECEIVER_PROVINCE, 10) || 0;
            }
            results.push(rec);
          } catch {}
        }
      }));
      return J(res, 200, authExpiredFlag ? { ok: results.length > 0, authExpired: true, results } : { ok: true, results });
    } catch (ex) {
      return J(res, 500, { ok: false, message: ex.message });
    }
  }
  if (p === '/api/vtp-proxy' && m === 'POST') {
    try {
      const reqObj = JSON.parse(body || '{}');
      const ep = String(reqObj.endpoint || '');
      const reqMethod = String(reqObj.method || 'POST').toUpperCase();
      if (!ep || !ep.startsWith('/v2/')) return J(res, 400, { error: true, message: 'Invalid endpoint' });
      const payloadJson = reqObj.payload !== undefined ? JSON.stringify(reqObj.payload) : null;
      let jwt = await getVtpPartnerJwt(false);
      if (!jwt) return J(res, 200, { error: true, message: 'Chưa cấu hình hoặc Token Viettel Post không hợp lệ' });
      const fullUrl = 'https://partner.viettelpost.vn' + ep;
      let respStr = await vtpHttpCall(fullUrl, reqMethod, payloadJson, jwt);
      if (respStr && (respStr.includes('"status":201') || respStr.includes('"status":202') || respStr.includes('"status": 201'))) {
        jwt = await getVtpPartnerJwt(true);
        if (jwt) respStr = await vtpHttpCall(fullUrl, reqMethod, payloadJson, jwt);
      }
      return J(res, 200, respStr || '{}');
    } catch (ex) {
      return J(res, 500, { error: true, message: ex.message });
    }
  }

  // ---- J&T Express routes ----
  if (p === '/api/jnt-token' && m === 'GET') {
    const tk = readJntAuthToken();
    const has = Boolean(tk);
    const out = { ok: true, hasToken: has, masked: maskToken(tk) };
    if (q.get('sync') === '1') out.token = tk;
    return J(res, 200, out);
  }
  if (p === '/api/jnt-token' && m === 'POST') {
    try {
      const parsed = JSON.parse(body || '{}');
      writeJntAuthToken(String(parsed.token || '').trim());
      return OK(res);
    } catch (ex) {
      return J(res, 500, { ok: false, error: ex.message });
    }
  }
  if (p === '/api/jnt-token-check' && m === 'GET') {
    let valid = false;
    try {
      const tk = readJntAuthToken();
      if (tk) {
        const chkResp = await jntHttpCall('https://ylvipapi.jtexpress.vn/api/baseData/settlement', 'GET', null, tk);
        if (chkResp && chkResp.includes('"code":1')) valid = true;
      }
    } catch {}
    return J(res, 200, { ok: true, valid });
  }
  if (p === '/api/jnt-logout' && m === 'POST') {
    try {
      if (fs.existsSync(jntTokenPath())) fs.unlinkSync(jntTokenPath());
      try { await session.fromPartition('persist:jnt').clearStorageData({ storages: ['cookies', 'localstorage', 'sessionstorage'] }); } catch {}
      return OK(res);
    } catch (ex) {
      return J(res, 500, { ok: false, error: ex.message });
    }
  }
  if (p === '/api/jnt-login-window' && m === 'POST') {
    try {
      let forceClr = q.get('force') === '1';
      if (!forceClr && body && /"force"\s*:\s*true/i.test(body)) forceClr = true;
      const resWin = await runJntLoginDialog(forceClr);
      return J(res, 200, resWin);
    } catch (ex) {
      return J(res, 500, { ok: false, message: ex.message });
    }
  }
  if (p === '/api/jnt-batch-status' && m === 'POST') {
    try {
      const reqObj = JSON.parse(body || '{}');
      const rawArr = Array.isArray(reqObj.mvds) ? reqObj.mvds : [];
      const mvds = [];
      const seen = new Set();
      for (const item of rawArr) {
        const s = String(item || '').trim();
        if (s && !seen.has(s.toUpperCase())) { seen.add(s.toUpperCase()); mvds.push(s); }
      }
      const authTk = readJntAuthToken();
      if (!authTk) return J(res, 200, { ok: false, authExpired: true, message: 'Chưa cấu hình Token J&T Express' });

      const results = [];
      for (let idx = 0; idx < mvds.length; idx += 200) {
        const chunk = mvds.slice(idx, idx + 200);
        const qPayload = { searchType: 'waybillIds', current: 1, size: chunk.length, waybillIds: chunk };
        const respStr = await jntHttpCall('https://ylvipapi.jtexpress.vn/api/order/v2/page', 'POST', JSON.stringify(qPayload), authTk);
        if (!respStr) continue;
        const parsed = JSON.parse(respStr);
        const code = parseInt(parsed.code, 10) || 0;
        if (code !== 1) {
          const msg = String(parsed.msg || 'Token J&T không hợp lệ hoặc đã hết hạn');
          const isAuthErr = code === 401 || Boolean(parsed.authExpired) || String(parsed.httpStatus || '') === '401' ||
            /401|token|hết hạn|đăng nhập/i.test(msg);
          return J(res, 200, { ok: false, authExpired: isAuthErr, message: msg });
        }
        const records = parsed.data && Array.isArray(parsed.data.records) ? parsed.data.records : [];
        const normJntMoney = (objVal) => {
          if (objVal == null) return '';
          const s = String(objVal).trim();
          if (!s) return '';
          if (/^-?\d+(?:\.\d{1,2})?$/.test(s)) {
            const d = Number(s);
            return Number.isFinite(d) ? String(Math.max(0, Math.round(d))) : '';
          }
          const digits = s.replace(/[^\d]/g, '');
          return digits ? String(Number(digits) || 0) : '';
        };
        const pickMoney = (objs, keys) => {
          for (const fo of objs) {
            if (!fo || typeof fo !== 'object') continue;
            for (const k of keys) {
              if (fo[k] !== undefined && fo[k] !== null && String(fo[k]).trim() !== '') {
                return normJntMoney(fo[k]);
              }
            }
          }
          return '';
        };
        for (const row of records) {
          if (!row || !row.waybillNoInfo) continue;
          const wb = row.waybillNoInfo;
          const wbNo = String(wb.waybillNo || '').trim();
          if (!wbNo) continue;
          const feeObjs = [row, wb, row.feeInfo, row.chargeInfo, row.codInfo];
          results.push({
            mvd: wbNo,
            statusCode: String(wb.waybillStatusCode || '').trim(),
            statusName: String(wb.waybillStatusName || '').trim(),
            partSign: row.partSign != null ? String(row.partSign).trim() : '0',
            codValue: pickMoney(feeObjs, ['codValue', 'codMoney', 'codAmount', 'cod']),
            realCodValue: pickMoney(feeObjs, ['realCodValue', 'realCod', 'actualCod', 'actualCodValue', 'realCodAmount', 'realCollection', 'realCollectMoney', 'codRealValue', 'signCod']),
          });
        }
      }
      return J(res, 200, { ok: true, results });
    } catch (ex) {
      return J(res, 500, { ok: false, message: ex.message });
    }
  }
  if (p === '/api/jnt-proxy' && m === 'POST') {
    try {
      const reqObj = JSON.parse(body || '{}');
      const ep = String(reqObj.endpoint || '');
      const reqMethod = String(reqObj.method || 'POST').toUpperCase();
      if (!ep || !ep.startsWith('/api/')) return J(res, 400, { fail: true, msg: 'Invalid endpoint' });
      const payloadJson = reqObj.payload !== undefined ? JSON.stringify(reqObj.payload) : null;
      const authTk = readJntAuthToken();
      if (!authTk) return J(res, 200, { fail: true, msg: 'Chưa cấu hình Token J&T Express' });
      const respStr = await jntHttpCall('https://ylvipapi.jtexpress.vn' + ep, reqMethod, payloadJson, authTk);
      return J(res, 200, respStr || '{}');
    } catch (ex) {
      return J(res, 500, { fail: true, msg: ex.message });
    }
  }

  // ---- Clipboard & Download helpers ----
  if (p === '/api/clipboard-copy' && m === 'POST') {
    try {
      const reqObj = JSON.parse(body || '{}');
      const text = String(reqObj.text || '');
      const html = String(reqObj.html || '');
      clipboard.write({ text, html: html || undefined });
      return J(res, 200, { ok: true });
    } catch (ex) {
      return J(res, 500, { ok: false, error: ex.message });
    }
  }
  if (p === '/api/save-download' && m === 'POST') {
    try {
      const reqObj = JSON.parse(body || '{}');
      const safeName = path.basename(String(reqObj.filename || 'export.xlsx')).replace(/[\\/:*?"<>|]/g, '_');
      const dlDir = app.getPath('downloads');
      fs.mkdirSync(dlDir, { recursive: true });
      const outPath = path.join(dlDir, safeName);
      fs.writeFileSync(outPath, Buffer.from(String(reqObj.base64 || ''), 'base64'));
      return J(res, 200, { ok: true, path: outPath });
    } catch (ex) {
      return J(res, 500, { ok: false, error: ex.message });
    }
  }

  if (p === '/api/fireworks') { try { showFireworks(); } catch {} return OK(res); }
  let name = 'index.html', ct = 'text/html; charset=utf-8';
  if (p === '/styles.css') { name = 'styles.css'; ct = 'text/css; charset=utf-8'; }
  else if (p === '/app.js') { name = 'app.js'; ct = 'application/javascript; charset=utf-8'; }
  else if (p === '/favicon.ico') { name = null; ct = 'image/png'; }
  const data = name ? loadStaticAsset(name) : (() => { try { return fs.readFileSync(path.join(APP_ROOT, 'assets', 'icon.png')); } catch { return null; } })();
  if (data) return J(res, 200, data, ct);
  return J(res, 404, 'Not Found', 'text/plain; charset=utf-8');
}

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => { handle(req, res, Buffer.concat(chunks).toString('utf8')).catch(() => { try { res.destroy(); } catch {} }); });
    });
    const ports = [8618, ...Array.from({ length: 11 }, (_, i) => 8619 + i)];
    const tryNext = (i) => {
      if (i >= ports.length) return resolve(false);
      srv.once('error', () => tryNext(i + 1));
      srv.listen(ports[i], '127.0.0.1', () => { serverPort = ports[i]; httpServer = srv; srv.removeAllListeners('error'); resolve(true); });
    };
    tryNext(0);
  });
}

// ---------------------------------------------------------------- main window / tray
function showMain() {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show(); mainWin.focus();
  if (app.dock) app.dock.show().catch(() => {});
  app.focus({ steal: true });
}
function revealWhenReady() {
  if (uiRevealed || !mainWin || mainWin.isDestroyed()) return;
  uiRevealed = true;
  if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
  if (!mainWin.isVisible()) mainWin.show();
  mainWin.setOpacity(1);
}
function createMainWindow() {
  mainWin = new BrowserWindow({
    title: 'APPLAM', width: 1380, height: 840, minWidth: 1024, minHeight: 660, center: true,
    backgroundColor: '#FAF5ED', show: false, icon: path.join(APP_ROOT, 'assets', 'icon.png'),
    webPreferences: { contextIsolation: true, spellcheck: false, backgroundThrottling: false },
  });
  mainWin.setOpacity(0);
  mainWin.removeMenu?.();
  mainWin.maximize();
  mainWin.webContents.on('context-menu', (e) => e.preventDefault());
  mainWin.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  mainWin.on('page-title-updated', (e) => e.preventDefault()); // luôn giữ tiêu đề "APPLAM"
  mainWin.on('close', (e) => { if (!allowQuit) { e.preventDefault(); mainWin.hide(); } });
  mainWin.once('ready-to-show', () => mainWin.show());
  mainWin.loadURL(`http://127.0.0.1:${serverPort}`);
  revealTimer = setTimeout(revealWhenReady, isAutoStartLaunch ? 3500 : 1800);
}
function setupTray() {
  try {
    let img = nativeImage.createFromPath(path.join(APP_ROOT, 'assets', 'tray.png'));
    img = img.resize({ width: 18, height: 18 });
    tray = new Tray(img);
    tray.setToolTip('APPLAM - Đang Online');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Mở', click: showMain },
      { type: 'separator' },
      { label: 'Thoát', click: exitApplication },
    ]));
    tray.on('double-click', showMain);
    tray.on('click', showMain);
  } catch {}
}
function exitApplication() {
  running = false; allowQuit = true;
  try { httpServer && httpServer.close(); } catch {}
  try { tray && tray.destroy(); } catch {}
  app.exit(0);
}

// ---------------------------------------------------------------- bootstrap
if (!app.requestSingleInstanceLock()) { app.exit(0); }
app.on('second-instance', () => showMain());
app.on('activate', () => showMain());
app.on('before-quit', () => { allowQuit = true; running = false; });
app.on('window-all-closed', () => { /* chạy nền ở khay hệ thống */ });
process.on('uncaughtException', () => {});
process.on('unhandledRejection', () => {});

app.whenReady().then(async () => {
  loadUserSettings();
  setAutoStart(false);
  currentApiKey = readApiKey();
  if (readAuthHash() && currentApiKey) { sessionUnlocked = true; }
  ensureOtaFresh();
  await startServer();
  if (app.dock) { try { app.dock.setIcon(nativeImage.createFromPath(path.join(APP_ROOT, 'assets', 'icon.png'))); } catch {} }
  setupTray();
  createMainWindow();
  quetDonLoop().catch(() => {});
  autoUpdateLoop().catch(() => {});
});
