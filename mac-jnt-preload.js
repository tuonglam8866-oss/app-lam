(function () {
  try {
    var saveTok = function (v) {
      if (typeof v === 'string' && /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v.trim())) {
        window.__applamCapturedJntToken = v.trim();
      }
    };
    var origSetHdr = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try {
        if (name && String(name).toLowerCase() === 'authtoken') saveTok(value);
      } catch (e) {}
      return origSetHdr.apply(this, arguments);
    };
    if (window.fetch) {
      var origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        try {
          if (init && init.headers) {
            var h = init.headers;
            if (typeof h.get === 'function') {
              saveTok(h.get('authtoken') || h.get('Authtoken'));
            } else {
              for (var k in h) {
                if (String(k).toLowerCase() === 'authtoken') saveTok(h[k]);
              }
            }
          }
        } catch (e) {}
        return origFetch(input, init);
      };
    }
    var origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      try { saveTok(v); } catch (e) {}
      return origSetItem.apply(this, arguments);
    };
  } catch (e) {}
})();
