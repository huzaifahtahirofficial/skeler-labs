(function () {
  'use strict';

  var entriesEl = document.getElementById('entries');
  var emptyEl = document.getElementById('empty');
  var crumbsEl = document.getElementById('crumbs');
  var logEl = document.getElementById('log');
  var statusLine = document.getElementById('status-line');
  var badge = document.getElementById('status-badge');
  var upBtn = document.getElementById('up-btn');
  var refreshBtn = document.getElementById('refresh-btn');
  var modal = document.getElementById('preview-modal');
  var previewTitle = document.getElementById('preview-title');
  var previewMeta = document.getElementById('preview-meta');
  var previewBody = document.getElementById('preview-body');
  var previewCopy = document.getElementById('preview-copy');
  var previewDownload = document.getElementById('preview-download');
  var previewClose = document.getElementById('preview-close');

  var currentPath = '/';
  var parentPath = '';
  var currentEntries = [];
  var previewText = '';

  function logTranscript(lines) {
    if (!lines || !lines.length) return;
    logEl.textContent = lines.join('\n');
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setStatus(text, isError) {
    statusLine.textContent = text;
    badge.className = 'badge' + (isError ? ' is-error' : '');
    badge.textContent = isError ? 'FTP ERROR' : 'ANONYMOUS';
  }

  function basename(p) {
    if (p === '/') return '';
    return p.slice(p.lastIndexOf('/') + 1);
  }

  function formatSize(n) {
    if (n < 1024) return String(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function renderCrumbs(pathValue) {
    crumbsEl.textContent = '';
    var parts = pathValue.split('/').filter(Boolean);
    var rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.textContent = '/';
    rootBtn.addEventListener('click', function () { loadDirectory('/'); });
    crumbsEl.appendChild(rootBtn);
    var acc = '';
    parts.forEach(function (part) {
      acc += '/' + part;
      var sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '/';
      crumbsEl.appendChild(sep);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = part;
      var target = acc;
      btn.addEventListener('click', function () { loadDirectory(target); });
      crumbsEl.appendChild(btn);
    });
  }

  function joinPath(base, name) {
    if (base === '/') return '/' + name;
    return base + '/' + name;
  }

  function renderEntries() {
    entriesEl.textContent = '';
    if (!currentEntries.length) {
      emptyEl.hidden = false;
    } else {
      emptyEl.hidden = true;
    }
    currentEntries.forEach(function (entry) {
      var tr = document.createElement('tr');
      var tdName = document.createElement('td');
      var nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'file-name' + (entry.type === 'dir' ? ' is-dir' : '');
      nameBtn.textContent = entry.name;
      var full = joinPath(currentPath, entry.name);
      nameBtn.addEventListener('click', function () {
        if (entry.type === 'dir') loadDirectory(full);
        else openPreview(full, entry);
      });
      tdName.appendChild(nameBtn);

      var tdType = document.createElement('td');
      var typeSpan = document.createElement('span');
      typeSpan.className = 'type-tag' + (entry.type === 'dir' ? ' is-dir' : '');
      typeSpan.textContent = entry.type === 'dir' ? 'DIR' : 'FILE';
      tdType.appendChild(typeSpan);

      var tdSize = document.createElement('td');
      tdSize.textContent = entry.type === 'dir' ? '—' : formatSize(entry.size);

      var tdTime = document.createElement('td');
      tdTime.textContent = entry.mtime || '—';

      var tdAct = document.createElement('td');
      if (entry.type === 'file') {
        var dl = document.createElement('a');
        dl.className = 'btn btn-ghost btn-sm';
        dl.href = '/api/download?path=' + encodeURIComponent(full);
        dl.textContent = 'Download';
        dl.setAttribute('download', entry.name);
        tdAct.appendChild(dl);
      } else {
        var open = document.createElement('button');
        open.type = 'button';
        open.className = 'btn btn-ghost btn-sm';
        open.textContent = 'Open';
        open.addEventListener('click', function () { loadDirectory(full); });
        tdAct.appendChild(open);
      }

      tr.appendChild(tdName);
      tr.appendChild(tdType);
      tr.appendChild(tdSize);
      tr.appendChild(tdTime);
      tr.appendChild(tdAct);
      entriesEl.appendChild(tr);
    });
  }

  function loadDirectory(pathValue) {
    setStatus('Listing ' + pathValue + ' …', false);
    entriesEl.textContent = '';
    fetch('/api/list?path=' + encodeURIComponent(pathValue))
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'FTP listing failed');
        currentPath = res.body.path;
        parentPath = res.body.parent;
        currentEntries = res.body.entries || [];
        upBtn.disabled = currentPath === '/';
        renderCrumbs(currentPath);
        renderEntries();
        logTranscript(res.body.transcript);
        setStatus(res.body.entries.length + ' entries in ' + currentPath, false);
      })
      .catch(function (err) {
        setStatus(err.message, true);
        emptyEl.hidden = false;
        emptyEl.textContent = err.message;
      });
  }

  function openPreview(fullPath, entry) {
    previewTitle.textContent = entry.name;
    previewMeta.textContent = fullPath + ' — ' + formatSize(entry.size);
    previewBody.textContent = 'Retrieving over anonymous FTP…';
    previewText = '';
    previewCopy.disabled = true;
    previewDownload.href = '/api/download?path=' + encodeURIComponent(fullPath);
    previewDownload.setAttribute('download', entry.name);
    modal.hidden = false;
    fetch('/api/file?path=' + encodeURIComponent(fullPath))
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'FTP retrieve failed');
        logTranscript(res.body.transcript);
        if (res.body.binary) {
          previewBody.textContent = 'Binary file (' + res.body.size + ' bytes). Use Download to save it.';
          previewCopy.disabled = true;
        } else {
          previewText = res.body.text || '';
          previewBody.textContent = previewText + (res.body.truncated ? '\n\n[preview truncated — download for the full file]' : '');
          previewCopy.disabled = !previewText;
        }
      })
      .catch(function (err) {
        previewBody.textContent = err.message;
        setStatus(err.message, true);
      });
  }

  previewCopy.addEventListener('click', function () {
    if (!previewText) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(previewText).then(function () {
        previewCopy.textContent = 'Copied';
        window.setTimeout(function () { previewCopy.textContent = 'Copy contents'; }, 1200);
      }).catch(function () {});
    }
  });

  previewClose.addEventListener('click', function () { modal.hidden = true; });
  modal.addEventListener('click', function (e) {
    if (e.target === modal) modal.hidden = true;
  });
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modal.hidden) modal.hidden = true;
  });

  upBtn.addEventListener('click', function () {
    if (parentPath !== undefined && parentPath !== null && currentPath !== '/') loadDirectory(parentPath || '/');
  });
  refreshBtn.addEventListener('click', function () { loadDirectory(currentPath); });

  fetch('/api/info')
    .then(function (r) { return r.json(); })
    .then(function (info) {
      var target = info.target || 'target';
      document.getElementById('kv-target').textContent = target;
      document.getElementById('kv-host').textContent = info.host || '—';
      document.getElementById('target-label').textContent = 'TARGET ' + target;
    })
    .catch(function () {});

  loadDirectory('/');
})();
