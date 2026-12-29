(function () {
  'use strict';

  var host = document.getElementById('term-host');
  var badge = document.getElementById('conn-badge');
  var sizeEl = document.getElementById('term-size');
  var reconnectBtn = document.getElementById('reconnect');

  var socket = null;
  var ready = false;
  var pending = [];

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

    var proto = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    var ws = new WebSocket(proto + window.location.host + '/ws');
    ws.binaryType = 'arraybuffer';
    socket = ws;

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
          term.focus();
        } else if (msg.type === 'exit') {
          setStatus('error', 'DISCONNECTED');
        }
        return;
      }
      var buffer = ev.data;
      if (buffer && buffer.byteLength) term.write(new Uint8Array(buffer));
    };

    ws.onclose = function () {
      if (ws !== socket) return;
      ready = false;
      socket = null;
      setStatus('', 'DISCONNECTED');
    };

    ws.onerror = function () {
      if (ws !== socket) return;
      setStatus('error', 'DISCONNECTED');
    };
  }

  reconnectBtn.addEventListener('click', connect);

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
        tr.appendChild(name);
        tr.appendChild(ip);
        rows.appendChild(tr);
      });
    })
    .catch(function () { /* ignore */ });

  setSizeLabel();
  connect();

  window.addEventListener('beforeunload', closeSocket);
})();
