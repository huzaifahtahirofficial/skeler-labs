(function () {
  'use strict';

  var host = document.getElementById('term-host');
  var badge = document.getElementById('conn-badge');
  var logEl = document.getElementById('log');
  var sizeEl = document.getElementById('term-size');
  var reconnectBtn = document.getElementById('reconnect');
  var quick = document.getElementById('quick-cmds');

  var socket = null;
  var ready = false;
  var pending = [];
  var logLines = [];

  function log(message) {
    var now = new Date();
    var stamp = now.toTimeString().slice(0, 8);
    logLines.push('[' + stamp + '] ' + message);
    if (logLines.length > 80) logLines.shift();
    logEl.textContent = logLines.join('\n');
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setStatus(state, text) {
    badge.textContent = text;
    badge.className = 'badge' + (state ? ' is-' + state : '');
  }

  function sendRaw(payload) {
    if (!socket || socket.readyState !== 1) return false;
    if (ready) socket.send(payload);
    else pending.push(payload);
    return true;
  }

  function sendText(obj) {
    return sendRaw(JSON.stringify(obj));
  }

  function sendInput(bytes) {
    if (!bytes || !bytes.length) return;
    if (!socket || socket.readyState !== 1) return;
    if (ready) socket.send(bytes);
    else pending.push(bytes);
  }

  function sendResize(cols, rows) {
    sendText({ type: 'resize', cols: cols, rows: rows });
  }

  var term = window.createTerminal(host, {
    cols: 100,
    rows: 30,
    fontSize: 14,
    background: '#070709',
    foreground: '#d5d5de',
    cursor: '#e5484d',
    onInput: sendInput,
    onResize: function (cols, rows) {
      sizeEl.textContent = cols + 'x' + rows;
      sendResize(cols, rows);
    },
  });

  function setSizeLabel() {
    var dims = term.dimensions();
    sizeEl.textContent = dims.cols + 'x' + dims.rows;
  }

  function closeSocket() {
    ready = false;
    pending = [];
    if (socket) {
      try { socket.close(); } catch (err) { /* ignore */ }
      socket = null;
    }
  }

  function connect() {
    closeSocket();
    term.reset();
    setStatus('waiting', 'CONNECTING');
    log('opening jump box session');

    var proto = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    var ws = new WebSocket(proto + window.location.host + '/ws');
    ws.binaryType = 'arraybuffer';
    socket = ws;

    ws.onopen = function () {
      if (ws !== socket) return;
      log('socket connected, waiting for shell');
    };

    ws.onmessage = function (ev) {
      if (ws !== socket) return;
      if (typeof ev.data === 'string') {
        var msg = {};
        try { msg = JSON.parse(ev.data); } catch (err) { return; }
        if (msg.type === 'ready') {
          ready = true;
          while (pending.length) ws.send(pending.shift());
          var dims = term.dimensions();
          ws.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
          setStatus('connected', 'CONNECTED');
          log('jump box shell ready');
          term.focus();
        } else if (msg.type === 'exit') {
          setStatus('error', 'DISCONNECTED');
          log('session ended' + (msg.message ? ': ' + msg.message : ''));
        }
        return;
      }
      var buffer = ev.data;
      if (buffer && buffer.byteLength) term.write(new Uint8Array(buffer));
    };

    ws.onclose = function () {
      if (ws !== socket) return;
      var wasReady = ready;
      ready = false;
      socket = null;
      if (wasReady) log('session closed - press New session to start another');
      setStatus('', 'DISCONNECTED');
    };

    ws.onerror = function () {
      if (ws !== socket) return;
      log('websocket error');
    };
  }

  function runCommand(cmd) {
    if (!socket || socket.readyState !== 1) return;
    if (!ready) return;
    term.focus();
    sendInput(new TextEncoder().encode(cmd + '\r'));
  }

  reconnectBtn.addEventListener('click', connect);
  quick.addEventListener('click', function (ev) {
    var btn = ev.target.closest('button[data-cmd]');
    if (!btn) return;
    runCommand(btn.getAttribute('data-cmd'));
  });

  fetch('/api/info')
    .then(function (r) { return r.json(); })
    .then(function (info) {
      var target = info.target || 'target';
      document.getElementById('kv-host').textContent = info.host || '—';
      document.getElementById('target-label').textContent = 'TARGET ' + target;
      var rows = document.getElementById('host-rows');
      rows.innerHTML = '';
      (info.hosts || []).forEach(function (h) {
        var tr = document.createElement('tr');
        var name = document.createElement('td');
        name.className = 'h-name';
        name.textContent = h.name;
        var ip = document.createElement('td');
        ip.className = 'h-ip';
        ip.textContent = h.ip;
        var role = document.createElement('td');
        role.className = 'h-role';
        role.textContent = h.role;
        role.title = h.fqdn || '';
        tr.appendChild(name);
        tr.appendChild(ip);
        tr.appendChild(role);
        rows.appendChild(tr);
      });
    })
    .catch(function () { /* ignore */ });

  setSizeLabel();
  connect();

  window.addEventListener('beforeunload', closeSocket);
})();
