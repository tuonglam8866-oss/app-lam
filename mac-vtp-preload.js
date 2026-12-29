(function () {
  try {
    if (window.__applamVtpHooked) return;
    window.__applamVtpHooked = true;
    window.__vtpToken = '';
    window.__vtpDeviceId = '';
    window.__vtpDpopJwk = null;
    window.__vtpDpopPrivKey = null;
    window.__vtpExportStarted = false;
    window.__vtpExportDone = null;

    var b64url = function (buf) {
      var bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      var bin = '';
      for (var i = 0; i < bytes.length; i += 8192) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    };

    var b64std = function (buf) {
      var bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      var bin = '';
      for (var i = 0; i < bytes.length; i += 8192) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      return btoa(bin);
    };

    var parseDpopJwk = function (xTok) {
      try {
        if (!xTok || typeof xTok !== 'string') return;
        var p0 = xTok.split('.')[0];
        if (!p0) return;
        p0 = p0.replace(/-/g, '+').replace(/_/g, '/');
        while (p0.length % 4) p0 += '=';
        var hdr = JSON.parse(atob(p0));
        if (hdr && hdr.jwk && hdr.jwk.kty === 'EC') {
          window.__vtpDpopJwk = hdr.jwk;
        }
      } catch (e) {}
    };

    var saveHdr = function (k, v) {
      if (!k || typeof v !== 'string') return;
      var kl = String(k).toLowerCase();
      if (kl === 'token' && /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v.trim())) {
        window.__vtpToken = v.trim();
      } else if (kl === 'deviceid' && v.trim()) {
        window.__vtpDeviceId = v.trim();
      } else if (kl === 'x-token' && v.indexOf('.') > 0) {
        parseDpopJwk(v.trim());
      }
    };

    if (window.crypto && window.crypto.subtle) {
      var origSign = window.crypto.subtle.sign.bind(window.crypto.subtle);
      window.__vtpOrigSign = origSign;
      window.crypto.subtle.sign = function (alg, key, data) {
        try {
          var algName = (typeof alg === 'string' ? alg : (alg && alg.name)) || '';
          if (algName.toUpperCase() === 'ECDSA' && key && key.type === 'private') {
            window.__vtpDpopPrivKey = key;
          }
        } catch (e) {}
        return origSign(alg, key, data);
      };
      if (window.crypto.subtle.generateKey) {
        var origGen = window.crypto.subtle.generateKey.bind(window.crypto.subtle);
        window.crypto.subtle.generateKey = function (alg, ext, usages) {
          var p = origGen(alg, ext, usages);
          try {
            var algName = (typeof alg === 'string' ? alg : (alg && alg.name)) || '';
            if (algName.toUpperCase() === 'ECDSA') {
              p.then(function (kp) {
                if (kp && kp.privateKey) window.__vtpDpopPrivKey = kp.privateKey;
              }).catch(function () {});
            }
          } catch (e) {}
          return p;
        };
      }
    }

    var origSetHdr = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try { saveHdr(name, value); } catch (e) {}
      return origSetHdr.apply(this, arguments);
    };

    var origFetch = window.fetch ? window.fetch.bind(window) : null;
    window.__vtpOrigFetch = origFetch;
    if (origFetch) {
      window.fetch = function (input, init) {
        try {
          if (init && init.headers) {
            var h = init.headers;
            if (typeof h.forEach === 'function') {
              h.forEach(function (val, key) { saveHdr(key, val); });
            } else {
              for (var k in h) saveHdr(k, h[k]);
            }
          }
        } catch (e) {}
        return origFetch(input, init);
      };
    }

    var makeUuid = function () {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        var r = (Math.random() * 16) | 0;
        var v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
    };

    var buildDpop = async function (method, url, tok) {
      var enc = new TextEncoder();
      var athBuf = await window.crypto.subtle.digest('SHA-256', enc.encode(tok));
      var ath = b64url(athBuf);
      var hdr = { typ: 'dpop+jwt', alg: 'ES256', jwk: window.__vtpDpopJwk };
      var pay = {
        jti: makeUuid(),
        htm: method,
        htu: url,
        iat: Math.floor(Date.now() / 1000),
        ath: ath
      };
      var signingInput = b64url(enc.encode(JSON.stringify(hdr))) + '.' + b64url(enc.encode(JSON.stringify(pay)));
      var sig = await window.__vtpOrigSign({ name: 'ECDSA', hash: 'SHA-256' }, window.__vtpDpopPrivKey, enc.encode(signingInput));
      return signingInput + '.' + b64url(sig);
    };

    var parseDmyDate = function (s) {
      var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
      if (!m) return null;
      return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    };

    var fmtDmyDate = function (dt) {
      var dd = String(dt.getDate()).padStart(2, '0');
      var mm = String(dt.getMonth() + 1).padStart(2, '0');
      return dd + '/' + mm + '/' + dt.getFullYear();
    };

    var splitDateRanges = function (sStr, eStr, maxDays) {
      var sDt = parseDmyDate(sStr);
      var eDt = parseDmyDate(eStr);
      if (!sDt || !eDt || sDt > eDt) return [{ s: sStr, e: eStr }];
      var ranges = [];
      var cur = new Date(sDt.getTime());
      while (cur <= eDt) {
        var end = new Date(cur.getTime());
        end.setDate(end.getDate() + (maxDays || 28));
        if (end > eDt) end = new Date(eDt.getTime());
        ranges.push({ s: fmtDmyDate(cur), e: fmtDmyDate(end) });
        cur = new Date(end.getTime());
        cur.setDate(cur.getDate() + 1);
      }
      return ranges.length > 0 ? ranges : [{ s: sStr, e: eStr }];
    };

    var isEncryptHint = function (txt) {
      var low = String(txt || '').toLowerCase();
      if (low.indexOf('mã hóa') >= 0 || low.indexOf('ma hoa') >= 0 || low.indexOf('giải mã') >= 0 || low.indexOf('giai ma') >= 0 || low.indexOf('encrypt') >= 0 || low.indexOf('decrypt') >= 0 || low.indexOf('otp') >= 0) return true;
      var bt = (document.body && document.body.innerText) ? document.body.innerText.toLowerCase() : '';
      var alreadyDec = bt.indexOf('được giải mã trong') >= 0 || bt.indexOf('duoc giai ma trong') >= 0;
      if (!alreadyDec && (bt.indexOf('giải mã') >= 0 || bt.indexOf('mã hóa') >= 0)) return true;
      return false;
    };

    window.__vtpStartExport = async function (chunksArr, startTime, endTime) {
      if (window.__vtpExportStarted) return;
      window.__vtpExportStarted = true;
      window.__vtpExportDone = null;
      try {
        var url = 'https://api.viettelpost.vn/api/orders/exportExcelWebNew';
        var tok = window.__vtpToken;
        var devId = window.__vtpDeviceId || '';
        if (!tok || !window.__vtpDpopPrivKey || !window.__vtpDpopJwk) {
          window.__vtpExportDone = { ok: false, needLogin: true, error: 'Chưa sẵn sàng phiên Viettel Post.' };
          return;
        }
        var dateRanges = splitDateRanges(startTime, endTime, 28);
        var files = [];
        var lastNonPkErr = '';
        for (var rIdx = 0; rIdx < dateRanges.length; rIdx++) {
          var dr = dateRanges[rIdx];
          for (var i = 0; i < chunksArr.length; i++) {
            var dpop = await buildDpop('POST', url, tok);
            var resp = await window.__vtpOrigFetch(url, {
              method: 'POST',
              headers: {
                accept: 'application/json, text/plain, */*',
                'content-type': 'application/json',
                deviceid: devId,
                token: tok,
                'x-token': dpop
              },
              body: JSON.stringify({
                Orders: chunksArr[i],
                StartTime: dr.s,
                EndTime: dr.e,
                Storage: '',
                Role: 6
              }),
              mode: 'cors',
              credentials: 'omit'
            });
            if (resp.status === 401 || resp.status === 403) {
              var errBodyAuth = '';
              try { errBodyAuth = (await resp.text()) || ''; } catch (e) {}
              if (isEncryptHint(errBodyAuth)) {
                window.__vtpExportDone = { ok: false, needDecrypt: true, error: 'Viettel Post đang bật Mã hóa thông tin đơn hàng.' };
                return;
              }
              window.__vtpExportDone = { ok: false, needLogin: true, error: 'Phiên đăng nhập Viettel Post đã hết hạn (HTTP ' + resp.status + ').' };
              return;
            }
            if (!resp.ok) {
              var errBodyHttp = '';
              try { errBodyHttp = (await resp.text()) || ''; } catch (e) {}
              if (isEncryptHint(errBodyHttp)) {
                window.__vtpExportDone = { ok: false, needDecrypt: true, error: 'Viettel Post đang bật Mã hóa thông tin đơn hàng.' };
                return;
              }
              if (dateRanges.length > 1) {
                lastNonPkErr = 'Viettel Post trả lỗi HTTP ' + resp.status;
                continue;
              }
              window.__vtpExportDone = { ok: false, error: 'Viettel Post trả lỗi HTTP ' + resp.status };
              return;
            }
            var ab = await resp.arrayBuffer();
            var u8 = new Uint8Array(ab);
            if (u8.length < 4 || u8[0] !== 0x50 || u8[1] !== 0x4B) {
              var txtErr = '';
              try { txtErr = new TextDecoder('utf-8').decode(u8.subarray(0, 240)); } catch (e) {}
              if (isEncryptHint(txtErr)) {
                window.__vtpExportDone = { ok: false, needDecrypt: true, error: 'Viettel Post đang bật Mã hóa thông tin đơn hàng.' };
                return;
              }
              if (txtErr.indexOf('201') >= 0 || txtErr.indexOf('202') >= 0 || txtErr.indexOf('token') >= 0) {
                window.__vtpExportDone = { ok: false, needLogin: true, error: 'Token Viettel Post không hợp lệ.' };
                return;
              }
              lastNonPkErr = 'Dữ liệu xuất từ Viettel Post không phải file Excel: ' + txtErr.slice(0, 120);
              if (dateRanges.length > 1) continue;
              window.__vtpExportDone = { ok: false, error: lastNonPkErr };
              return;
            }
            files.push(b64std(u8));
          }
        }
        if (files.length === 0) {
          window.__vtpExportDone = { ok: false, error: lastNonPkErr || 'Không xuất được dữ liệu Excel từ Viettel Post.' };
          return;
        }
        window.__vtpExportDone = { ok: true, files: files };
      } catch (err) {
        window.__vtpExportDone = { ok: false, error: String((err && err.message) || err) };
      }
    };
  } catch (e) {}
})();
