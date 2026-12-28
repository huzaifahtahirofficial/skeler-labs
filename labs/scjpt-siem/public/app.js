(function () {
  'use strict';

  var STORE_VERDICTS = 'scjpt-siem:verdicts';

  var state = {
    lab: null,
    alerts: [],
    totalAlerts: 0,
    eventCount: 0,
    verdicts: {},
    filter: 'all',
    flag: '',
    view: 'alerts',
    selectedId: '',
    query: '',
    results: null,
    searchSeq: 0,
    expandedEventId: '',
    submitting: false,
  };

  var els = {};
  var toastTimer = null;

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtTime(ts) {
    var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(String(ts || ''));
    return m ? m[1] + ' ' + m[2] : String(ts || '');
  }

  function fmtNet(ev) {
    var src = ev.source && ev.source.ip ? ev.source.ip + (ev.source.port ? ':' + ev.source.port : '') : '';
    var dst = ev.destination && ev.destination.ip ? ev.destination.ip + (ev.destination.port ? ':' + ev.destination.port : '') : '';
    if (src && dst) return src + ' \u2192 ' + dst;
    return src || dst || '\u2014';
  }

  function parseHash() {
    var raw = location.hash.replace(/^#/, '') || '/alerts';
    var idx = raw.indexOf('?');
    var path = (idx >= 0 ? raw.slice(0, idx) : raw).replace(/\/+$/, '') || '/alerts';
    var params = new URLSearchParams(idx >= 0 ? raw.slice(idx + 1) : '');
    return { path: path, params: params };
  }

  function discoverUrl(q) {
    var base = location.origin + location.pathname;
    return q ? base + '#/discover?q=' + encodeURIComponent(q) : base + '#/discover';
  }

  function alertLink(id) {
    return location.origin + location.pathname + '#/alerts?alert=' + encodeURIComponent(id);
  }

  function loadVerdicts() {
    try {
      var raw = localStorage.getItem(STORE_VERDICTS);
      var parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object') {
        Object.keys(parsed).forEach(function (id) {
          var v = parsed[id];
          if (v === 'tp' || v === 'fp') state.verdicts[id] = v;
        });
      }
    } catch (err) {
      state.verdicts = {};
    }
  }

  function saveVerdicts() {
    try {
      localStorage.setItem(STORE_VERDICTS, JSON.stringify(state.verdicts));
    } catch (err) {
      /* storage unavailable */
    }
  }

  function pruneVerdicts() {
    var valid = {};
    state.alerts.forEach(function (a) {
      valid[a.id] = true;
    });
    Object.keys(state.verdicts).forEach(function (id) {
      if (!valid[id]) delete state.verdicts[id];
    });
    saveVerdicts();
  }

  function answeredCount() {
    var count = 0;
    state.alerts.forEach(function (a) {
      var v = state.verdicts[a.id];
      if (v === 'tp' || v === 'fp') count += 1;
    });
    return count;
  }

  function updateProgress() {
    var total = state.totalAlerts || state.alerts.length || 0;
    var done = answeredCount();
    els.triageCount.textContent = String(done);
    els.triageTotal.textContent = String(total);
    els.triageBar.style.width = total ? Math.round((done / total) * 100) + '%' : '0%';
    els.alertCount.textContent = String(total);
  }

  function showView(name) {
    state.view = name;
    els.viewAlerts.hidden = name !== 'alerts';
    els.viewDiscover.hidden = name !== 'discover';
    els.tabAlerts.classList.toggle('active', name === 'alerts');
    els.tabDiscover.classList.toggle('active', name === 'discover');
  }

  function renderAlerts() {
    var alerts = state.alerts;
    var verdictOf = function (id) {
      return state.verdicts[id] || '';
    };
    var counts = { all: alerts.length, unreviewed: 0, tp: 0, fp: 0 };
    alerts.forEach(function (a) {
      var v = verdictOf(a.id);
      if (v === 'tp' || v === 'fp') counts[v] += 1;
      else counts.unreviewed += 1;
    });

    els.filterRow.innerHTML = [
      ['all', 'All'],
      ['unreviewed', 'Unreviewed'],
      ['tp', 'TP'],
      ['fp', 'FP'],
    ]
      .map(function (pair) {
        var active = state.filter === pair[0] ? ' active' : '';
        return (
          '<button type="button" class="chip' +
          active +
          '" data-filter="' +
          pair[0] +
          '">' +
          pair[1] +
          ' <span class="chip-count">' +
          counts[pair[0]] +
          '</span></button>'
        );
      })
      .join('');

    els.queueMeta.textContent = alerts.length + ' alerts \u00b7 ' + (counts.tp + counts.fp) + ' classified';

    if (state.selectedId && !alerts.some(function (a) { return a.id === state.selectedId; })) {
      state.selectedId = '';
    }
    if (!state.selectedId && alerts.length) state.selectedId = alerts[0].id;

    var filtered = alerts.filter(function (a) {
      if (state.filter === 'unreviewed') return !verdictOf(a.id);
      if (state.filter === 'tp' || state.filter === 'fp') return verdictOf(a.id) === state.filter;
      return true;
    });

    if (!filtered.length) {
      els.alertList.innerHTML = '<div class="empty-list">No alerts in this filter.</div>';
    } else {
      els.alertList.innerHTML = filtered
        .map(function (a) {
          var v = verdictOf(a.id);
          var statusLabel = v === 'tp' ? 'TP' : v === 'fp' ? 'FP' : 'NEW';
          var selected = a.id === state.selectedId ? ' selected' : '';
          return (
            '<button type="button" class="alert-item' +
            selected +
            '" data-id="' +
            esc(a.id) +
            '" role="listitem">' +
            '<div class="ai-top">' +
            '<span class="sev-chip sev-' +
            esc(a.severity) +
            '">' +
            esc(a.severity) +
            '</span>' +
            '<span class="status-chip status-' +
            (v || 'new') +
            '">' +
            statusLabel +
            '</span>' +
            '<span class="ai-id mono">' +
            esc(a.id) +
            '</span>' +
            '</div>' +
            '<div class="ai-title">' +
            esc(a.title) +
            '</div>' +
            '<div class="ai-meta"><span>' +
            esc(a.host) +
            '</span><span>' +
            esc(fmtTime(a.timestamp)) +
            '</span></div>' +
            '</button>'
          );
        })
        .join('');
    }

    renderDetail();
    updateProgress();
  }

  function renderDetail() {
    var alert = null;
    for (var i = 0; i < state.alerts.length; i += 1) {
      if (state.alerts[i].id === state.selectedId) {
        alert = state.alerts[i];
        break;
      }
    }
    if (!alert) {
      els.alertDetail.innerHTML = '<div class="empty-detail">Select an alert from the queue to investigate.</div>';
      return;
    }
    var v = state.verdicts[alert.id] || '';
    var statusLabel = v === 'tp' ? 'TRUE POSITIVE' : v === 'fp' ? 'FALSE POSITIVE' : 'UNREVIEWED';
    els.alertDetail.innerHTML =
      '<div class="detail-head">' +
      '<div>' +
      '<div class="detail-meta">' +
      '<span class="sev-chip sev-' +
      esc(alert.severity) +
      '">' +
      esc(alert.severity) +
      '</span>' +
      '<span class="detail-id mono">' +
      esc(alert.id) +
      '</span>' +
      '<span class="status-chip status-' +
      (v || 'new') +
      '">' +
      statusLabel +
      '</span>' +
      '</div>' +
      '<h2>' +
      esc(alert.title) +
      '</h2>' +
      '<div class="detail-rule">Detection rule: <strong>' +
      esc(alert.rule) +
      '</strong></div>' +
      '</div>' +
      '</div>' +
      '<p class="detail-desc">' +
      esc(alert.description) +
      '</p>' +
      '<div class="kv-grid">' +
      '<div class="kv"><span class="kv-label">Host</span><span class="kv-value mono">' +
      esc(alert.host) +
      ' (' +
      esc(alert.hostIp || 'n/a') +
      ')</span></div>' +
      '<div class="kv"><span class="kv-label">Account</span><span class="kv-value mono">' +
      esc(alert.user || 'n/a') +
      '</span></div>' +
      '<div class="kv"><span class="kv-label">Source IP</span><span class="kv-value mono">' +
      esc(alert.sourceIp || 'n/a') +
      '</span></div>' +
      '<div class="kv"><span class="kv-label">Destination IP</span><span class="kv-value mono">' +
      esc(alert.destIp || 'n/a') +
      '</span></div>' +
      '<div class="kv"><span class="kv-label">Trigger time (UTC)</span><span class="kv-value mono">' +
      esc(fmtTime(alert.timestamp)) +
      '</span></div>' +
      '<div class="kv"><span class="kv-label">Alert ID</span><span class="kv-value mono">' +
      esc(alert.id) +
      '</span></div>' +
      '<div class="kv wide"><span class="kv-label">Suggested query</span><span class="kv-value mono">' +
      esc(alert.query) +
      '</span></div>' +
      '</div>' +
      '<div class="detail-actions">' +
      '<button type="button" class="btn btn-verdict-tp' +
      (v === 'tp' ? ' selected' : '') +
      '" data-verdict="tp">Mark True Positive</button>' +
      '<button type="button" class="btn btn-verdict-fp' +
      (v === 'fp' ? ' selected' : '') +
      '" data-verdict="fp">Mark False Positive</button>' +
      '<button type="button" class="btn btn-ghost" data-action="open-discover">Open in Discover</button>' +
      '<button type="button" class="btn btn-ghost" data-action="copy-alert-link">Copy link</button>' +
      '</div>' +
      '<div class="detail-note">Correlate the suggested query with host telemetry, Windows Event IDs and network logs in Discover before recording a TP or FP verdict. Verdicts are submitted only when you close the investigation.</div>';
  }

  function renderResults() {
    var data = state.results;
    if (!data) return;
    var total = data.total;
    var shown = data.events.length;
    var limitNote = total > shown ? ' (showing first ' + shown + ')' : '';
    els.resultsSummary.textContent = state.query
      ? total + ' event' + (total === 1 ? '' : 's') + ' matched in ' + data.took + ' ms' + limitNote
      : 'All ' + total + ' events in ' + data.took + ' ms';
    els.queryUrl.textContent = discoverUrl(state.query);

    if (!data.events.length) {
      els.resultsBody.innerHTML =
        '<tr class="empty-row"><td colspan="7">No events matched <span class="mono">' +
        esc(state.query) +
        '</span>. Broaden the query or check the field names listed above.</td></tr>';
      return;
    }

    var html = [];
    data.events.forEach(function (ev) {
      var id = ev._id;
      var expanded = id === state.expandedEventId;
      var host = ev.host && ev.host.name ? ev.host.name : '\u2014';
      var code = ev.event && ev.event.code ? ev.event.code : '\u2014';
      var action = ev.event && ev.event.action ? ev.event.action : '';
      var user = ev.user && ev.user.name ? ev.user.name : '\u2014';
      var procName = ev.process && ev.process.name ? ev.process.name : '';
      var cmd = ev.process && ev.process.command_line ? ev.process.command_line : '';
      var message = ev.message || '';
      html.push(
        '<tr class="event-row' +
          (expanded ? ' expanded' : '') +
          '" data-event-id="' +
          esc(id) +
          '" tabindex="0">' +
          '<td class="ev-time">' +
          esc(fmtTime(ev['@timestamp'])) +
          '</td>' +
          '<td class="ev-host">' +
          esc(host) +
          '</td>' +
          '<td><span class="ev-code">' +
          esc(code) +
          '</span>' +
          (action ? '<span class="ev-action">' + esc(action) + '</span>' : '') +
          '</td>' +
          '<td class="ev-user">' +
          esc(user) +
          '</td>' +
          '<td>' +
          (procName ? '<span class="ev-process-name">' + esc(procName) + '</span>' : '') +
          (cmd ? '<span class="ev-process-cmd">' + esc(cmd) + '</span>' : !procName ? '<span class="muted">\u2014</span>' : '') +
          '</td>' +
          '<td class="ev-net">' +
          esc(fmtNet(ev)) +
          '</td>' +
          '<td class="ev-message">' +
          esc(message) +
          '</td>' +
          '</tr>'
      );
      if (expanded) {
        html.push(
          '<tr class="event-json"><td colspan="7"><pre>' + esc(JSON.stringify(ev, null, 2)) + '</pre></td></tr>'
        );
      }
    });
    els.resultsBody.innerHTML = html.join('');
  }

  function runSearch(q) {
    var seq = (state.searchSeq += 1);
    els.resultsSummary.textContent = 'Searching\u2026';
    els.queryUrl.textContent = '';
    fetch('/api/search?q=' + encodeURIComponent(q), { cache: 'no-store' })
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        if (seq !== state.searchSeq) return;
        if (!data || !data.ok) throw new Error((data && data.error) || 'Search failed');
        state.results = data;
        state.expandedEventId = '';
        renderResults();
      })
      .catch(function (err) {
        if (seq !== state.searchSeq) return;
        state.results = null;
        els.resultsSummary.textContent = 'Search failed: ' + (err && err.message ? err.message : 'unknown error');
        els.resultsBody.innerHTML = '';
      });
  }

  function setDiscoverRoute(q) {
    var target = q ? '#/discover?q=' + encodeURIComponent(q) : '#/discover';
    if (location.hash === target) onRoute();
    else location.hash = target;
  }

  function selectAlert(id) {
    var target = '#/alerts?alert=' + encodeURIComponent(id);
    if (location.hash === target) onRoute();
    else location.hash = target;
  }

  function toggleEvent(id) {
    state.expandedEventId = state.expandedEventId === id ? '' : id;
    renderResults();
  }

  function closeModal() {
    els.modal.classList.add('hidden');
  }

  function openModal(title, bodyHtml) {
    els.modalTitle.textContent = title;
    els.modalBody.innerHTML = bodyHtml;
    els.modal.classList.remove('hidden');
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.add('hidden');
    }, 2400);
  }

  function copyText(text, okMessage) {
    if (!text) return;
    var fallback = function () {
      var copied = false;
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        copied = document.execCommand('copy');
      } catch (err) {
        copied = false;
      }
      document.body.removeChild(ta);
      showToast(copied ? okMessage || 'Copied to clipboard' : 'Copy failed \u2014 select the text manually');
    };

    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(
        function () {
          showToast(okMessage || 'Copied to clipboard');
        },
        function () {
          fallback();
        }
      );
    } else {
      fallback();
    }
  }

  function renderClosureBanner() {
    if (!state.flag) {
      els.closureBanner.classList.add('hidden');
      els.closureBanner.innerHTML = '';
      return;
    }
    els.closureBanner.classList.remove('hidden');
    els.closureBanner.innerHTML =
      '<span>Investigation closed. Closure flag:</span>' +
      '<code>' +
      esc(state.flag) +
      '</code>' +
      '<button type="button" class="btn" id="closure-copy-btn">Copy flag</button>' +
      '<span class="muted">Submit this flag in the SCJPT exam portal together with your Phase 1 proofs.</span>';
  }

  function setSubmitting(busy) {
    els.submitBtn.disabled = busy;
    els.submitBtn.textContent = busy ? 'Submitting\u2026' : 'Submit triage';
  }

  function submitTriage() {
    if (state.submitting) return;
    var answered = answeredCount();
    var total = state.totalAlerts || state.alerts.length;
    if (answered < total) {
      openModal(
        'Triage incomplete',
        '<p>You have classified <strong>' +
          answered +
          '</strong> of <strong>' +
          total +
          '</strong> alerts.</p>' +
          '<p class="modal-note">Select True Positive or False Positive for every alert in the queue before closing the investigation.</p>' +
          '<div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-modal">Back to queue</button></div>'
      );
      return;
    }

    state.submitting = true;
    setSubmitting(true);
    fetch('/api/close', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verdicts: state.verdicts }),
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return { ok: false, error: 'Unexpected response from server.' };
          })
          .then(function (data) {
            return { res: res, data: data };
          });
      })
      .then(function (outcome) {
        var res = outcome.res;
        var data = outcome.data || {};
        if (res.status === 429) {
          openModal(
            'Submission throttled',
            '<p>' +
              esc(data.error || 'Too many incorrect submissions. Wait a few minutes before trying again.') +
              '</p>' +
              '<p class="modal-note">Review the alert evidence in Discover and try again later.</p>' +
              '<div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-modal">Back to queue</button></div>'
          );
          return;
        }
        if (res.status === 400) {
          openModal(
            'Triage incomplete',
            '<p>' +
              esc(data.error || 'Classify all alerts before submitting.') +
              '</p>' +
              '<div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-modal">Back to queue</button></div>'
          );
          return;
        }
        if (data.ok && data.flag) {
          state.flag = data.flag;
          renderClosureBanner();
          openModal(
            'Investigation closed',
            '<p class="modal-lead">All ' +
              esc(data.total) +
              ' alerts correctly classified.</p>' +
              '<div class="flag-box"><span class="flag-label">Closure flag</span>' +
              '<code>' +
              esc(data.flag) +
              '</code>' +
              '<button type="button" class="btn btn-primary" id="copy-flag-btn" data-flag="' +
              esc(data.flag) +
              '">Copy flag</button></div>' +
              '<p class="modal-note">Submit this flag in the SCJPT exam portal together with the Phase 1 range proofs, and attach your completed report.</p>' +
              '<div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Close</button></div>'
          );
          return;
        }
        openModal(
          'Triage not accepted',
          '<p><strong>' +
            esc(data.correctCount) +
            ' of ' +
            esc(data.total) +
            '</strong> verdicts were correct.</p>' +
            '<p class="modal-note">At least one classification is wrong. Correlate each alert with the raw events in Discover \u2014 check the process tree, source IP, approved changes and allowlisted scripts \u2014 then resubmit.</p>' +
            '<div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Review alerts</button></div>'
        );
      })
      .catch(function (err) {
        openModal(
          'Request failed',
          '<p>Could not reach the triage service: ' +
            esc(err && err.message ? err.message : 'unknown error') +
            '</p>' +
            '<div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Close</button></div>'
        );
      })
      .then(function () {
        state.submitting = false;
        setSubmitting(false);
      });
  }

  function onRoute() {
    var route = parseHash();
    if (route.path === '/discover') {
      var q = route.params.get('q') || '';
      state.query = q;
      els.searchInput.value = q;
      showView('discover');
      runSearch(q);
      return;
    }
    var alertParam = route.params.get('alert') || '';
    var exists = state.alerts.some(function (a) {
      return a.id === alertParam;
    });
    if (exists) state.selectedId = alertParam;
    showView('alerts');
    renderAlerts();
  }

  function showFatal(message) {
    if (els.alertDetail) {
      els.alertDetail.innerHTML =
        '<div class="empty-detail">Failed to load the SIEM console: ' +
        esc(message || 'unknown error') +
        '. Reload the page.</div>';
    }
  }

  function cacheEls() {
    els = {
      labTitle: document.getElementById('lab-title'),
      labHost: document.getElementById('lab-host'),
      tabAlerts: document.getElementById('tab-alerts'),
      tabDiscover: document.getElementById('tab-discover'),
      alertCount: document.getElementById('alert-count'),
      triageCount: document.getElementById('triage-count'),
      triageTotal: document.getElementById('triage-total'),
      triageBar: document.getElementById('triage-bar'),
      submitBtn: document.getElementById('submit-btn'),
      closureBanner: document.getElementById('closure-banner'),
      viewAlerts: document.getElementById('view-alerts'),
      viewDiscover: document.getElementById('view-discover'),
      filterRow: document.getElementById('filter-row'),
      queueMeta: document.getElementById('queue-meta'),
      alertList: document.getElementById('alert-list'),
      alertDetail: document.getElementById('alert-detail'),
      searchForm: document.getElementById('search-form'),
      searchInput: document.getElementById('search-input'),
      copyUrlBtn: document.getElementById('copy-url-btn'),
      resultsSummary: document.getElementById('results-summary'),
      queryUrl: document.getElementById('query-url'),
      resultsBody: document.getElementById('results-body'),
      modal: document.getElementById('modal'),
      modalTitle: document.getElementById('modal-title'),
      modalBody: document.getElementById('modal-body'),
      toast: document.getElementById('toast'),
    };
  }

  function bindEvents() {
    els.submitBtn.addEventListener('click', submitTriage);

    els.filterRow.addEventListener('click', function (event) {
      var btn = event.target.closest('button[data-filter]');
      if (!btn) return;
      state.filter = btn.getAttribute('data-filter') || 'all';
      renderAlerts();
    });

    els.alertList.addEventListener('click', function (event) {
      var item = event.target.closest('.alert-item');
      if (!item) return;
      selectAlert(item.getAttribute('data-id'));
    });

    els.alertDetail.addEventListener('click', function (event) {
      var btn = event.target.closest('button');
      if (!btn) return;
      var verdict = btn.getAttribute('data-verdict');
      if (verdict === 'tp' || verdict === 'fp') {
        if (!state.selectedId) return;
        state.verdicts[state.selectedId] = verdict;
        saveVerdicts();
        renderAlerts();
        return;
      }
      var action = btn.getAttribute('data-action');
      if (action === 'open-discover') {
        var alert = null;
        for (var i = 0; i < state.alerts.length; i += 1) {
          if (state.alerts[i].id === state.selectedId) {
            alert = state.alerts[i];
            break;
          }
        }
        if (alert) setDiscoverRoute(alert.query);
        return;
      }
      if (action === 'copy-alert-link') {
        if (state.selectedId) copyText(alertLink(state.selectedId), 'Alert link copied');
      }
    });

    els.searchForm.addEventListener('submit', function (event) {
      event.preventDefault();
      setDiscoverRoute(els.searchInput.value.trim());
    });

    els.copyUrlBtn.addEventListener('click', function () {
      copyText(discoverUrl(state.query), 'Query URL copied');
    });

    els.resultsBody.addEventListener('click', function (event) {
      var row = event.target.closest('tr.event-row');
      if (!row) return;
      toggleEvent(row.getAttribute('data-event-id'));
    });

    els.resultsBody.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      var row = event.target.closest('tr.event-row');
      if (!row) return;
      event.preventDefault();
      toggleEvent(row.getAttribute('data-event-id'));
    });

    els.modal.addEventListener('click', function (event) {
      if (event.target === els.modal) closeModal();
    });

    document.addEventListener('click', function (event) {
      var closer = event.target.closest('[data-action="close-modal"]');
      if (closer) {
        closeModal();
        return;
      }
      var flagBtn = event.target.closest('#copy-flag-btn');
      if (flagBtn) {
        copyText(flagBtn.getAttribute('data-flag') || state.flag, 'Flag copied');
        return;
      }
      var bannerBtn = event.target.closest('#closure-copy-btn');
      if (bannerBtn) {
        copyText(state.flag, 'Flag copied');
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !els.modal.classList.contains('hidden')) closeModal();
    });

    window.addEventListener('hashchange', onRoute);
  }

  function init() {
    cacheEls();
    loadVerdicts();
    bindEvents();
    fetch('/api/bootstrap', { cache: 'no-store' })
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.ok) throw new Error((data && data.error) || 'Bootstrap failed');
        state.lab = data.lab || {};
        state.alerts = Array.isArray(data.alerts) ? data.alerts : [];
        state.totalAlerts = data.totalAlerts || state.alerts.length;
        state.eventCount = data.eventCount || 0;
        els.labTitle.textContent = state.lab.title || 'SOC Console';
        els.labHost.textContent = state.lab.host || 'siem.corp.internal';
        document.title = state.lab.title || 'SOC Console';
        pruneVerdicts();
        updateProgress();
        onRoute();
      })
      .catch(function (err) {
        showFatal(err && err.message ? err.message : 'unknown error');
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
