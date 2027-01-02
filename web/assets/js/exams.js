/* ==========================================================================
   Skeler Labs — exams.js
   Certification exam portal: catalog, manual-payment enrollment, candidate
   attempts with allocated machines, single-field flag submission and the
   PDF/DOCX report upload kept for seven days.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("exams", { public: true });

  const session = S.session();
  let user = session ? session.user : null;

  function detailSlugFromLocation() {
    const query = new URLSearchParams(window.location.search).get("slug");
    if (query) return String(query).trim().toLowerCase();
    const match = window.location.pathname.match(/^\/exam\/([^/]+)\/?$/);
    if (!match) return "";
    try {
      return decodeURIComponent(match[1]).trim().toLowerCase();
    } catch (err) {
      return match[1].trim().toLowerCase();
    }
  }

  const detailRoot = document.querySelector("[data-exam-detail]");
  const detailMode = Boolean(detailRoot);
  const detailSlug = detailMode ? detailSlugFromLocation() : "";

  const attemptsEl = document.querySelector("[data-exam-attempts]");
  const attemptsCountEl = document.querySelector("[data-exam-attempt-count]");
  const attemptsMetaEl = document.querySelector("[data-exam-attempt-meta]");
  const listEl = document.querySelector("[data-exam-list]");
  const countEl = document.querySelector("[data-exam-count]");
  const metaEl = document.querySelector("[data-exam-meta]");

  const state = {
    exams: [],
    enrollments: [],
    catalogLoaded: false,
    catalogError: "",
    reportRetentionDays: 7,
    receiptRetentionDays: 3,
    flagDrafts: {},
    flagFeedback: {},
    reportFiles: {},
    pollTimer: 0,
    ticker: 0,
  };

  const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
  const MAX_REPORT_BYTES = 20 * 1024 * 1024;

  /* ---------------------------------------------------------------- helpers */

  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "form-msg" + (text ? " show" : "") + (kind ? " " + kind : "");
  }

  function durationLabel(minutes) {
    const total = Math.max(0, Number(minutes) || 0);
    if (total < 60) return total + " min";
    const hours = Math.floor(total / 60);
    const rest = total % 60;
    return rest ? hours + "h " + rest + "m" : hours + "h";
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
    return (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "") + " MB";
  }

  function countdownText(seconds) {
    const safe = Math.max(0, Math.round(seconds));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    const pad = function (value) { return String(value).padStart(2, "0"); };
    return hours > 0 ? hours + ":" + pad(minutes) + ":" + pad(secs) : pad(minutes) + ":" + pad(secs);
  }

  function elapsedText(seconds) {
    const safe = Math.max(0, Math.round(seconds));
    if (safe < 60) return safe + "s";
    const minutes = Math.floor(safe / 60);
    const secs = safe % 60;
    return minutes + "m " + secs + "s";
  }

  function statusMeta(status) {
    const map = {
      pending: { label: "Pending review", cls: "is-pending", emoji: "pending" },
      approved: { label: "In progress", cls: "is-approved", emoji: "gear" },
      rejected: { label: "Rejected", cls: "is-rejected", emoji: "alert" },
      completed: { label: "Completed", cls: "is-completed", emoji: "clap" },
      expired: { label: "Expired", cls: "is-expired", emoji: "alert" },
    };
    return map[status] || { label: status || "Unknown", cls: "", emoji: "" };
  }

  function machineSessionState(session, now) {
    if (!session) return "idle";
    const status = String(session.status || "");
    if (status === "queued" || status === "starting" || status === "running") {
      if (session.expiresAt && Date.parse(session.expiresAt) <= now) return "expired";
      return status;
    }
    return status || "idle";
  }

  function openEnrollmentForExam(slug) {
    return state.enrollments.filter(function (en) {
      return en.examSlug === slug &&
        (en.status === "pending" || en.status === "approved" || en.status === "completed");
    })[0] || null;
  }

  function examMachinesCount(exam) {
    return Number(exam && exam.machineCount) || (exam && exam.machines ? exam.machines.length : 0);
  }

  function activeVoucherCount() {
    return state.enrollments.filter(function (en) {
      return en.status === "pending" || en.status === "approved";
    }).length;
  }

  function updateVoucherBar() {
    const value = user ? String(activeVoucherCount()) : "—";
    document.querySelectorAll("[data-exam-vouchers]").forEach(function (el) {
      el.textContent = value;
    });
    const hint = document.querySelector("[data-exam-voucher-hint]");
    if (!hint) return;
    if (!user) {
      hint.textContent = "Sign in to request, redeem and track exam vouchers.";
      return;
    }
    const n = activeVoucherCount();
    hint.textContent = n
      ? n + " active " + S.plural(n, "voucher") + " — open My attempts to continue."
      : "Redeem an exam voucher code or enroll for an exam below.";
  }

  function examPercent(solved, total) {
    const count = Number(total) || 0;
    if (!count) return 0;
    const pct = Math.round(((Number(solved) || 0) / count) * 100);
    return Math.max(0, Math.min(100, pct));
  }

  function progressRing(percent) {
    const r = 15;
    const circumference = 2 * Math.PI * r;
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    const dash = (clamped / 100) * circumference;
    return (
      '<span class="cert-ring" aria-hidden="true">' +
        '<svg viewBox="0 0 36 36" width="36" height="36">' +
          '<circle cx="18" cy="18" r="' + r + '" fill="none" stroke="currentColor" stroke-opacity="0.16" stroke-width="3"></circle>' +
          '<circle cx="18" cy="18" r="' + r + '" fill="none" stroke="currentColor" stroke-width="3" ' +
            'stroke-linecap="round" stroke-dasharray="' + dash.toFixed(2) + " " + circumference.toFixed(2) + '" ' +
            'transform="rotate(-90 18 18)"></circle>' +
        "</svg>" +
      "</span>"
    );
  }

  function examStatusPill(exam) {
    const open = openEnrollmentForExam(exam.slug);
    if (open) {
      if (open.status === "approved") {
        return open.startedAt
          ? { label: "In progress", cls: "is-approved", emoji: "gear" }
          : { label: "Ready to start", cls: "is-approved", emoji: "exam" };
      }
      if (open.status === "completed") return { label: "Completed", cls: "is-completed", emoji: "clap" };
      return { label: "Voucher pending review", cls: "is-pending", emoji: "pending" };
    }
    if (exam.prerequisitePath && !(exam.prerequisite && exam.prerequisite.completed)) {
      return { label: "Path pending", cls: "is-pending", emoji: "pending" };
    }
    return { label: "Available", cls: "is-open", emoji: "verified" };
  }

  function splitBulletLines(text) {
    return String(text || "").split(/\r?\n/).map(function (line) {
      return line.replace(/^\s*[-*•]\s*/, "").trim();
    }).filter(Boolean);
  }

  function examFeeLabel(exam) {
    return exam.pricePkr > 0 ? S.dualPrice(exam.pricePkr) : "Fee TBA";
  }

  function examsLoginPath(nextPath) {
    return "/login?next=" + encodeURIComponent(nextPath || "/exams");
  }

  function paintCountdowns() {
    document.querySelectorAll("[data-exam-countdown]").forEach(function (el) {
      const end = Date.parse(el.getAttribute("data-expires-at") || "");
      if (!end) return;
      const remaining = Math.max(0, Math.round((end - Date.now()) / 1000));
      el.textContent = countdownText(remaining);
      el.classList.toggle("is-expired", remaining <= 0);
    });
    document.querySelectorAll("[data-exam-since]").forEach(function (el) {
      const start = Date.parse(el.getAttribute("data-exam-since") || "");
      if (!start) return;
      el.textContent = elapsedText((Date.now() - start) / 1000);
    });
  }

  function startTicker() {
    if (state.ticker) return;
    state.ticker = window.setInterval(paintCountdowns, 1000);
  }

  /* ----------------------------------------------------------------- target */

  function targetCard(targetIp, expiresAt, port) {
    const openUrl = "http://" + targetIp + (port ? ":" + port : "") + "/";
    return (
      '<div class="runtime-target">' +
        '<div class="runtime-target-head">' +
          '<span class="runtime-target-label">' + S.icon("target") + "Target IP</span>" +
          (expiresAt
            ? '<span class="runtime-target-timer">' + S.icon("clock") +
                '<span data-exam-countdown data-expires-at="' + S.escape(expiresAt) + '">--:--</span></span>'
            : "") +
        "</div>" +
        '<div class="runtime-target-body">' +
          '<span class="runtime-target-ip">' + S.escape(targetIp) + "</span>" +
          '<div class="runtime-target-actions">' +
            '<a class="runtime-open" href="' + S.escape(openUrl) + '" target="_blank" rel="noopener noreferrer" ' +
              'title="Open ' + S.escape(openUrl) + ' in a new tab">' +
              S.icon("external") + "<span>Open target</span></a>" +
            '<button class="runtime-copy" type="button" data-exam-copy-target="' + S.escape(targetIp) +
              '" aria-label="Copy target IP ' + S.escape(targetIp) + '">' +
              S.icon("copy") + "<span>Copy</span></button>" +
          "</div>" +
        "</div>" +
      "</div>"
    );
  }

  function vpnStrip() {
    return (
      '<div class="exam-vpn">' +
        '<div class="exam-vpn-copy">' +
          '<span class="exam-vpn-title">' + S.icon("shield") + "Skeler VPN</span>" +
        "</div>" +
        '<div class="exam-vpn-actions">' +
          '<button class="btn btn-sm" type="button" data-exam-vpn="udp">' + S.icon("download") + "UDP profile</button>" +
          '<button class="btn btn-sm" type="button" data-exam-vpn="tcp">' + S.icon("download") + "TCP profile</button>" +
        "</div>" +
      "</div>"
    );
  }

  /* --------------------------------------------------------------- machines */

  function renderMachineCard(en, machine, index, liveEnrollment, now, readyToStart) {
    const session = machine.session || null;
    const st = machineSessionState(session, now);
    const labelMap = {
      idle: "Not started",
      queued: "Queued",
      starting: "Provisioning",
      running: "Running",
      failed: "Failed",
      expired: "Expired",
      stopped: "Stopped",
    };
    const canStart = liveEnrollment && (st === "idle" || st === "failed" || st === "expired" || st === "stopped");
    const canStop = st === "queued" || st === "starting" || st === "running";
    let stateHtml = "";
    let actions = "";

    if (canStart) {
      actions +=
        '<button class="btn btn-primary btn-sm" type="button" data-exam-start-machine data-enroll="' +
          S.escape(en.id) + '" data-machine="' + S.escape(machine.id) + '">' +
          (st === "idle" ? "Start machine" : "Start again") + "</button>";
    }
    if (canStop) {
      actions +=
        '<button class="btn btn-danger btn-sm" type="button" data-exam-stop-machine data-enroll="' +
          S.escape(en.id) + '" data-machine="' + S.escape(machine.id) + '">' +
          "Stop machine</button>";
    }

    if (st === "queued") {
      const pos = session && session.queuePosition ? " Position " + S.escape(String(session.queuePosition)) + "." : "";
      stateHtml = '<p class="exam-machine-state">Waiting for a free lab slot.' + pos +
        " The machine starts automatically when one opens.</p>";
    } else if (st === "starting") {
      stateHtml =
        '<p class="exam-machine-state">Provisioning your machine…</p>' +
        '<div class="runtime-provision">' +
          '<span class="runtime-provision-label">Booting target</span>' +
          '<span class="exam-machine-elapsed" data-exam-since="' + S.escape((session && session.createdAt) || "") + '">0s</span>' +
          '<span class="runtime-provision-bar" aria-hidden="true"><span></span></span>' +
        "</div>";
    } else if (st === "running") {
      const targetIp = session.internalIp || "";
      if (targetIp) stateHtml += targetCard(targetIp, session.expiresAt || "", machine.labSlug === "sceh-medium-web" ? "" : 8080);
    } else if (st === "failed") {
      stateHtml = '<p class="exam-machine-state is-bad">' +
        S.escape((session && session.error) || "The machine failed to start.") + "</p>";
    } else if (st === "expired") {
      stateHtml = '<p class="exam-machine-state is-bad">The session for this machine has ended.</p>';
    } else if (st === "stopped") {
      stateHtml = '<p class="exam-machine-state">This machine was stopped.</p>';
    } else {
      stateHtml = '<p class="exam-machine-state">' +
        (readyToStart
          ? "Provisions when you start the exam."
          : "Not started yet. Start it to provision the target.") + "</p>";
    }

    const title = machine.title || machine.labTitle || machine.labSlug;
    return (
      '<article class="exam-machine" data-exam-machine="' + S.escape(machine.id) + '">' +
        '<header class="exam-machine-head">' +
          '<div class="exam-machine-id">' +
            '<span class="exam-machine-n">M' + (index + 1) + "</span>" +
            '<div class="exam-machine-copy">' +
              "<strong>" + S.escape(title) + "</strong>" +
            "</div>" +
          "</div>" +
          '<span class="exam-machine-status is-' + S.escape(st) + '">' + S.escape(labelMap[st] || st) + "</span>" +
        "</header>" +
        stateHtml +
        (actions ? '<div class="exam-machine-actions">' + actions + "</div>" : "") +
      "</article>"
    );
  }

  /* --------------------------------------------------------- flags / report */

  function renderFlagsPanel(en, sub) {
    if (sub && sub.flagsAccepted) {
      return (
        '<div class="exam-panel exam-flags-panel is-done">' +
          '<div class="exam-panel-head">' +
            '<div><span class="eyebrow">Flags</span><h4>All flags accepted</h4></div>' +
            '<span class="chip good">' + S.icon("check") + S.escape(String(sub.flagsTotal)) + " / " + S.escape(String(sub.flagsTotal)) + "</span>" +
          "</div>" +
          '<p class="exam-panel-note">' + S.escape(String(sub.flagsMatched)) + " of " + S.escape(String(sub.flagsTotal)) +
            " flags matched" + (sub.flagsSubmittedAt ? " on " + S.escape(S.shortDateTime(sub.flagsSubmittedAt)) : "") + ".</p>" +
        "</div>"
      );
    }
    const draft = state.flagDrafts[en.id] || "";
    const feedback = state.flagFeedback[en.id];
    const progress = sub && sub.flagsSubmitted
      ? '<span class="exam-flags-progress">Last try: ' + S.escape(String(sub.flagsMatched)) + " / " +
          S.escape(String(sub.flagsTotal)) + " matched</span>"
      : '<span class="exam-flags-progress">Not submitted yet</span>';
    const msgHtml = feedback
      ? '<span class="form-msg show ' + S.escape(feedback.kind || "") + '" data-exam-flags-msg role="status">' +
          S.escape(feedback.text) + "</span>"
      : '<span class="form-msg" data-exam-flags-msg role="status"></span>';
    return (
      '<form class="exam-panel exam-flags-panel" data-exam-flags-form data-enroll="' + S.escape(en.id) + '" novalidate>' +
        '<div class="exam-panel-head">' +
          '<div><span class="eyebrow">Flags</span><h4>Submit all flags in one field</h4></div>' + progress +
        "</div>" +
        '<p class="exam-panel-note">One flag per line or separated by spaces. ' +
          "Every machine must be running and every flag must match.</p>" +
        '<textarea class="exam-flags-input" name="flags" rows="4" maxlength="8000" spellcheck="false" autocomplete="off" ' +
          'placeholder="flag{...}&#10;flag{...}" data-exam-flags-input data-enroll="' + S.escape(en.id) + '">' + S.escape(draft) + "</textarea>" +
        '<div class="exam-panel-actions">' +
          msgHtml +
          '<button class="btn btn-primary" type="submit" data-exam-flags-submit>' + S.icon("flag") + "Submit flags</button>" +
        "</div>" +
      "</form>"
    );
  }

  function reportBriefHTML(exam) {
    if (!exam) return "";
    const url = exam.reportTemplateUrl || "";
    const name = exam.reportTemplateName || (url ? "Report template" : "");
    if (!url) return "";
    return (
      '<div class="exam-report-brief">' +
        '<div class="exam-report-template">' +
          '<div class="exam-report-template-copy">' +
            '<span class="eyebrow">Report template</span>' +
            "<strong>" + S.escape(name || "Report template") + "</strong>" +
          "</div>" +
          '<a class="btn btn-sm" href="' + S.escape(url) + '" download>' +
            S.icon("download") + "Download template</a>" +
        "</div>" +
      "</div>"
    );
  }

  function renderReportPanel(en) {
    const pending = state.reportFiles[en.id];
    const exam = state.exams.filter(function (item) { return item.slug === en.examSlug; })[0] || null;
    const brief = reportBriefHTML(exam);
    return (
      '<form class="exam-panel exam-report-panel" data-exam-report-form data-enroll="' + S.escape(en.id) + '" novalidate>' +
        '<div class="exam-panel-head">' +
          '<div><span class="eyebrow">Report</span><h4>Upload your written report</h4></div>' +
          '<span class="exam-flags-progress">PDF or DOCX · kept ' + S.escape(String(state.reportRetentionDays)) + " days</span>" +
        "</div>" +
        '<p class="exam-panel-note">PDF or DOCX up to 20 MB. Submitting completes the exam and stops every machine. ' +
          "The file is deleted " + S.escape(String(state.reportRetentionDays)) + " days after submission.</p>" +
        brief +
        '<label class="exam-file-pick">' +
          S.icon("receipt") +
          '<span data-exam-report-picked>' +
            (pending
              ? S.escape(pending.name) + " · " + S.escape(formatBytes(pending.size))
              : "No file selected — choose a PDF or DOCX") +
          "</span>" +
          '<input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" ' +
            'data-exam-report-input data-enroll="' + S.escape(en.id) + '">' +
        "</label>" +
        '<div class="exam-panel-actions">' +
          '<span class="form-msg" data-exam-report-msg role="status"></span>' +
          '<button class="btn btn-primary" type="submit">' + S.icon("check") + "Submit report &amp; finish exam</button>" +
        "</div>" +
      "</form>"
    );
  }

  function renderCompletedPanel(en, sub) {
    let flags = "";
    if (sub) {
      flags = sub.flagsSubmittedAt
        ? '<div class="exam-done-row">' +
            '<span class="eyebrow">Flags</span>' +
            "<strong>" + S.escape(String(sub.flagsMatched)) + " / " + S.escape(String(sub.flagsTotal)) + " matched</strong>" +
            '<span class="exam-done-meta">Submitted ' + S.escape(S.shortDateTime(sub.flagsSubmittedAt)) + "</span>" +
          "</div>"
        : '<div class="exam-done-row">' +
            '<span class="eyebrow">Flags</span>' +
            "<strong>Not submitted</strong>" +
          "</div>";
    }
    let report = "";
    if (sub && sub.reportSubmittedAt) {
      const retention = sub.reportAvailable && sub.reportPurgeAfter
        ? "Retained until " + S.escape(S.shortDateTime(sub.reportPurgeAfter))
        : (sub.reportPurgedAt
            ? "Deleted " + S.escape(S.shortDate(sub.reportPurgedAt)) + " after the " + state.reportRetentionDays + "-day retention window"
            : "Report no longer retained");
      report =
        '<div class="exam-done-row">' +
          '<span class="eyebrow">Report</span>' +
          "<strong>" + S.escape(sub.reportFilename || "exam-report") + "</strong>" +
          '<span class="exam-done-meta">' + S.escape(formatBytes(sub.reportSizeBytes || 0)) +
            " · Uploaded " + S.escape(S.shortDateTime(sub.reportSubmittedAt)) + " · " + retention + "</span>" +
          (sub.reportAvailable
            ? '<button class="btn btn-sm" type="button" data-exam-report-download data-enroll="' + S.escape(en.id) +
                '" data-filename="' + S.escape(sub.reportFilename || "exam-report") + '">' +
                S.icon("download") + "Download</button>"
            : "") +
        "</div>";
    }
    if (!flags && !report) return "";
    return '<div class="exam-panel exam-done-panel">' + flags + report + "</div>";
  }

  /* --------------------------------------------------------------- attempts */

  function renderStartPanel(en) {
    const machines = en.machines || [];
    return (
      '<div class="exam-panel exam-start-panel">' +
        '<div class="exam-panel-head">' +
          '<div><span class="eyebrow">Ready when you are</span><h4>Start the exam</h4></div>' +
        "</div>" +
        '<p class="exam-panel-note">Starting begins the ' + S.escape(durationLabel(en.durationMinutes)) +
          " clock and provisions " + S.escape(String(machines.length)) + " " +
          S.plural(machines.length, "machine") + " over Skeler VPN. Start only when you are ready to work.</p>" +
        '<div class="exam-panel-actions">' +
          '<button class="btn btn-primary" type="button" data-exam-start-enroll="' + S.escape(en.id) + '">' +
            S.icon("clock") + "Start exam</button>" +
        "</div>" +
      "</div>"
    );
  }

  function renderAttempt(en) {
    const now = Date.now();
    const started = Boolean(en.startedAt);
    const readyToStart = en.status === "approved" && !started;
    const tag = readyToStart ? { label: "Ready to start", cls: "is-approved", emoji: "exam" } : statusMeta(en.status);
    const expires = en.expiresAt ? Date.parse(en.expiresAt) : 0;
    const liveEnrollment = en.status === "approved" && started && expires > now;
    const machines = en.machines || [];
    const sub = en.submission || null;
    const isVoucher = en.paymentMethod === "voucher";
    const reference = en.paymentReference
      ? (isVoucher ? " Code " : " Reference ") + "<code>" + S.escape(en.paymentReference) + "</code>."
      : "";

    let note = "";
    if (en.status === "pending") {
      note = '<p class="exam-attempt-note">Receipt received ' + S.escape(S.timeAgo(en.receiptUploadedAt)) +
        ". An operator verifies the payment manually. Once approved, you start the exam when you are ready." + reference + "</p>";
    } else if (en.status === "rejected") {
      note = '<p class="exam-attempt-note is-bad">' + S.escape(en.reviewNote || "The payment could not be verified.") + "</p>";
    } else if (en.status === "approved") {
      note = (readyToStart || liveEnrollment)
        ? ""
        : '<p class="exam-attempt-note is-bad">The time window for this attempt has ended.</p>';
    } else if (en.status === "expired") {
      note = '<p class="exam-attempt-note is-bad">The exam time window ended' +
        (en.expiresAt ? " on " + S.escape(S.shortDateTime(en.expiresAt)) : "") +
        " before the attempt was completed.</p>";
    } else if (en.status === "completed") {
      note = '<p class="exam-attempt-note is-ok">Exam completed' +
        (en.completedAt ? " on " + S.escape(S.shortDateTime(en.completedAt)) : "") +
        ". The report was received.</p>";
    }

    const facts = [
      ["Time frame", S.escape(durationLabel(en.durationMinutes))],
      ["Machines", S.escape(String(machines.length))],
    ];
    if (en.startedAt) facts.push(["Started", S.escape(S.shortDateTime(en.startedAt))]);
    if (en.expiresAt) {
      const countdown = liveEnrollment
        ? '<span class="exam-countdown" data-exam-countdown data-expires-at="' + S.escape(en.expiresAt) + '">--:--</span>'
        : "";
      facts.push(["Deadline", countdown + (countdown ? " · " : "") + S.escape(S.shortDateTime(en.expiresAt))]);
    }
    facts.push(["Fee", isVoucher ? "Voucher redeemed" : S.escape(S.dualPrice(en.amountPkr))]);

    let body = "";
    if (en.status === "approved") {
      if (readyToStart) {
        body += machines.length
          ? renderStartPanel(en)
          : '<p class="exam-attempt-note">No machines are attached to this exam yet. Contact the operator.</p>';
      }
      if (machines.length) {
        const anyStartable = liveEnrollment && machines.some(function (machine) {
          const st = machineSessionState(machine.session, now);
          return st === "idle" || st === "failed" || st === "expired" || st === "stopped";
        });
        const anyLive = machines.some(function (machine) {
          const st = machineSessionState(machine.session, now);
          return st === "queued" || st === "starting" || st === "running";
        });
        let headActions = "";
        if (anyStartable) {
          headActions += '<button class="btn btn-sm" type="button" data-exam-start-all data-enroll="' + S.escape(en.id) + '">' +
            S.icon("server") + "Start all machines</button>";
        }
        if (anyLive) {
          headActions += '<button class="btn btn-danger btn-sm" type="button" data-exam-stop-all data-enroll="' + S.escape(en.id) + '">' +
            "Stop all machines</button>";
        }
        if (liveEnrollment) body += vpnStrip();
        body +=
          '<div class="exam-machines-head">' +
            '<span class="eyebrow">Targets</span>' +
            (headActions ? '<div class="exam-machines-actions">' + headActions + "</div>" : "") +
          "</div>" +
          '<div class="exam-machines">' +
            machines.map(function (machine, index) {
              return renderMachineCard(en, machine, index, liveEnrollment, now, readyToStart);
            }).join("") +
          "</div>";
      } else if (!readyToStart) {
        body += '<p class="exam-attempt-note">No machines are attached to this exam yet. Contact the operator.</p>';
      }
      if (liveEnrollment) {
        body += renderFlagsPanel(en, sub);
        body += renderReportPanel(en);
      }
    } else if (en.status === "completed") {
      body += renderCompletedPanel(en, sub);
    }

    return (
      '<article class="exam-attempt" id="attempt-' + S.escape(en.id) + '" data-attempt="' + S.escape(en.id) + '">' +
        '<header class="exam-attempt-head">' +
          '<div class="exam-attempt-title">' +
            '<span class="exam-attempt-slug">' + S.escape(en.examSlug) + "</span>" +
            "<h3>" + S.escape(en.examTitle) + "</h3>" +
          "</div>" +
          '<span class="proof-status ' + tag.cls + '">' + (tag.emoji ? S.emoji(tag.emoji) : "") + S.escape(tag.label) + "</span>" +
        "</header>" +
        '<div class="exam-facts">' +
          facts.map(function (fact) {
            return '<div class="exam-fact"><span>' + S.escape(fact[0]) + "</span><strong>" + fact[1] + "</strong></div>";
          }).join("") +
        "</div>" +
        note + body +
      "</article>"
    );
  }

  function updateAttemptCounts() {
    updateVoucherBar();
    if (!attemptsCountEl || !attemptsMetaEl) return;
    if (!user) {
      attemptsCountEl.textContent = "—";
      attemptsMetaEl.textContent = "Sign in required";
      return;
    }
    attemptsCountEl.textContent = state.enrollments.length;
    if (!state.enrollments.length) {
      attemptsMetaEl.textContent = "No attempts yet";
      return;
    }
    attemptsMetaEl.textContent = activeVoucherCount() + " active · " + state.enrollments.length + " total";
  }

  function renderAttempts() {
    updateAttemptCounts();
    if (!attemptsEl) return;
    if (!user) {
      attemptsEl.innerHTML = S.emptyState(
        "lock",
        "Sign in to track exam attempts",
        "Enrollments, allocated machine targets, flag submission and the report upload live on your account.",
        '<a class="btn btn-primary" href="' + S.escape(examsLoginPath("/exams")) + '">Sign in</a>'
      );
      S.icons(attemptsEl);
      return;
    }
    if (!state.enrollments.length) {
      attemptsEl.innerHTML = S.emptyState(
        "emoji:typing",
        "No exam attempts yet",
        "Get an exam voucher below and upload your payment receipt. Once an operator approves it, start the exam here whenever you are ready.",
        '<a class="btn btn-primary" href="#exam-catalog">Browse certifications</a>'
      );
      S.icons(attemptsEl);
      return;
    }
    attemptsEl.innerHTML = '<div class="exam-attempt-list">' + state.enrollments.map(renderAttempt).join("") + "</div>";
    S.icons(attemptsEl);
    paintCountdowns();
  }

  /* ---------------------------------------------------------------- catalog */

  function catalogCardArt(exam) {
    if (exam.artworkUrl) {
      return '<img src="' + S.escape(exam.artworkUrl) + '" alt="" loading="lazy">';
    }
    return '<span class="cert-mono">' + S.escape(exam.code || exam.slug) + "</span>";
  }

  function catalogProgress(exam) {
    const prereq = exam.prerequisite || null;
    if (prereq) {
      const pct = examPercent(prereq.solvedCount, prereq.labCount);
      return (
        '<a class="cert-progress' + (prereq.completed ? " is-complete" : "") + '" href="/path/' + encodeURIComponent(prereq.slug) + '">' +
          progressRing(pct) +
          '<span class="cert-progress-copy">' +
            '<span class="cert-progress-label">' + (prereq.completed ? "Path complete" : "First complete") + "</span>" +
            "<strong>" + S.escape(prereq.title) + "</strong>" +
          "</span>" +
          '<span class="cert-progress-pct">' + pct + "%</span>" +
        "</a>"
      );
    }
    if (exam.prerequisitePath) {
      return (
        '<a class="cert-progress" href="/path/' + encodeURIComponent(exam.prerequisitePath) + '">' +
          progressRing(0) +
          '<span class="cert-progress-copy">' +
            '<span class="cert-progress-label">First complete</span>' +
            "<strong>" + S.escape(exam.prerequisitePath) + "</strong>" +
          "</span>" +
          '<span class="cert-progress-pct">0%</span>' +
        "</a>"
      );
    }
    return "";
  }

  function catalogCta(exam) {
    const href = "/exam/" + encodeURIComponent(exam.slug);
    const open = openEnrollmentForExam(exam.slug);
    const prereqPending = Boolean(exam.prerequisitePath) && !(exam.prerequisite && exam.prerequisite.completed);
    if (!user) {
      return '<a class="btn btn-primary btn-sm" href="' + S.escape(examsLoginPath(href)) + '">Sign in to get voucher</a>';
    }
    if (open) {
      const label = open.status === "completed" ? "View attempt"
        : open.status === "pending" ? "Pending review · view" : "Open attempt";
      return '<a class="btn btn-sm" href="' + S.escape(href + "#exam-history") + '">' + label + "</a>";
    }
    if (prereqPending) {
      const slug = (exam.prerequisite && exam.prerequisite.slug) || exam.prerequisitePath;
      return '<a class="btn btn-sm" href="/path/' + encodeURIComponent(slug) + '">' + S.icon("route") + "Complete path</a>";
    }
    return '<button class="btn btn-primary btn-sm" type="button" data-exam-enroll-slug="' + S.escape(exam.slug) + '">Get voucher</button>';
  }

  function renderCatalogCard(exam) {
    const href = "/exam/" + encodeURIComponent(exam.slug);
    const machines = examMachinesCount(exam);
    const prereqPending = Boolean(exam.prerequisitePath) && !(exam.prerequisite && exam.prerequisite.completed);
    const desc = exam.tagline || exam.description || "";
    const code = exam.code || exam.slug;
    const progress = catalogProgress(exam);
    return (
      '<article class="cert-card' + (prereqPending ? " is-gated" : "") + '">' +
        '<a class="cert-card-art" href="' + S.escape(href) + '" tabindex="-1" aria-hidden="true">' +
          catalogCardArt(exam) +
        "</a>" +
        '<div class="cert-card-body">' +
          '<div class="cert-card-head">' +
            '<span class="eyebrow">' + S.emoji("violet") + S.escape(code) + ' <span class="slash">/</span> Certification</span>' +
            '<span class="cert-card-fee">' + S.escape(examFeeLabel(exam)) + "</span>" +
          "</div>" +
          '<h3><a href="' + S.escape(href) + '">' + S.escape(exam.title) + "</a></h3>" +
          (desc ? '<p class="cert-card-desc">' + S.escape(desc) + "</p>" : "") +
          '<div class="cert-card-meta">' +
            "<span>" + S.icon("clock") + S.escape(durationLabel(exam.durationMinutes)) + " time frame</span>" +
            "<span>" + S.icon("server") + S.escape(String(machines)) + " " + S.plural(machines, "machine") + "</span>" +
            "<span>" + S.icon("receipt") + "PDF or DOCX report</span>" +
          "</div>" +
          '<div class="cert-card-foot">' +
            (progress || '<span class="cert-card-open">Open enrollment · manual approval</span>') +
            '<div class="cert-card-actions">' +
              catalogCta(exam) +
              '<a class="cert-card-chevron" href="' + S.escape(href) + '" aria-label="Open ' + S.escape(exam.title) + '">' +
                S.icon("chevronRight") +
              "</a>" +
            "</div>" +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function renderCatalog() {
    updateVoucherBar();
    if (countEl) countEl.textContent = state.exams.length || "—";
    if (metaEl) {
      metaEl.textContent = state.exams.length
        ? state.exams.length + " " + S.plural(state.exams.length, "certification") + " open for enrollment"
        : "No certifications published";
    }
    if (!listEl) return;
    if (!state.exams.length) {
      listEl.innerHTML = S.emptyState(
        "emoji:question",
        "No certification exams are open right now",
        "Exams appear here once an operator publishes them. Check back after the next announcement.",
        ""
      );
      S.icons(listEl);
      return;
    }
    listEl.innerHTML = '<div class="cert-list">' + state.exams.map(renderCatalogCard).join("") + "</div>";
    S.icons(listEl);
  }

  /* ----------------------------------------------------------------- detail */

  function defaultDifferentiators() {
    return [
      {
        title: "One clock for every machine",
        body: "Starting the exam begins one countdown that covers every allocated machine.",
      },
      {
        title: "All flags in one field",
        body: "Collect every flag and submit them together in a single field.",
      },
      {
        title: "Written report required",
        body: "Upload a PDF or DOCX report up to 20 MB. It can be submitted at any time and completes the exam.",
      },
      {
        title: "Operator-verified payments",
        body: "A person verifies your receipt before you can start the exam.",
      },
      {
        title: "VPN-isolated targets",
        body: "Each machine is a dedicated lab target reachable over your Skeler VPN profile.",
      },
    ];
  }

  function renderDetailHistory(exam) {
    if (!user) {
      return (
        '<div class="exam-detail-empty">' +
          "<p>Sign in to request vouchers and track your " + S.escape(exam.title) + " attempts.</p>" +
          '<a class="btn btn-primary" href="' + S.escape(examsLoginPath("/exam/" + exam.slug)) + '">Sign in</a>' +
        "</div>"
      );
    }
    const mine = state.enrollments.filter(function (en) { return en.examSlug === exam.slug; });
    if (!mine.length) {
      return '<p class="exam-detail-note">No attempts yet. Request a voucher above to start the process.</p>';
    }
    return '<div class="exam-attempt-list">' + mine.map(renderAttempt).join("") + "</div>";
  }

  function detailHTML(exam) {
    const machines = exam.machines || [];
    const machineCount = examMachinesCount(exam);
    const open = openEnrollmentForExam(exam.slug);
    const prereq = exam.prerequisite || null;
    const prereqPath = exam.prerequisitePath || "";
    const prereqPending = Boolean(prereqPath) && !(prereq && prereq.completed);
    const code = exam.code || exam.slug;
    const pill = examStatusPill(exam);
    const fee = examFeeLabel(exam);
    const loginHref = examsLoginPath("/exam/" + exam.slug);
    const reportBrief = reportBriefHTML(exam);

    let primaryCta;
    if (!user) {
      primaryCta = '<a class="btn btn-primary" href="' + S.escape(loginHref) + '">' + S.icon("receipt") + "Sign in to get voucher</a>";
    } else if (open) {
      const label = open.status === "completed" ? "View completed attempt"
        : open.status === "pending" ? "Voucher pending review"
        : open.startedAt ? "Open attempt" : "Ready to start";
      const iconName = open.status === "completed" ? "badge"
        : (open.status === "pending" || !open.startedAt) ? "clock" : "terminal";
      primaryCta = '<a class="btn btn-primary" href="#exam-history">' + S.icon(iconName) + label + "</a>";
    } else if (prereqPending) {
      primaryCta = '<a class="btn btn-primary" href="/path/' + S.escape((prereq && prereq.slug) || prereqPath) + '">' +
        S.icon("route") + "Complete prerequisite path</a>";
    } else {
      primaryCta = '<button class="btn btn-primary" type="button" data-exam-enroll-slug="' + S.escape(exam.slug) + '">' +
        S.icon("receipt") + "Get voucher</button>";
    }

    const heroArt = exam.artworkUrl
      ? '<div class="cert-hero-art"><img src="' + S.escape(exam.artworkUrl) + '" alt="' + S.escape(exam.title) + ' artwork"></div>'
      : '<div class="cert-hero-art is-mono"><span class="cert-mono">' + S.escape(code) + "</span>" +
          '<span class="cert-hero-art-label">Skeler Labs certification</span></div>';

    let band = "";
    if (prereqPath) {
      if (prereq) {
        const pct = examPercent(prereq.solvedCount, prereq.labCount);
        band =
          '<div class="cert-band' + (prereq.completed ? " is-complete" : " is-pending") + '">' +
            '<div class="cert-band-state">' +
              S.icon(prereq.completed ? "check" : "clock") +
              "<span>" + (prereq.completed ? "Complete" : "Pending") + "</span>" +
            "</div>" +
            '<div class="cert-band-main">' +
              '<span class="cert-band-title">' +
                (prereq.completed
                  ? "Prerequisite path completed"
                  : "First complete the " + S.escape(prereq.title) + " path") +
              "</span>" +
              '<span class="cert-band-sub">' + S.escape(String(prereq.solvedCount)) + " of " +
                S.escape(String(prereq.labCount)) + " labs solved · " + pct + "%</span>" +
              '<span class="cert-bar" aria-hidden="true"><span style="width:' + pct + '%"></span></span>' +
            "</div>" +
            '<a class="btn btn-sm" href="/path/' + S.escape(prereq.slug) + '">' +
              (prereq.completed ? "Review path" : "Continue path") + S.icon("arrowRight") + "</a>" +
          "</div>";
      } else {
        band =
          '<div class="cert-band is-pending">' +
            '<div class="cert-band-state">' + S.icon("clock") + "<span>Pending</span></div>" +
            '<div class="cert-band-main">' +
              '<span class="cert-band-title">First complete the ' + S.escape(prereqPath) + " path</span>" +
              '<span class="cert-band-sub">Complete every lab in the prerequisite learning path before requesting a voucher.</span>' +
            "</div>" +
            '<a class="btn btn-sm" href="/path/' + S.escape(prereqPath) + '">Open path' + S.icon("arrowRight") + "</a>" +
          "</div>";
      }
    }

    const tabs =
      '<nav class="cert-tabs" aria-label="Certification sections">' +
        '<a href="#exam-overview">Overview</a>' +
        '<a href="#exam-differentiators">Key differentiators</a>' +
        '<a href="#exam-format">The exam</a>' +
        '<a href="#exam-steps">Steps</a>' +
        (reportBrief ? '<a href="#exam-report">Report</a>' : "") +
        '<a href="#exam-history">History</a>' +
      "</nav>";

    const overviewLines = String(exam.description || "").split(/\r?\n/).map(function (line) {
      return line.trim();
    }).filter(Boolean);
    const overviewHtml = overviewLines.length
      ? overviewLines.map(function (line) { return "<p>" + S.escape(line) + "</p>"; }).join("")
      : '<p class="exam-detail-note">No overview has been published for this certification yet.</p>';

    let audienceLines = splitBulletLines(exam.audience);
    if (!audienceLines.length) {
      audienceLines = [
        "Candidates ready to prove hands-on skills under a fixed time limit",
        "Students and professionals who completed the related learning path",
        "Anyone who needs a timed practical assessment recorded on their Skeler Labs account",
      ];
    }
    const audienceHtml = '<ul class="cert-check-list">' + audienceLines.map(function (line) {
      return "<li>" + S.icon("check") + "<span>" + S.escape(line) + "</span></li>";
    }).join("") + "</ul>";

    const diffs = (Array.isArray(exam.differentiators) && exam.differentiators.length)
      ? exam.differentiators
      : defaultDifferentiators();
    const diffHtml = '<div class="cert-diffs">' + diffs.map(function (item, index) {
      return (
        '<details class="cert-diff"' + (index === 0 ? " open" : "") + ">" +
          "<summary>" + S.escape(item.title) + S.icon("chevronDown") + "</summary>" +
          "<p>" + S.escape(item.body) + "</p>" +
        "</details>"
      );
    }).join("") + "</div>";

    const machineHtml = machines.length
      ? '<ol class="cert-machine-list">' + machines.map(function (machine, index) {
          const title = machine.title || machine.labTitle || machine.labSlug;
          return (
            "<li>" +
              '<span class="exam-machine-n">M' + (index + 1) + "</span>" +
              '<div class="cert-machine-copy">' +
                "<strong>" + S.escape(title) + "</strong>" +
                (machine.description ? "<span>" + S.escape(machine.description) + "</span>" : "") +
                '<span class="exam-machine-sub">' + S.escape(machine.labSlug) + "</span>" +
              "</div>" +
            "</li>"
          );
        }).join("") + "</ol>"
      : '<p class="exam-detail-note">Machines are attached by an operator before approval. You will see the exact targets and flags in My attempts once your voucher is approved.</p>';

    const steps = [
      ["Get the voucher", "Request a voucher and upload your payment receipt."],
      ["Start the exam", "Once an operator approves your voucher, start the exam when you are ready. The " + durationLabel(exam.durationMinutes) + " clock and your machines begin then."],
      ["Submit flags", "Paste every machine's flag into the single flags field."],
      ["Upload the report", "Attach your PDF or DOCX report whenever you're ready. It completes the exam."],
    ];
    const stepsHtml = '<ol class="cert-steps">' + steps.map(function (step, index) {
      return (
        "<li>" +
          '<span class="cert-step-n">' + String(index + 1).padStart(2, "0") + "</span>" +
          "<div><strong>" + S.escape(step[0]) + "</strong><p>" + S.escape(step[1]) + "</p></div>" +
        "</li>"
      );
    }).join("") + "</ol>";

    const facts = [
      ["Time", durationLabel(exam.durationMinutes)],
      ["Format", "Online · Skeler VPN"],
      ["Language", "English"],
      ["Registration", "Manual approval"],
      ["Fee", fee],
      ["Machines", machineCount + " " + S.plural(machineCount, "machine")],
    ];
    if (exam.reportTemplateName) facts.push(["Template", exam.reportTemplateName]);
    facts.push(["Report", "PDF or DOCX · " + String(state.reportRetentionDays) + "-day retention"]);
    const factsHtml =
      '<aside class="cert-facts" aria-label="Certification facts">' +
        '<div class="cert-facts-card">' +
          '<span class="eyebrow">Certification facts</span>' +
          '<dl class="cert-facts-list">' +
            facts.map(function (fact) {
              return "<div><dt>" + S.escape(fact[0]) + "</dt><dd>" + S.escape(fact[1]) + "</dd></div>";
            }).join("") +
          "</dl>" +
          '<div class="cert-facts-voucher">' +
            "<div>" +
              '<span class="eyebrow">Vouchers owned</span>' +
              "<strong>" + S.icon("receipt") + '<span data-exam-vouchers>' +
                (user ? String(activeVoucherCount()) : "—") + "</span></strong>" +
            "</div>" +
            '<button class="cert-voucher-add" type="button" data-exam-voucher-add ' +
              'aria-label="Get an exam voucher" title="Get an exam voucher">+</button>' +
          "</div>" +
          '<div class="cert-facts-cta">' + primaryCta + "</div>" +
          '<div class="cert-facts-cta"><button class="btn btn-ghost btn-sm" type="button" data-exam-redeem-code>' +
            S.icon("receipt") + "Redeem a voucher code</button></div>" +
        "</div>" +
      "</aside>";

    return (
      '<header class="cert-hero">' +
        '<div class="cert-hero-copy">' +
          '<div class="cert-hero-tags">' +
            '<span class="proof-status ' + S.escape(pill.cls) + '">' + (pill.emoji ? S.emoji(pill.emoji) : "") + S.escape(pill.label) + "</span>" +
            '<span class="eyebrow">' + S.emoji("violet") + S.escape(code) + ' <span class="slash">/</span> Certification</span>' +
          "</div>" +
          "<h1>" + S.escape(exam.title) + "</h1>" +
          (exam.tagline ? '<p class="cert-hero-lead">' + S.escape(exam.tagline) + "</p>" : "") +
          '<div class="cert-hero-actions">' + primaryCta +
            '<a class="btn btn-ghost" href="/exams">All certifications</a>' +
          "</div>" +
        "</div>" +
        heroArt +
      "</header>" +
      '<div class="cert-detail-grid">' +
        '<div class="cert-detail-main">' +
          band + tabs +
          '<section class="cert-section" id="exam-overview">' +
            '<span class="eyebrow">Overview</span>' +
            '<h2>About this certification</h2>' +
            '<div class="cert-prose">' + overviewHtml + "</div>" +
            '<div class="cert-audience">' +
              "<h3>Who is this for:</h3>" +
              audienceHtml +
            "</div>" +
          "</section>" +
          '<section class="cert-section" id="exam-differentiators">' +
            '<span class="eyebrow">Key differentiators</span>' +
            "<h2>What sets this exam apart</h2>" +
            diffHtml +
          "</section>" +
          '<section class="cert-section" id="exam-format">' +
            '<span class="eyebrow">The exam</span>' +
            "<h2>Machines &amp; format</h2>" +
            '<p class="cert-section-lead">Online, timed and practical: every machine is a real target on the Skeler VPN network, all governed by one clock and one flag submission.</p>' +
            machineHtml +
          "</section>" +
          '<section class="cert-section" id="exam-steps">' +
            '<span class="eyebrow">Steps</span>' +
            "<h2>How the exam runs</h2>" +
            stepsHtml +
          "</section>" +
          (reportBrief
            ? '<section class="cert-section" id="exam-report">' +
                '<span class="eyebrow">Report</span>' +
                "<h2>Report template</h2>" +
                reportBrief +
              "</section>"
            : "") +
          '<section class="cert-section" id="exam-history">' +
            '<span class="eyebrow">History</span>' +
            "<h2>Your attempts</h2>" +
            renderDetailHistory(exam) +
          "</section>" +
        "</div>" +
        factsHtml +
      "</div>"
    );
  }

  function renderDetail() {
    if (!detailRoot) return;
    updateVoucherBar();
    updateAttemptCounts();
    if (!state.catalogLoaded) {
      if (state.catalogError) {
        detailRoot.innerHTML = S.emptyState(
          "server",
          "Could not load this certification",
          state.catalogError,
          '<button class="btn btn-primary" type="button" data-exam-retry>Try again</button>'
        );
        S.icons(detailRoot);
      }
      return;
    }
    const exam = state.exams.filter(function (item) { return item.slug === detailSlug; })[0] || null;
    if (!exam) {
      document.title = "Certification not found · Skeler Labs";
      detailRoot.innerHTML = S.emptyState(
        "badge",
        "Certification not found",
        "This exam is not published or the link is incorrect.",
        '<a class="btn btn-primary" href="/exams">Browse certifications</a>'
      );
      S.icons(detailRoot);
      return;
    }
    document.title = exam.title + " · Skeler Labs";
    detailRoot.innerHTML = detailHTML(exam);
    S.icons(detailRoot);
    paintCountdowns();
  }

  /* --------------------------------------------------------- enroll dialog */

  function openEnrollDialog(slug) {
    const exam = state.exams.filter(function (item) { return item.slug === slug; })[0];
    if (!exam) return;
    if (!user) {
      window.location.href = S.loginPath ? S.loginPath() : examsLoginPath(detailMode ? "/exam/" + slug : "/exams");
      return;
    }
    if (!(exam.pricePkr > 0)) {
      S.toast("The voucher fee for this certification has not been announced yet.", "warn");
      return;
    }
    const prereqPending = Boolean(exam.prerequisitePath) && !(exam.prerequisite && exam.prerequisite.completed);
    if (prereqPending) {
      S.toast("Complete the " + ((exam.prerequisite && exam.prerequisite.title) || exam.prerequisitePath) +
        " path before requesting a voucher.", "warn");
      return;
    }
    const plan = S.planBySlug("pro") || {};
    const qr = plan.paymentQr || "/assets/img/payment-qr.webp";
    const till = plan.paymentTill || "860008826";
    const payNote = plan.paymentNote || "Scan the QR or pay to the till ID, then upload the receipt screenshot for verification.";
    const verified = Boolean(user.emailVerifiedAt);
    const machines = examMachinesCount(exam);
    const fee = S.dualPrice(exam.pricePkr);
    const feeUsd = S.usdPrice(exam.pricePkr);
    const feePkr = S.pkrPrice(exam.pricePkr);

    const html =
      '<div class="modal-head">' +
        '<div><div class="eyebrow">Voucher <span class="slash">/</span> ' + S.escape(exam.title) + "</div>" +
          "<h3>Get exam voucher</h3></div>" +
        '<button class="icon-btn" type="button" data-exam-dialog-close aria-label="Close">' + S.icon("x") + "</button>" +
      "</div>" +
      '<p class="modal-lead">' + S.escape(exam.tagline || "Pay the exam fee, attach the receipt and wait for manual approval.") + "</p>" +
      '<div class="exam-enroll-grid">' +
        '<div class="exam-pay">' +
          '<div class="exam-pay-head"><span class="eyebrow">Voucher fee</span><strong class="exam-pay-amount">' +
            S.escape(feeUsd) + "<small>" + S.escape(feePkr) + "</small></strong></div>" +
          '<img class="exam-pay-qr" src="' + S.escape(qr) + '" alt="Payment QR code" loading="lazy">' +
          '<div class="exam-pay-till">' +
            "<span>PKR till ID</span>" +
            "<code>" + S.escape(till) + "</code>" +
            '<button class="btn btn-sm btn-ghost" type="button" data-exam-copy-till="' + S.escape(till) + '">' + S.icon("copy") + "Copy</button>" +
          "</div>" +
          '<div class="exam-pay-bank">' +
            "<span>Or send USD by bank transfer</span>" +
            S.bankTransferHTML() +
          "</div>" +
          '<p class="form-hint">' + S.escape(payNote) + "</p>" +
          '<ul class="exam-pay-facts">' +
            "<li>Time frame: <strong>" + S.escape(durationLabel(exam.durationMinutes)) + "</strong> — starts when you start the exam.</li>" +
            "<li>Machines allocated: <strong>" + S.escape(String(machines)) + "</strong> — provisioned when you start the exam.</li>" +
            "<li>Submit flags in a single field and upload your PDF or DOCX report.</li>" +
            "<li>Receipt screenshots are deleted after " + S.escape(String(state.receiptRetentionDays)) + " business days.</li>" +
          "</ul>" +
        "</div>" +
        '<form class="proof-form exam-enroll-form" data-exam-enroll-form novalidate>' +
          (verified ? "" :
            '<div class="exam-notice">' + S.emoji("alert") +
              '<span>Verify your email address before enrolling. Use the <strong>Verify email</strong> button in the top bar, or <a href="/account#email-verification">Account → Email verification</a>.</span></div>') +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Paid with</span>' +
              '<select name="method">' +
                '<option value="qr">QR scan (PKR)</option>' +
                '<option value="till">Till / counter (PKR)</option>' +
                '<option value="transfer">Bank transfer (USD)</option>' +
                '<option value="other">Other</option>' +
              "</select></label>" +
            '<label class="field"><span class="field-label">Reference <span class="field-opt">optional</span></span>' +
              '<input type="text" name="reference" maxlength="120" placeholder="Transaction ID" autocomplete="off" spellcheck="false"></label>' +
          "</div>" +
          '<label class="field"><span class="field-label">Receipt screenshot</span>' +
            '<input type="file" name="screenshot" accept="image/png,image/jpeg,image/webp" required data-exam-receipt-file>' +
            '<span class="field-help">PNG, JPEG or WebP · up to 5 MB · deleted after ' + S.escape(String(state.receiptRetentionDays)) + " business days.</span>" +
          "</label>" +
          '<div class="proof-preview" data-exam-receipt-preview hidden>' +
            '<img alt="Selected payment receipt preview" data-exam-receipt-preview-img>' +
            '<button class="btn btn-sm btn-ghost" type="button" data-exam-receipt-clear>Remove</button>' +
          "</div>" +
          '<label class="field"><span class="field-label">Note <span class="field-opt">optional</span></span>' +
            '<textarea name="note" rows="2" maxlength="500" placeholder="Anything the reviewer should know"></textarea></label>' +
          '<div class="proof-submit-row">' +
            '<span class="proof-amount">' + S.escape(fee) + "</span>" +
            '<button class="btn btn-primary" type="submit" data-exam-enroll-submit' + (verified ? "" : " disabled") + ">" +
              S.icon("receipt") + "Submit voucher request</button>" +
          "</div>" +
          '<div class="form-msg" data-exam-enroll-msg role="status"></div>' +
        "</form>" +
      "</div>";

    let previewUrl = "";
    const dialog = S.openDialog(html, {
      wide: true,
      onClose: function () {
        if (previewUrl) {
          URL.revokeObjectURL(previewUrl);
          previewUrl = "";
        }
      },
    });
    const card = dialog.card;
    S.wireBankCopy(card);
    const form = card.querySelector("[data-exam-enroll-form]");
    const fileInput = card.querySelector("[data-exam-receipt-file]");
    const preview = card.querySelector("[data-exam-receipt-preview]");
    const previewImg = card.querySelector("[data-exam-receipt-preview-img]");
    const clearBtn = card.querySelector("[data-exam-receipt-clear]");
    const msg = card.querySelector("[data-exam-enroll-msg]");
    const submitBtn = card.querySelector("[data-exam-enroll-submit]");
    const tillBtn = card.querySelector("[data-exam-copy-till]");
    const closeBtn = card.querySelector("[data-exam-dialog-close]");

    function clearReceipt() {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        previewUrl = "";
      }
      if (previewImg) previewImg.removeAttribute("src");
      if (preview) preview.hidden = true;
      if (fileInput) fileInput.value = "";
    }

    if (closeBtn) closeBtn.addEventListener("click", function () { dialog.close(); });
    if (tillBtn) {
      tillBtn.addEventListener("click", function () {
        S.copyText(till).then(function () {
          S.toast("Till ID copied.", "ok");
          tillBtn.classList.add("is-copied");
          window.setTimeout(function () {
            if (tillBtn.isConnected) tillBtn.classList.remove("is-copied");
          }, 1400);
        }).catch(function () {
          S.toast("Could not copy the till ID.", "warn");
        });
      });
    }
    if (clearBtn) clearBtn.addEventListener("click", clearReceipt);
    if (fileInput) {
      fileInput.addEventListener("change", function () {
        const file = fileInput.files && fileInput.files[0];
        if (!file) {
          clearReceipt();
          return;
        }
        if (file.size > MAX_RECEIPT_BYTES) {
          setMsg(msg, "That file is larger than 5 MB. Compress the screenshot and try again.", "bad");
          clearReceipt();
          return;
        }
        if (["image/png", "image/jpeg", "image/webp"].indexOf(file.type) === -1) {
          setMsg(msg, "Receipts must be a PNG, JPEG or WebP image.", "bad");
          clearReceipt();
          return;
        }
        setMsg(msg, "", "");
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = URL.createObjectURL(file);
        if (previewImg) previewImg.src = previewUrl;
        if (preview) preview.hidden = false;
      });
    }

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const file = fileInput ? fileInput.files && fileInput.files[0] : null;
      if (!file) {
        setMsg(msg, "Attach the payment screenshot before submitting.", "bad");
        if (fileInput) fileInput.focus();
        return;
      }
      const body = new FormData();
      body.append("method", form.querySelector('[name="method"]').value);
      body.append("reference", (form.querySelector('[name="reference"]').value || "").trim());
      body.append("note", (form.querySelector('[name="note"]').value || "").trim());
      body.append("screenshot", file);

      const original = submitBtn.innerHTML;
      submitBtn.disabled = true;
      submitBtn.textContent = "Uploading…";
      setMsg(msg, "", "");
      try {
        const data = await S.api("/api/exams/" + encodeURIComponent(slug) + "/enroll", {
          method: "POST",
          body: body,
        });
        dialog.close();
        S.toast((data && data.message) || "Voucher request submitted for review.", "ok");
        await loadEnrollments({ force: true });
        if (!detailMode) {
          const target = document.getElementById("exam-attempts");
          if (target && target.scrollIntoView) {
            target.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
      } catch (err) {
        if (err && err.code === "email_unverified") {
          try {
            const me = await S.api("/api/auth/me");
            if (me && me.user) {
              user = me.user;
              S.updateUser(user);
            }
          } catch (_) { /* keep the cached user */ }
          dialog.close();
          openEnrollDialog(slug);
          return;
        }
        setMsg(msg, (err && err.message) || "The receipt could not be uploaded. Try again.", "bad");
        submitBtn.disabled = false;
        submitBtn.innerHTML = original;
        S.icons(submitBtn);
      }
    });
  }

  /* ---------------------------------------------------------- redeem dialog */

  function openRedeemDialog() {
    if (!user) {
      window.location.href = S.loginPath ? S.loginPath() : examsLoginPath(detailMode ? "/exam/" + detailSlug : "/exams");
      return;
    }
    const verified = Boolean(user.emailVerifiedAt);
    const html =
      '<div class="modal-head">' +
        '<div><div class="eyebrow">Access code</div><h3>Redeem an exam voucher</h3></div>' +
        '<button class="icon-btn" type="button" data-exam-redeem-close aria-label="Close">' + S.icon("x") + "</button>" +
      "</div>" +
      '<p class="modal-lead">Paste the exam voucher code you were issued. Redeeming it adds an approved attempt — the exam clock and machines start only when you start the exam.</p>' +
      '<form class="proof-form" data-exam-redeem-form novalidate>' +
        (verified ? "" :
          '<div class="exam-notice">' + S.emoji("alert") +
            '<span>Verify your email address before redeeming a voucher. Use the <strong>Verify email</strong> button in the top bar, or <a href="/account#email-verification">Account → Email verification</a>.</span></div>') +
        '<label class="field"><span class="field-label">Voucher code</span>' +
          '<input type="text" name="code" maxlength="40" placeholder="EXAM-XXXX-XXXX" autocomplete="off" autocapitalize="characters" spellcheck="false" data-exam-redeem-input>' +
          '<span class="field-help">Codes look like EXAM-XXXX-XXXX. Each account can redeem a code once.</span>' +
        "</label>" +
        '<div class="proof-submit-row">' +
          '<button class="btn btn-primary" type="submit" data-exam-redeem-submit' + (verified ? "" : " disabled") + ">" +
            S.icon("receipt") + "Redeem code</button>" +
        "</div>" +
        '<div class="form-msg" data-exam-redeem-msg role="status"></div>' +
      "</form>";

    const dialog = S.openDialog(html);
    const card = dialog.card;
    S.icons(card);
    const form = card.querySelector("[data-exam-redeem-form]");
    const input = card.querySelector("[data-exam-redeem-input]");
    const msg = card.querySelector("[data-exam-redeem-msg]");
    const submitBtn = card.querySelector("[data-exam-redeem-submit]");
    const closeBtn = card.querySelector("[data-exam-redeem-close]");

    if (closeBtn) closeBtn.addEventListener("click", function () { dialog.close(); });
    if (input) {
      input.addEventListener("input", function () {
        const upper = input.value.toUpperCase();
        if (upper !== input.value) input.value = upper;
      });
      window.setTimeout(function () { if (input.isConnected) input.focus(); }, 30);
    }

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const code = (input ? input.value : "").trim().toUpperCase();
      if (!code) {
        setMsg(msg, "Enter your exam voucher code.", "bad");
        if (input) input.focus();
        return;
      }
      const original = submitBtn.innerHTML;
      submitBtn.disabled = true;
      submitBtn.textContent = "Redeeming…";
      setMsg(msg, "", "");
      try {
        const data = await S.api("/api/exams/voucher", {
          method: "POST",
          body: JSON.stringify({ code: code }),
        });
        dialog.close();
        S.toast((data && data.message) || "Exam voucher redeemed. Start the exam when you are ready.", "ok");
        const redeemedSlug = data && data.enrollment && data.enrollment.examSlug;
        await loadEnrollments({ force: true });
        if (detailMode && redeemedSlug && redeemedSlug !== detailSlug) {
          window.location.href = "/exam/" + encodeURIComponent(redeemedSlug) + "#exam-history";
          return;
        }
        const target = document.getElementById(detailMode ? "exam-history" : "exam-attempts");
        if (target && target.scrollIntoView) {
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      } catch (err) {
        if (err && err.code === "email_unverified") {
          try {
            const me = await S.api("/api/auth/me");
            if (me && me.user) {
              user = me.user;
              S.updateUser(user);
            }
          } catch (_) { /* keep the cached user */ }
          dialog.close();
          openRedeemDialog();
          return;
        }
        setMsg(msg, (err && err.message) || "Could not redeem the voucher code.", "bad");
        submitBtn.disabled = false;
        submitBtn.innerHTML = original;
        S.icons(submitBtn);
      }
    });
  }

  /* -------------------------------------------------------------- machines */

  async function startMachine(enrollmentId, machineId, button) {
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span>Starting…';
    }
    try {
      await S.api("/api/exams/enrollments/" + encodeURIComponent(enrollmentId) +
        "/machines/" + encodeURIComponent(machineId) + "/start", { method: "POST" });
      S.toast("Machine reserved. Provisioning started.", "ok");
      await loadEnrollments({ force: true });
    } catch (err) {
      const message = (err && err.message) || "Could not start the machine.";
      S.toast(message, "warn");
      if (err && (err.code === "exam_expired" || err.code === "exam_completed" ||
          err.code === "exam_not_approved" || err.code === "exam_not_started" ||
          err.code === "lab_hosting_unavailable" ||
          err.code === "paid_pool_budget_reached" || err.code === "vpn_hub_unavailable")) {
        await loadEnrollments({ force: true });
      } else if (button) {
        button.disabled = false;
        button.innerHTML = "Start again";
      }
    } finally {
      schedulePoll();
    }
  }

  async function startAllMachines(enrollmentId, button) {
    const en = state.enrollments.filter(function (item) { return item.id === enrollmentId; })[0];
    if (!en) return;
    const now = Date.now();
    const pending = (en.machines || []).filter(function (machine) {
      const st = machineSessionState(machine.session, now);
      return st === "idle" || st === "failed" || st === "expired" || st === "stopped";
    });
    if (!pending.length) {
      S.toast("Every machine is already starting or running.", "ok");
      return;
    }
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span>Starting ' + pending.length + "…";
    }
    let failures = 0;
    for (let i = 0; i < pending.length; i++) {
      try {
        await S.api("/api/exams/enrollments/" + encodeURIComponent(enrollmentId) +
          "/machines/" + encodeURIComponent(pending[i].id) + "/start", { method: "POST" });
      } catch (err) {
        failures++;
        S.toast((err && err.message) || "Could not start a machine.", "warn");
        if (err && (err.code === "exam_expired" || err.code === "exam_completed" ||
            err.code === "exam_not_approved" || err.code === "exam_not_started")) break;
      }
    }
    if (!failures) {
      S.toast(pending.length + " " + S.plural(pending.length, "machine") + " reserved. Provisioning started.", "ok");
    }
    await loadEnrollments({ force: true });
    schedulePoll();
  }

  async function startExamEnrollment(enrollmentId, button) {
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span>Starting exam…';
    }
    try {
      const data = await S.api("/api/exams/enrollments/" + encodeURIComponent(enrollmentId) + "/start", {
        method: "POST",
      });
      S.toast((data && data.message) || "Exam started. The clock is running.", "ok");
      await loadEnrollments({ force: true });
    } catch (err) {
      const message = (err && err.message) || "Could not start the exam.";
      S.toast(message, "warn");
      if (err && (err.code === "exam_expired" || err.code === "exam_completed" ||
          err.code === "exam_not_approved" || err.code === "lab_hosting_unavailable" ||
          err.code === "paid_pool_budget_reached" || err.code === "vpn_hub_unavailable" ||
          err.code === "lab_not_runnable" || err.code === "no_machines")) {
        await loadEnrollments({ force: true });
      } else if (button) {
        button.disabled = false;
        button.innerHTML = S.icon("clock") + "Start exam";
      }
    } finally {
      schedulePoll();
    }
  }

  function armStopButton(button, confirmLabel, onConfirm) {
    if (button.getAttribute("data-stop-armed") === "1") {
      if (button._stopArmTimer) {
        window.clearTimeout(button._stopArmTimer);
        button._stopArmTimer = null;
      }
      button.removeAttribute("data-stop-armed");
      button.classList.remove("is-confirming");
      onConfirm();
      return;
    }
    const original = button.innerHTML;
    button.setAttribute("data-stop-armed", "1");
    button.classList.add("is-confirming");
    button.textContent = confirmLabel;
    if (button._stopArmTimer) window.clearTimeout(button._stopArmTimer);
    button._stopArmTimer = window.setTimeout(function () {
      if (!button.isConnected) return;
      button.removeAttribute("data-stop-armed");
      button.classList.remove("is-confirming");
      button.innerHTML = original;
      button._stopArmTimer = null;
    }, 4000);
  }

  async function stopMachine(enrollmentId, machineId, button) {
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span>Stopping…';
    }
    try {
      const data = await S.api("/api/exams/enrollments/" + encodeURIComponent(enrollmentId) +
        "/machines/" + encodeURIComponent(machineId) + "/stop", { method: "POST" });
      S.toast((data && data.message) || "Exam machine stopped.", "ok");
      await loadEnrollments({ force: true });
    } catch (err) {
      const message = (err && err.message) || "Could not stop the machine.";
      S.toast(message, "warn");
      await loadEnrollments({ force: true });
    } finally {
      schedulePoll();
    }
  }

  async function stopAllMachines(enrollmentId, button) {
    const en = state.enrollments.filter(function (item) { return item.id === enrollmentId; })[0];
    if (!en) return;
    const now = Date.now();
    const live = (en.machines || []).filter(function (machine) {
      const st = machineSessionState(machine.session, now);
      return st === "queued" || st === "starting" || st === "running";
    });
    if (!live.length) {
      S.toast("No machines are running.", "ok");
      return;
    }
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="btn-spinner" aria-hidden="true"></span>Stopping ' + live.length + "…";
    }
    let failures = 0;
    for (let i = 0; i < live.length; i++) {
      try {
        await S.api("/api/exams/enrollments/" + encodeURIComponent(enrollmentId) +
          "/machines/" + encodeURIComponent(live[i].id) + "/stop", { method: "POST" });
      } catch (err) {
        failures++;
        S.toast((err && err.message) || "Could not stop a machine.", "warn");
      }
    }
    if (!failures) {
      S.toast(live.length + " " + S.plural(live.length, "machine") + " stopped.", "ok");
    }
    await loadEnrollments({ force: true });
    schedulePoll();
  }

  async function submitFlags(form, enrollmentId) {
    const textarea = form.querySelector("[data-exam-flags-input]");
    const msg = form.querySelector("[data-exam-flags-msg]");
    const button = form.querySelector("[data-exam-flags-submit]");
    const value = textarea ? textarea.value : "";
    state.flagDrafts[enrollmentId] = value;
    if (!value.trim()) {
      setMsg(msg, "Paste all collected flags in this field first.", "bad");
      if (textarea) textarea.focus();
      return;
    }
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = "Verifying…";
    setMsg(msg, "", "");
    try {
      const data = await S.api("/api/exams/enrollments/" + encodeURIComponent(enrollmentId) + "/flags", {
        method: "POST",
        body: JSON.stringify({ flags: value }),
      });
      delete state.flagDrafts[enrollmentId];
      delete state.flagFeedback[enrollmentId];
      S.toast((data && data.message) || "All flags accepted.", "ok");
      await loadEnrollments({ force: true });
    } catch (err) {
      const message = (err && err.message) || "Could not submit the flags.";
      state.flagFeedback[enrollmentId] = { text: message, kind: "bad" };
      setMsg(msg, message, "bad");
      S.toast(message, "warn");
      if (err && (err.code === "flags_incomplete" || err.code === "machines_not_ready")) {
        await loadEnrollments({ force: true });
      } else {
        if (err && (err.code === "exam_expired" || err.code === "exam_completed" ||
            err.code === "exam_not_approved" || err.code === "exam_not_started")) {
          await loadEnrollments({ force: true });
        } else {
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
        }
      }
    }
  }

  function handleReportFile(input) {
    const enrollmentId = input.getAttribute("data-enroll") || "";
    const form = input.closest("[data-exam-report-form]");
    const msg = form ? form.querySelector("[data-exam-report-msg]") : null;
    const picked = form ? form.querySelector("[data-exam-report-picked]") : null;
    const file = input.files && input.files[0];
    if (!file) {
      delete state.reportFiles[enrollmentId];
      if (picked) picked.textContent = "No file selected — choose a PDF or DOCX";
      return;
    }
    const lower = String(file.name || "").toLowerCase();
    if (!/\.(pdf|docx)$/.test(lower)) {
      delete state.reportFiles[enrollmentId];
      input.value = "";
      if (picked) picked.textContent = "No file selected — choose a PDF or DOCX";
      setMsg(msg, "Reports must be a PDF (.pdf) or Word document (.docx).", "bad");
      return;
    }
    if (file.size > MAX_REPORT_BYTES) {
      delete state.reportFiles[enrollmentId];
      input.value = "";
      if (picked) picked.textContent = "No file selected — choose a PDF or DOCX";
      setMsg(msg, "That report is larger than 20 MB. Compress it and try again.", "bad");
      return;
    }
    if (!file.size) {
      delete state.reportFiles[enrollmentId];
      input.value = "";
      if (picked) picked.textContent = "No file selected — choose a PDF or DOCX";
      setMsg(msg, "The selected report file is empty.", "bad");
      return;
    }
    state.reportFiles[enrollmentId] = file;
    if (picked) picked.textContent = file.name + " · " + formatBytes(file.size);
    setMsg(msg, "", "");
  }

  async function submitReport(form, enrollmentId) {
    const msg = form.querySelector("[data-exam-report-msg]");
    const button = form.querySelector('button[type="submit"]');
    const file = state.reportFiles[enrollmentId];
    if (!file) {
      setMsg(msg, "Choose your PDF or DOCX report first.", "bad");
      return;
    }
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = "Uploading…";
    setMsg(msg, "", "");
    try {
      const body = new FormData();
      body.append("report", file, file.name);
      const data = await S.api("/api/exams/enrollments/" + encodeURIComponent(enrollmentId) + "/report", {
        method: "POST",
        body: body,
      });
      delete state.reportFiles[enrollmentId];
      S.toast((data && data.message) || "Report submitted. The exam attempt is complete.", "ok");
      await loadEnrollments({ force: true });
    } catch (err) {
      const message = (err && err.message) || "Could not submit the report.";
      setMsg(msg, message, "bad");
      S.toast(message, "warn");
      if (err && (err.code === "exam_expired" || err.code === "exam_completed" ||
          err.code === "exam_not_approved" || err.code === "exam_not_started")) {
        await loadEnrollments({ force: true });
        return;
      }
      button.disabled = false;
      button.innerHTML = original;
      S.icons(button);
    }
  }

  /* ---------------------------------------------------------------- vpn / io */

  function saveTextFile(name, text) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  async function downloadVPNProfile(button, transport) {
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = "Preparing…";
    try {
      const profile = await S.api("/api/vpn/profiles");
      const config = transport === "tcp" ? profile.tcpConfig : profile.udpConfig;
      if (!config) throw new Error("The VPN profile is not available yet.");
      saveTextFile("skeler-vpn-" + transport + ".ovpn", config);
      S.toast("Skeler VPN " + transport.toUpperCase() + " profile downloaded. Import it into OpenVPN Connect and connect.", "ok");
    } catch (err) {
      S.toast((err && err.message) || "Could not download the VPN profile.", "warn");
    } finally {
      button.disabled = false;
      button.innerHTML = original;
      S.icons(button);
    }
  }

  async function downloadReport(enrollmentId, filename, button) {
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = "Preparing…";
    try {
      const headers = new Headers();
      headers.set("X-Client-Id", S.clientId());
      headers.set("Accept", "application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,*/*");
      const token = S.authToken();
      if (token) headers.set("Authorization", "Bearer " + token);
      const res = await fetch(S.apiBase + "/api/exams/enrollments/" + encodeURIComponent(enrollmentId) + "/report", {
        headers: headers,
      });
      if (!res.ok) {
        let message = "Could not download the report.";
        try {
          const data = await res.json();
          if (data && (data.message || data.error)) message = data.message || data.error;
        } catch (_) { /* not JSON */ }
        throw new Error(message);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename || "exam-report";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    } catch (err) {
      S.toast((err && err.message) || "Could not download the report.", "warn");
    } finally {
      button.disabled = false;
      button.innerHTML = original;
      S.icons(button);
    }
  }

  /* ------------------------------------------------------------- data loads */

  function isTypingInAttempts() {
    if (!attemptsEl) return false;
    const active = document.activeElement;
    if (!active || !attemptsEl.contains(active)) return false;
    const tag = String(active.tagName || "").toUpperCase();
    return tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT";
  }

  function pollingDelay() {
    if (!user) return 0;
    let fast = false;
    let slow = false;
    const now = Date.now();
    state.enrollments.forEach(function (en) {
      if (en.status === "pending") slow = true;
      if (en.status === "approved") {
        if (!en.startedAt) return;
        slow = true;
        (en.machines || []).forEach(function (machine) {
          const st = machineSessionState(machine.session, now);
          if (st === "queued" || st === "starting") fast = true;
        });
      }
    });
    return fast ? 3000 : (slow ? 8000 : 0);
  }

  function schedulePoll() {
    if (state.pollTimer) {
      window.clearTimeout(state.pollTimer);
      state.pollTimer = 0;
    }
    const delay = pollingDelay();
    if (!delay) return;
    state.pollTimer = window.setTimeout(function () {
      state.pollTimer = 0;
      if (document.hidden) {
        schedulePoll();
        return;
      }
      loadEnrollments({ silent: true });
    }, delay);
  }

  function renderLoadedViews() {
    if (detailMode) {
      renderDetail();
      return;
    }
    renderAttempts();
    renderCatalog();
  }

  async function loadEnrollments(opts) {
    const options = opts || {};
    if (!user) {
      if (detailMode) renderDetail(); else renderAttempts();
      return;
    }
    try {
      const data = await S.api("/api/exams/enrollments");
      state.reportRetentionDays = Number(data && data.reportRetentionDays) || state.reportRetentionDays;
      state.enrollments = (data && data.items) || [];
    } catch (err) {
      if (options.silent && (state.enrollments.length || detailMode)) {
        schedulePoll();
        return;
      }
      if (detailMode) {
        renderDetail();
        return;
      }
      if (attemptsMetaEl) attemptsMetaEl.textContent = "Unavailable";
      if (attemptsEl) {
        attemptsEl.innerHTML = S.emptyState(
          "server",
          "Could not load your exam attempts",
          (err && err.message) || "The API did not respond.",
          '<button class="btn btn-primary" type="button" data-exam-retry-attempts>Try again</button>'
        );
        S.icons(attemptsEl);
      }
      return;
    }
    if (options.silent && !options.force && isTypingInAttempts()) {
      updateAttemptCounts();
      if (detailMode) renderDetail(); else renderCatalog();
      schedulePoll();
      return;
    }
    renderLoadedViews();
    schedulePoll();
  }

  async function loadCatalog() {
    const results = await Promise.allSettled([
      S.api("/api/exams"),
      S.api("/api/plans"),
    ]);
    if (results[1].status === "fulfilled" && results[1].value && results[1].value.items) {
      S.state.plans = results[1].value.items;
    }
    if (results[0].status === "fulfilled") {
      const data = results[0].value || {};
      state.exams = data.items || [];
      state.catalogLoaded = true;
      state.catalogError = "";
      state.reportRetentionDays = Number(data.reportRetentionDays) || state.reportRetentionDays;
      state.receiptRetentionDays = Number(data.receiptRetentionDays) || state.receiptRetentionDays;
      if (detailMode) renderDetail(); else renderCatalog();
      return;
    }
    const reason = results[0].reason;
    state.catalogError = (reason && reason.message) || "The API did not respond.";
    if (detailMode) {
      renderDetail();
      return;
    }
    if (metaEl) metaEl.textContent = "Catalog unavailable";
    if (listEl) {
      listEl.innerHTML = S.emptyState(
        "server",
        "Could not load the exam catalog",
        state.catalogError,
        '<button class="btn btn-primary" type="button" data-exam-retry>Try again</button>'
      );
      S.icons(listEl);
    }
  }

  /* ----------------------------------------------------------------- events */

  document.addEventListener("click", function (event) {
    const redeemCode = event.target.closest("[data-exam-redeem-code]");
    if (redeemCode) {
      event.preventDefault();
      openRedeemDialog();
      return;
    }
    const voucherAdd = event.target.closest("[data-exam-voucher-add]");
    if (voucherAdd) {
      event.preventDefault();
      if (detailMode) {
        const enrollBtn = document.querySelector("[data-exam-enroll-slug]");
        if (enrollBtn) {
          enrollBtn.click();
          return;
        }
        if (!user) {
          window.location.href = examsLoginPath("/exam/" + detailSlug);
          return;
        }
        const primary = document.querySelector(".cert-hero-actions a, .cert-facts-cta a");
        if (primary && primary.focus) primary.focus();
        return;
      }
      const catalog = document.getElementById("exam-catalog");
      if (catalog && catalog.scrollIntoView) {
        catalog.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      const target = document.querySelector("[data-exam-enroll-slug], .cert-card a");
      if (target && target.focus) {
        window.setTimeout(function () { target.focus(); }, 350);
      }
      return;
    }
    const enrollBtn = event.target.closest("[data-exam-enroll-slug]");
    if (enrollBtn) {
      event.preventDefault();
      openEnrollDialog(enrollBtn.getAttribute("data-exam-enroll-slug") || "");
      return;
    }
    const copyTill = event.target.closest("[data-exam-copy-till]");
    if (copyTill) {
      event.preventDefault();
      const value = copyTill.getAttribute("data-exam-copy-till") || "";
      S.copyText(value).then(function () {
        S.toast("Till ID copied.", "ok");
      }).catch(function () {
        S.toast("Could not copy the till ID.", "warn");
      });
      return;
    }
    const copyTarget = event.target.closest("[data-exam-copy-target]");
    if (copyTarget) {
      event.preventDefault();
      const value = copyTarget.getAttribute("data-exam-copy-target") || "";
      S.copyText(value).then(function () {
        S.toast("Target IP copied.", "ok");
        copyTarget.classList.add("is-copied");
        const label = copyTarget.querySelector("span");
        if (label) label.textContent = "Copied";
        window.setTimeout(function () {
          if (!copyTarget.isConnected) return;
          copyTarget.classList.remove("is-copied");
          if (label) label.textContent = "Copy";
        }, 1400);
      }).catch(function () {
        S.toast("Could not copy the target IP.", "warn");
      });
      return;
    }
    const startExamBtn = event.target.closest("[data-exam-start-enroll]");
    if (startExamBtn && !startExamBtn.disabled) {
      event.preventDefault();
      armStopButton(startExamBtn, "Confirm start · clock begins", function () {
        startExamEnrollment(startExamBtn.getAttribute("data-exam-start-enroll") || "", startExamBtn);
      });
      return;
    }
    const startBtn = event.target.closest("[data-exam-start-machine]");
    if (startBtn && !startBtn.disabled) {
      event.preventDefault();
      startMachine(
        startBtn.getAttribute("data-enroll") || "",
        startBtn.getAttribute("data-machine") || "",
        startBtn
      );
      return;
    }
    const startAll = event.target.closest("[data-exam-start-all]");
    if (startAll && !startAll.disabled) {
      event.preventDefault();
      startAllMachines(startAll.getAttribute("data-enroll") || "", startAll);
      return;
    }
    const stopBtn = event.target.closest("[data-exam-stop-machine]");
    if (stopBtn && !stopBtn.disabled) {
      event.preventDefault();
      armStopButton(stopBtn, "Confirm stop", function () {
        stopMachine(
          stopBtn.getAttribute("data-enroll") || "",
          stopBtn.getAttribute("data-machine") || "",
          stopBtn
        );
      });
      return;
    }
    const stopAll = event.target.closest("[data-exam-stop-all]");
    if (stopAll && !stopAll.disabled) {
      event.preventDefault();
      armStopButton(stopAll, "Confirm stop all", function () {
        stopAllMachines(stopAll.getAttribute("data-enroll") || "", stopAll);
      });
      return;
    }
    const vpnBtn = event.target.closest("[data-exam-vpn]");
    if (vpnBtn && !vpnBtn.disabled) {
      event.preventDefault();
      downloadVPNProfile(vpnBtn, vpnBtn.getAttribute("data-exam-vpn") || "udp");
      return;
    }
    const download = event.target.closest("[data-exam-report-download]");
    if (download && !download.disabled) {
      event.preventDefault();
      downloadReport(
        download.getAttribute("data-enroll") || "",
        download.getAttribute("data-filename") || "exam-report",
        download
      );
      return;
    }
    const retry = event.target.closest("[data-exam-retry]");
    if (retry) {
      event.preventDefault();
      loadCatalog();
      return;
    }
    const retryAttempts = event.target.closest("[data-exam-retry-attempts]");
    if (retryAttempts) {
      event.preventDefault();
      loadEnrollments();
    }
  });

  document.addEventListener("submit", function (event) {
    const flagsForm = event.target.closest("[data-exam-flags-form]");
    if (flagsForm) {
      event.preventDefault();
      submitFlags(flagsForm, flagsForm.getAttribute("data-enroll") || "");
      return;
    }
    const reportForm = event.target.closest("[data-exam-report-form]");
    if (reportForm) {
      event.preventDefault();
      submitReport(reportForm, reportForm.getAttribute("data-enroll") || "");
    }
  });

  document.addEventListener("change", function (event) {
    const reportInput = event.target.closest("[data-exam-report-input]");
    if (reportInput) handleReportFile(reportInput);
  });

  document.addEventListener("input", function (event) {
    const flagsInput = event.target.closest("[data-exam-flags-input]");
    if (flagsInput) {
      state.flagDrafts[flagsInput.getAttribute("data-enroll") || ""] = flagsInput.value;
    }
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && user) {
      loadEnrollments({ silent: true, force: true });
    }
  });

  /* ------------------------------------------------------------------ boot */

  async function boot() {
    startTicker();
    S.icons(document.body);
    await Promise.allSettled([loadCatalog(), loadEnrollments({ force: true })]);
  }

  boot();
})();
