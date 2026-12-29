(function () {
  'use strict';

  var badge = document.getElementById('status-badge');
  var jobsBody = document.getElementById('jobs-body');
  var jobsEmpty = document.getElementById('jobs-empty');
  var jobsMeta = document.getElementById('jobs-meta');
  var statusSections = document.getElementById('status-sections');
  var nvramForm = document.getElementById('nvram-form');
  var nvramOut = document.getElementById('nvram-out');
  var feedForm = document.getElementById('feed-form');
  var feedOut = document.getElementById('feed-out');
  var pjlOut = document.getElementById('pjl-out');
  var pjlInput = document.getElementById('pjl-command');

  function setStatus(text, isError) {
    badge.textContent = isError ? 'CONSOLE ERROR' : (text || 'PRINTER ONLINE');
    badge.className = 'badge' + (isError ? ' is-error' : '');
  }

  function parseNumber(text) {
    var t = String(text || '').trim();
    if (/^0x[0-9a-f]+$/i.test(t)) return parseInt(t.slice(2), 16);
    return parseInt(t, 10);
  }

  function formatSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function setOutput(el, text, isError) {
    el.textContent = text;
    el.className = el.className.replace(/\s*is-error/g, '');
    if (isError) el.className += ' is-error';
  }

  function loadStatus() {
    fetch('/api/printer/status')
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'Status query failed');
        statusSections.textContent = '';
        var sections = res.body.sections || {};
        Object.keys(sections).forEach(function (key) {
          var block = document.createElement('div');
          block.className = 'status-block';
          var h3 = document.createElement('h3');
          h3.textContent = key;
          var pre = document.createElement('pre');
          var lines = sections[key] || [];
          pre.textContent = lines.length ? lines.join('\n') : '—';
          block.appendChild(h3);
          block.appendChild(pre);
          statusSections.appendChild(block);
        });
        setStatus('PRINTER ONLINE', false);
      })
      .catch(function (err) {
        statusSections.textContent = '';
        var block = document.createElement('div');
        block.className = 'status-block';
        var pre = document.createElement('pre');
        pre.textContent = err.message;
        block.appendChild(pre);
        statusSections.appendChild(block);
        setStatus('PRINTER ERROR', true);
      });
  }

  function loadJobs() {
    jobsMeta.textContent = 'Querying queue …';
    fetch('/api/printer/jobs')
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'Queue query failed');
        jobsBody.textContent = '';
        var jobs = res.body.jobs || [];
        jobsEmpty.hidden = jobs.length > 0;
        jobs.forEach(function (job) {
          var tr = document.createElement('tr');
          var tdName = document.createElement('td');
          tdName.className = 'job-name';
          tdName.textContent = job.name;
          var tdSize = document.createElement('td');
          tdSize.className = 'num';
          tdSize.textContent = formatSize(job.size);
          var tdAct = document.createElement('td');
          tdAct.className = 'num';
          var link = document.createElement('a');
          link.className = 'btn btn-ghost btn-sm';
          link.href = '/api/printer/file?name=' + encodeURIComponent(job.name);
          link.textContent = 'Download';
          link.setAttribute('download', job.name);
          tdAct.appendChild(link);
          tr.appendChild(tdName);
          tr.appendChild(tdSize);
          tr.appendChild(tdAct);
          jobsBody.appendChild(tr);
        });
        jobsMeta.textContent = jobs.length + ' job' + (jobs.length === 1 ? '' : 's') + ' in 0:/pjl/jobs';
      })
      .catch(function (err) {
        jobsEmpty.hidden = false;
        jobsEmpty.textContent = err.message;
        jobsMeta.textContent = '—';
      });
  }

  function dumpNvram(startText, lengthText) {
    var start = parseNumber(startText);
    var length = parseNumber(lengthText);
    if (!(start >= 0 && start <= 65535)) {
      nvramOut.textContent = 'Start must be 0-65535.';
      return;
    }
    if (!(length >= 1 && length <= 2048)) {
      nvramOut.textContent = 'Length must be 1-2048.';
      return;
    }
    nvramOut.textContent = 'Reading NVRAM …';
    fetch('/api/printer/nvram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: start, length: length }),
    })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'NVRAM read failed');
        var lines = ['ADDR  HEX                                               ASCII', '----  ------------------------------------------------  ----------------'];
        (res.body.rows || []).forEach(function (row) {
          lines.push(row.address + '  ' + row.hex + '  |' + row.ascii + '|');
        });
        nvramOut.textContent = lines.join('\n');
        setStatus('PRINTER ONLINE', false);
      })
      .catch(function (err) {
        nvramOut.textContent = err.message;
        setStatus('PRINTER ERROR', true);
      });
  }

  function pushFeed() {
    var url = document.getElementById('feed-url').value.trim();
    var payload = document.getElementById('feed-payload').value;
    var button = feedForm.querySelector('button[type="submit"]');
    button.disabled = true;
    setOutput(feedOut, 'Calling Print.Feed …', false);
    fetch('/api/feed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url, payload: payload.trim() ? payload : undefined }),
    })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'Feed request failed');
        var b = res.body;
        var lines = [];
        lines.push('grpc-status: ' + b.grpcStatus);
        lines.push('message:     ' + b.message);
        if (b.feed !== null && b.feed !== undefined) lines.push('feed:        ' + b.feed);
        setOutput(feedOut, lines.join('\n'), !b.ok);
      })
      .catch(function (err) {
        setOutput(feedOut, err.message, true);
      })
      .finally(function () {
        button.disabled = false;
      });
  }

  function sendPjl() {
    var command = pjlInput.value;
    if (!command.trim()) return;
    var button = document.getElementById('pjl-send');
    button.disabled = true;
    setOutput(pjlOut, 'Sending …', false);
    fetch('/api/printer/pjl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: command }),
    })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.body.error || 'PJL request failed');
        var output = res.body.output || '';
        setOutput(pjlOut, output || '(no response — ' + res.body.bytes + ' bytes)', false);
      })
      .catch(function (err) {
        setOutput(pjlOut, err.message, true);
      })
      .finally(function () {
        button.disabled = false;
      });
  }

  document.getElementById('status-refresh').addEventListener('click', loadStatus);
  document.getElementById('jobs-refresh').addEventListener('click', loadJobs);
  document.getElementById('pjl-send').addEventListener('click', sendPjl);
  document.getElementById('pjl-clear').addEventListener('click', function () {
    setOutput(pjlOut, 'Ready.', false);
  });

  nvramForm.addEventListener('submit', function (e) {
    e.preventDefault();
    dumpNvram(document.getElementById('nvram-start').value, document.getElementById('nvram-length').value);
  });

  document.querySelector('.nvram-presets').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-start]');
    if (!btn) return;
    document.getElementById('nvram-start').value = btn.getAttribute('data-start');
    document.getElementById('nvram-length').value = btn.getAttribute('data-len');
    dumpNvram(btn.getAttribute('data-start'), btn.getAttribute('data-len'));
  });

  feedForm.addEventListener('submit', function (e) {
    e.preventDefault();
    pushFeed();
  });

  document.querySelector('.quick').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-pjl]');
    if (!btn) return;
    pjlInput.value = '@PJL ' + btn.getAttribute('data-pjl');
    sendPjl();
  });

  fetch('/api/info')
    .then(function (r) { return r.json(); })
    .then(function (info) {
      var target = info.target || 'target';
      document.getElementById('kv-target').textContent = target;
      document.getElementById('kv-host').textContent = info.host || '—';
      document.getElementById('target-label').textContent = 'TARGET ' + target;
    })
    .catch(function () {});

  loadStatus();
  loadJobs();
})();
