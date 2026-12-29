(function () {
  'use strict';

  var host = document.getElementById('term-host');
  var badge = document.getElementById('conn-badge');
  var logEl = document.getElementById('log');
  var sizeEl = document.getElementById('term-size');
  var reconnectBtn = document.getElementById('reconnect');

  var stream = null;
  var sessionId = '';
  var sendChain = Promise.resolve();
  var pendingBytes = [];
  var flushTimer = 0;
  var logLines = [];

  function log(message) {
    var now = new Date();
    var stamp = now.toTimeString().slice(0, 8);
    logLines.push('[' + stamp + '] ' + message);
    if (logLines.length > 120) logLines.shift();
    logEl.textContent = logLines.join('\n');
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setStatus(state, text) {
    badge.textContent = text;
    badge.className = 'badge' + (state ? ' is-' + state : '');
  }

  function bytesToBase64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function flushInput() {
    flushTimer = 0;
    if (!pendingBytes.length || !sessionId) {
      pendingBytes = [];
      return;
    }
    var chunk = new Uint8Array(pendingBytes);
    pendingBytes = [];
    var id = sessionId;
    sendChain = sendChain.then(function () {
      if (!sessionId || sessionId !== id) return;
      return fetch('/api/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id, data: bytesToBase64(chunk) }),
      }).catch(function () { /* stream closed */ });
    });
  }

  function queueInput(bytes) {
    for (var i = 0; i < bytes.length; i += 1) pendingBytes.push(bytes[i]);
    if (!flushTimer) flushTimer = window.setTimeout(flushInput, 12);
  }

  function queueResize(cols, rows) {
    if (!sessionId) return;
    fetch('/api/resize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: sessionId, cols: cols, rows: rows }),
    }).catch(function () { /* ignore */ });
  }

  var term = window.createTerminal(host, {
    cols: 100,
    rows: 30,
    fontSize: 14,
    background: '#070709',
    foreground: '#d5d5de',
    cursor: '#e5484d',
    onInput: queueInput,
    onResize: function (cols, rows) {
      sizeEl.textContent = cols + 'x' + rows;
      queueResize(cols, rows);
    },
  });

  function setSizeLabel() {
    var dims = term.dimensions();
    sizeEl.textContent = dims.cols + 'x' + dims.rows;
  }

  function closeStream() {
    if (stream) {
      stream.close();
      stream = null;
    }
    sessionId = '';
  }

  function connect() {
    closeStream();
    term.reset();
    setStatus('waiting', 'CONNECTING');
    log('opening telnet line');
    var dims = term.dimensions();
    var es = new EventSource('/api/stream?cols=' + dims.cols + '&rows=' + dims.rows);
    stream = es;

    es.addEventListener('ready', function (ev) {
      var data = {};
      try { data = JSON.parse(ev.data); } catch (err) { /* ignore */ }
      sessionId = data.id || '';
      setStatus('connected', 'CONNECTED');
      log('telnet session ' + sessionId.slice(0, 6) + ' established');
      term.focus();
    });
    es.addEventListener('data', function (ev) {
      var data = {};
      try { data = JSON.parse(ev.data); } catch (err) { return; }
      if (data.b) term.write(base64ToBytes(data.b));
    });
    es.addEventListener('close', function (ev) {
      var data = {};
      try { data = JSON.parse(ev.data); } catch (err) { /* ignore */ }
      var wasActive = !!sessionId;
      closeStream();
      if (wasActive) {
        setStatus('', 'DISCONNECTED');
        log('session closed' + (data.reason ? ': ' + data.reason : ''));
      }
    });
    es.onerror = function () {
      if (!stream) return;
      closeStream();
      setStatus('error', 'DISCONNECTED');
      log('connection lost - press Reconnect to open a new line');
    };
  }

  reconnectBtn.addEventListener('click', connect);

  fetch('/api/info')
    .then(function (r) { return r.json(); })
    .then(function (info) {
      var target = info.target || 'target';
      document.getElementById('kv-target').textContent = target;
      document.getElementById('kv-host').textContent = info.host || '—';
      document.getElementById('target-label').textContent = 'TARGET ' + target;
    })
    .catch(function () { /* ignore */ });

  setSizeLabel();
  connect();

  window.addEventListener('beforeunload', closeStream);
})();
