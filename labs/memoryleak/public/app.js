(function () {
  'use strict';

  var outEl = document.getElementById('console-out');
  var formEl = document.getElementById('prompt-form');
  var inputEl = document.getElementById('prompt-input');
  var sendBtn = document.getElementById('send-btn');
  var clearBtn = document.getElementById('clear-btn');
  var statusLine = document.getElementById('status-line');
  var badge = document.getElementById('status-badge');
  var elapsedEl = document.getElementById('elapsed');
  var keysBody = document.getElementById('keys-body');
  var keysEmpty = document.getElementById('keys-empty');
  var keysMeta = document.getElementById('keys-meta');
  var keysRefresh = document.getElementById('keys-refresh');
  var history = [];
  var histIdx = -1;
  var busy = false;

  function setStatus(text, isError) {
    statusLine.textContent = text;
    badge.className = 'badge' + (isError ? ' is-error' : '');
    badge.textContent = isError ? 'REDIS ERROR' : 'OPEN REDIS';
  }

  function appendLine(text, cls) {
    var div = document.createElement('div');
    div.className = cls;
    div.textContent = text;
    outEl.appendChild(div);
    outEl.scrollTop = outEl.scrollHeight;
  }

  function appendBanner() {
    appendLine('Connected to memoryleak session store. No auth required on port 6379.', 'line-banner');
    appendLine('Try PING, KEYS *, or GET flag. Press Tab to complete a key name.', 'line-banner');
  }

  function sendCommand(cmd) {
    var line = cmd.trim();
    if (!line || busy) return;
    busy = true;
    sendBtn.disabled = true;
    appendLine('redis> ' + line, 'line-prompt');
    history.push(line);
    histIdx = history.length;
    setStatus('Running ' + line + ' …', false);
    fetch('/api/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: line }),
    })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'Command failed');
        (res.body.results || []).forEach(function (item) {
          (item.lines || []).forEach(function (out) {
            appendLine(out, item.error ? 'line-err' : 'line-out');
          });
        });
        elapsedEl.textContent = res.body.elapsedMs + ' ms';
        setStatus('OK', false);
        if (/^(KEYS|SET|DEL|UNLINK|EXPIRE|FLUSHDB|FLUSHALL|RENAME)\b/i.test(line)) loadKeys();
      })
      .catch(function (err) {
        appendLine('(client error) ' + err.message, 'line-err');
        setStatus(err.message, true);
      })
      .finally(function () {
        busy = false;
        sendBtn.disabled = false;
        inputEl.focus();
      });
  }

  function loadKeys() {
    keysMeta.textContent = 'Loading keys …';
    fetch('/api/keys')
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'KEYS failed');
        keysBody.textContent = '';
        var entries = res.body.entries || [];
        keysEmpty.hidden = entries.length > 0;
        entries.forEach(function (entry) {
          var tr = document.createElement('tr');
          var tdKey = document.createElement('td');
          tdKey.className = 'key-name';
          tdKey.textContent = entry.key;
          var tdType = document.createElement('td');
          tdType.className = 'key-type';
          tdType.textContent = entry.type;
          var tdTtl = document.createElement('td');
          tdTtl.className = 'num key-type';
          tdTtl.textContent = entry.ttl < 0 ? '—' : entry.ttl + 's';
          tr.appendChild(tdKey);
          tr.appendChild(tdType);
          tr.appendChild(tdTtl);
          tr.addEventListener('click', function () {
            var type = entry.type;
            if (type === 'string') inputEl.value = 'GET ' + entry.key;
            else if (type === 'list') inputEl.value = 'LRANGE ' + entry.key + ' 0 -1';
            else if (type === 'hash') inputEl.value = 'HGETALL ' + entry.key;
            else if (type === 'set') inputEl.value = 'SMEMBERS ' + entry.key;
            else if (type === 'zset') inputEl.value = 'ZRANGE ' + entry.key + ' 0 -1 WITHSCORES';
            else inputEl.value = 'TYPE ' + entry.key;
            inputEl.focus();
          });
          keysBody.appendChild(tr);
        });
        keysMeta.textContent = res.body.total + ' key' + (res.body.total === 1 ? '' : 's') +
          (res.body.truncated ? ' (showing ' + entries.length + ')' : '');
      })
      .catch(function (err) {
        keysEmpty.hidden = false;
        keysEmpty.textContent = err.message;
        keysMeta.textContent = '—';
      });
  }

  formEl.addEventListener('submit', function (e) {
    e.preventDefault();
    var value = inputEl.value;
    inputEl.value = '';
    sendCommand(value);
  });

  inputEl.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowUp') {
      if (!history.length) return;
      e.preventDefault();
      histIdx = Math.max(0, histIdx - 1);
      inputEl.value = history[histIdx] || '';
    } else if (e.key === 'ArrowDown') {
      if (!history.length) return;
      e.preventDefault();
      histIdx = Math.min(history.length, histIdx + 1);
      inputEl.value = histIdx >= history.length ? '' : history[histIdx];
    } else if (e.key === 'Tab') {
      var partial = inputEl.value;
      var lastSpace = partial.lastIndexOf(' ');
      var prefix = lastSpace >= 0 ? partial.slice(0, lastSpace + 1) : '';
      var word = lastSpace >= 0 ? partial.slice(lastSpace + 1) : partial;
      if (!word) return;
      var rows = keysBody.querySelectorAll('.key-name');
      for (var i = 0; i < rows.length; i += 1) {
        var name = rows[i].textContent;
        if (name.indexOf(word) === 0) {
          e.preventDefault();
          inputEl.value = prefix + name;
          return;
        }
      }
    }
  });

  document.getElementById('quick').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-cmd]');
    if (!btn) return;
    sendCommand(btn.getAttribute('data-cmd'));
  });

  clearBtn.addEventListener('click', function () {
    outEl.textContent = '';
    appendBanner();
    elapsedEl.textContent = '—';
  });

  keysRefresh.addEventListener('click', loadKeys);

  fetch('/api/info')
    .then(function (r) { return r.json(); })
    .then(function (info) {
      var target = info.target || 'target';
      document.getElementById('kv-target').textContent = target;
      document.getElementById('kv-host').textContent = info.host || '—';
      if (info.service && info.service.port) {
        document.getElementById('kv-service').textContent = 'redis / ' + info.service.port;
      }
      document.getElementById('target-label').textContent = 'TARGET ' + target;
    })
    .catch(function () {});

  appendBanner();
  loadKeys();
  inputEl.focus();
})();
