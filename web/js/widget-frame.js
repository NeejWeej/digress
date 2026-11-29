// Runs in widget-frame.html, a sandboxed frame with an opaque origin and no network (see its comment). Classic
// script, not a module: a module worker doesn't start in an opaque origin, nor can one import blob: modules there.
// The page sends the engine's files (CommonJS, already checked against their hashes) and the worker's code, with
// a MessagePort; this joins them into one classic script behind a small require(), starts it as a worker, and hands
// the worker the port, so the page and the worker talk directly. It never sees what the widgets do.
/* global parent */
(function () {
  'use strict';
  var started = false;
  addEventListener('message', function (e) {
    if (e.source !== parent || started || !e.data || !e.data.files || !e.ports || !e.ports[0]) return;
    started = true;
    var files = e.data.files, port = e.ports[0];
    var defs = Object.keys(files).map(function (k) {
      return '__def(' + JSON.stringify(k) + ', function (module, exports, require) {\n' + files[k] + '\n});';
    }).join('\n');
    var shim = 'var __m = {}, __f = {}; function __def(k, fn) { __f[k] = fn; }\n' +
      'var __names = { "@jitl/quickjs-ffi-types": "ffit" };\n' +
      // fs/path/url are only reached when the engine thinks it's in Node, which it never is here
      'function __req(k) { k = __names[k] || k; if (k === "fs" || k === "path" || k === "url") return {};' +
      ' if (!__f[k]) throw new Error("Cannot find module " + k); if (__m[k]) return __m[k].exports;' +
      ' var mod = { exports: {} }; __m[k] = mod; __f[k](mod, mod.exports, __req); return mod.exports; }\n';
    var url = URL.createObjectURL(new Blob([shim, defs, '\n', e.data.runtime], { type: 'text/javascript' }));
    var w = new Worker(url, { name: 'digress-widgets' });
    w.onmessage = function () { URL.revokeObjectURL(url); };   // it says it's up: its script isn't needed any more
    w.onerror = function (ev) { parent.postMessage({ wgFrameError: String((ev && ev.message) || 'The widget engine couldn’t start.') }, '*'); };
    w.postMessage({ port: port }, [port]);
  });
  parent.postMessage({ wgFrameReady: true }, '*');
})();
