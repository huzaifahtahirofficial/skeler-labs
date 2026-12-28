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

  const attemptsEl = document.querySelector("[data-exam-attempts]");
  const attemptsCountEl = document.querySelector("[data-exam-attempt-count]");
  const attemptsMetaEl = document.querySelector("[data-exam-attempt-meta]");
  const listEl = document.querySelector("[data-exam-list]");
  const countEl = document.querySelector("[data-exam-count]");
  const metaEl = document.querySelector("[data-exam-meta]");

  const state = {
    exams: [],
    enrollments: [],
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
      pending: { label: "Pending review", cls: "is-pending" },
      approved: { label: "In progress", cls: "is-approved" },
      rejected: { label: "Rejected", cls: "is-rejected" },
      completed: { label: "Completed", cls: "is-completed" },
      expired: { label: "Expired", cls: "is-expired" },
    };
    return map[status] || { label: status || "Unknown", cls: "" };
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

  function targetCard(targetIp, expiresAt) {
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
          '<button class="runtime-copy" type="button" data-exam-copy-target="' + S.escape(targetIp) +
            '" aria-label="Copy target IP ' + S.escape(targetIp) + '">' +
            S.icon("copy") + "<span>Copy</span></button>" +
        "</div>" +
      "</div>"
    );
  }

  function healthChip(session) {
    const health = session && session.vpnHealth ? session.vpnHealth : null;
    const st = health ? String(health.state || "") : "";
    if (st === "connected") return '<span class="chip good">VPN connected</span>';
    if (st === "waiting") return '<span class="chip">Waiting for Skeler VPN</span>';
    if (st === "unknown") return '<span class="chip">VPN status unknown</span>';
    return "";
  }

  function vpnStrip() {
    return (
      '<div class="exam-vpn">' +
        '<div class="exam-vpn-copy">' +
          '<span class="exam-vpn-title">' + S.icon("shield") + "Skeler VPN</span>" +
          "<span>Import your persistent OpenVPN profile, connect, then reach every target IP below. One profile covers all exam machines.</span>" +
        "</div>" +
        '<div class="exam-vpn-actions">' +
          '<button class="btn btn-sm" type="button" data-exam-vpn="udp">' + S.icon("download") + "UDP profile</button>" +
          '<button class="btn btn-sm" type="button" data-exam-vpn="tcp">' + S.icon("download") + "TCP profile</button>" +
        "</div>" +
      "</div>"
    );
  }

  /* --------------------------------------------------------------- machines */

  function renderMachineCard(en, machine, index, liveEnrollment, now) {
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
    let stateHtml = "";
    let actions = "";

    if (canStart) {
      actions =
        '<button class="btn btn-primary btn-sm" type="button" data-exam-start-machine data-enroll="' +
          S.escape(en.id) + '" data-machine="' + S.escape(machine.id) + '">' +
          (st === "idle" ? "Start machine" : "Start again") + "</button>";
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
      if (targetIp) stateHtml += targetCard(targetIp, session.expiresAt || "");
      let tags = healthChip(session);
      if (session.prettyHost) {
        tags += '<span class="exam-machine-host">Host <code>' + S.escape(session.prettyHost) + "</code></span>";
      }
      if (tags) stateHtml += '<div class="exam-machine-tags">' + tags + "</div>";
      stateHtml += '<p class="exam-machine-state">Connect Skeler VPN, attack <strong class="mono">' +
        S.escape(targetIp || "the target") + "</strong> and collect this machine's flag.</p>";
    } else if (st === "failed") {
      stateHtml = '<p class="exam-machine-state is-bad">' +
        S.escape((session && session.error) || "The machine failed to start.") + "</p>";
    } else if (st === "expired") {
      stateHtml = '<p class="exam-machine-state is-bad">The session for this machine has ended.</p>';
    } else if (st === "stopped") {
      stateHtml = '<p class="exam-machine-state">This machine was stopped.</p>';
    } else {
      stateHtml = '<p class="exam-machine-state">Not started yet. Start it to provision the target.</p>';
    }

    const title = machine.title || machine.labTitle || machine.labSlug;
    return (
      '<article class="exam-machine" data-exam-machine="' + S.escape(machine.id) + '">' +
        '<header class="exam-machine-head">' +
          '<div class="exam-machine-id">' +
            '<span class="exam-machine-n">M' + (index + 1) + "</span>" +
            '<div class="exam-machine-copy">' +
              "<strong>" + S.escape(title) + "</strong>" +
              '<span class="exam-machine-sub">' + S.escape(machine.labSlug) + "</span>" +
            "</div>" +
          "</div>" +
          '<span class="exam-machine-status is-' + S.escape(st) + '">' + S.escape(labelMap[st] || st) + "</span>" +
        "</header>" +
        (machine.description ? '<p class="exam-machine-desc">' + S.escape(machine.description) + "</p>" : "") +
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
        '<p class="exam-panel-note">Paste every machine\'s flag below — one per line, or separated by spaces, commas or semicolons. ' +
          "Every machine must be running and every flag must match before the report unlocks.</p>" +
        '<textarea class="exam-flags-input" name="flags" rows="4" maxlength="8000" spellcheck="false" autocomplete="off" ' +
          'placeholder="flag{...}&#10;flag{...}" data-exam-flags-input data-enroll="' + S.escape(en.id) + '">' + S.escape(draft) + "</textarea>" +
        '<div class="exam-panel-actions">' +
          msgHtml +
          '<button class="btn btn-primary" type="submit" data-exam-flags-submit>' + S.icon("flag") + "Submit flags</button>" +
        "</div>" +
      "</form>"
    );
  }

  function renderReportPanel(en) {
    const pending = state.reportFiles[en.id];
    return (
      '<form class="exam-panel exam-report-panel" data-exam-report-form data-enroll="' + S.escape(en.id) + '" novalidate>' +
        '<div class="exam-panel-head">' +
          '<div><span class="eyebrow">Report</span><h4>Upload your written report</h4></div>' +
          '<span class="exam-flags-progress">PDF or DOCX · kept ' + S.escape(String(state.reportRetentionDays)) + " days</span>" +
        "</div>" +
        '<p class="exam-panel-note">Attach a PDF or DOCX file up to 20 MB. Submitting the report completes the exam and destroys every machine. ' +
          "The file is deleted " + S.escape(String(state.reportRetentionDays)) + " days after submission.</p>" +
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
      flags =
        '<div class="exam-done-row">' +
          '<span class="eyebrow">Flags</span>' +
          "<strong>" + S.escape(String(sub.flagsMatched)) + " / " + S.escape(String(sub.flagsTotal)) + " matched</strong>" +
          '<span class="exam-done-meta">' +
            (sub.flagsSubmittedAt ? "Submitted " + S.escape(S.shortDateTime(sub.flagsSubmittedAt)) : "") +
          "</span>" +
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

  function renderAttempt(en) {
    const now = Date.now();
    const tag = statusMeta(en.status);
    const expires = en.expiresAt ? Date.parse(en.expiresAt) : 0;
    const liveEnrollment = en.status === "approved" && expires > now;
    const machines = en.machines || [];
    const sub = en.submission || null;
    const reference = en.paymentReference
      ? ' Reference <code>' + S.escape(en.paymentReference) + "</code>."
      : "";

    let note = "";
    if (en.status === "pending") {
      note = '<p class="exam-attempt-note">Receipt received ' + S.escape(S.timeAgo(en.receiptUploadedAt)) +
        ". An operator verifies the payment manually. The exam clock starts the moment it is approved." + reference + "</p>";
    } else if (en.status === "rejected") {
      note = '<p class="exam-attempt-note is-bad">' + S.escape(en.reviewNote || "The payment could not be verified.") + "</p>";
    } else if (en.status === "approved") {
      note = liveEnrollment
        ? '<p class="exam-attempt-note">The exam clock is running. Every machine shares one deadline — start them all, collect each flag and submit everything in the single flags field before time runs out.</p>'
        : '<p class="exam-attempt-note is-bad">The time window for this attempt has ended.</p>';
    } else if (en.status === "expired") {
      note = '<p class="exam-attempt-note is-bad">The exam time window ended' +
        (en.expiresAt ? " on " + S.escape(S.shortDateTime(en.expiresAt)) : "") +
        " before the attempt was completed.</p>";
    } else if (en.status === "completed") {
      note = '<p class="exam-attempt-note is-ok">Exam completed' +
        (en.completedAt ? " on " + S.escape(S.shortDateTime(en.completedAt)) : "") +
        ". All flags were accepted and the report was received.</p>";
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
    facts.push(["Fee", S.escape("PKR " + S.formatCount(en.amountPkr))]);

    let body = "";
    if (en.status === "approved") {
      if (machines.length) {
        const anyStartable = liveEnrollment && machines.some(function (machine) {
          const st = machineSessionState(machine.session, now);
          return st === "idle" || st === "failed" || st === "expired" || st === "stopped";
        });
        body += vpnStrip();
        body +=
          '<div class="exam-machines-head">' +
            '<span class="eyebrow">Allocated machines</span>' +
            (anyStartable
              ? '<button class="btn btn-sm" type="button" data-exam-start-all data-enroll="' + S.escape(en.id) + '">' +
                  S.icon("server") + "Start all machines</button>"
              : "") +
          "</div>" +
          '<div class="exam-machines">' +
            machines.map(function (machine, index) {
              return renderMachineCard(en, machine, index, liveEnrollment, now);
            }).join("") +
          "</div>";
      } else {
        body += '<p class="exam-attempt-note">No machines are attached to this exam yet. Contact the operator.</p>';
      }
      if (liveEnrollment) {
        body += renderFlagsPanel(en, sub);
        if (sub && sub.flagsAccepted) body += renderReportPanel(en);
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
          '<span class="proof-status ' + tag.cls + '">' + S.escape(tag.label) + "</span>" +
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
    const active = state.enrollments.filter(function (en) {
      return en.status === "pending" || en.status === "approved";
    }).length;
    attemptsMetaEl.textContent = active + " active · " + state.enrollments.length + " total";
  }

  function renderAttempts() {
    updateAttemptCounts();
    if (!user) {
      attemptsEl.innerHTML = S.emptyState(
        "lock",
        "Sign in to track exam attempts",
        "Enrollments, allocated machine targets, flag submission and the report upload live on your account.",
        '<a class="btn btn-primary" href="/login?next=' + encodeURIComponent("/exams") + '">Sign in</a>'
      );
      S.icons(attemptsEl);
      return;
    }
    if (!state.enrollments.length) {
      attemptsEl.innerHTML = S.emptyState(
        "flag",
        "No exam attempts yet",
        "Enroll for an exam below and upload your payment receipt. Once an operator approves it, your machines and timer appear here.",
        '<a class="btn btn-primary" href="#exam-catalog">Browse exams</a>'
      );
      S.icons(attemptsEl);
      return;
    }
    attemptsEl.innerHTML = '<div class="exam-attempt-list">' + state.enrollments.map(renderAttempt).join("") + "</div>";
    S.icons(attemptsEl);
    paintCountdowns();
  }

  /* ---------------------------------------------------------------- catalog */

  function renderCatalog() {
    if (countEl) countEl.textContent = state.exams.length || "—";
    if (metaEl) {
      metaEl.textContent = state.exams.length
        ? state.exams.length + " " + S.plural(state.exams.length, "exam") + " open for enrollment"
        : "No exams published";
    }
    if (!state.exams.length) {
      listEl.innerHTML = S.emptyState(
        "flag",
        "No certification exams are open right now",
        "Exams appear here once an operator publishes them. Check back after the next announcement.",
        ""
      );
      S.icons(listEl);
      return;
    }
    const signInHref = "/login?next=" + encodeURIComponent("/exams");
    listEl.innerHTML = '<div class="exam-list">' + state.exams.map(function (exam, index) {
      const machines = Number(exam.machineCount) || (exam.machines ? exam.machines.length : 0);
      const open = openEnrollmentForExam(exam.slug);
      let cta;
      if (!user) {
        cta = '<a class="btn btn-primary" href="' + signInHref + '">Sign in to enroll</a>';
      } else if (open) {
        const label = open.status === "completed" ? "Completed · view attempt"
          : open.status === "pending" ? "Pending approval · view" : "Open attempt";
        cta = '<a class="btn btn-primary" href="#attempt-' + S.escape(open.id) + '">' + label + "</a>";
      } else {
        cta = '<button class="btn btn-primary" type="button" data-exam-enroll-slug="' + S.escape(exam.slug) + '">' +
          "Enroll · " + S.escape("PKR " + S.formatCount(exam.pricePkr)) + "</button>";
      }
      return (
        '<article class="exam-row">' +
          '<div class="exam-row-index">' + String(index + 1).padStart(2, "0") + "</div>" +
          '<div class="exam-row-body">' +
            '<div class="exam-row-head">' +
              "<h3>" + S.escape(exam.title) + "</h3>" +
              '<span class="exam-row-price">' + S.escape("PKR " + S.formatCount(exam.pricePkr)) + "</span>" +
            "</div>" +
            '<span class="exam-row-slug">' + S.escape(exam.slug) + "</span>" +
            (exam.tagline ? '<p class="exam-row-tagline">' + S.escape(exam.tagline) + "</p>" : "") +
            (exam.description ? '<p class="exam-row-desc">' + S.escape(exam.description) + "</p>" : "") +
            '<div class="exam-row-meta">' +
              '<span>' + S.icon("clock") + S.escape(durationLabel(exam.durationMinutes)) + " time frame</span>" +
              '<span>' + S.icon("server") + S.escape(String(machines)) + " " + S.plural(machines, "machine") + "</span>" +
              '<span>' + S.icon("flag") + "all flags in one field</span>" +
              '<span>' + S.icon("receipt") + "PDF or DOCX report · kept " + state.reportRetentionDays + " days</span>" +
            "</div>" +
          "</div>" +
          '<div class="exam-row-action">' + cta + "</div>" +
        "</article>"
      );
    }).join("") + "</div>";
    S.icons(listEl);
  }

  /* --------------------------------------------------------- enroll dialog */

  function openEnrollDialog(slug) {
    const exam = state.exams.filter(function (item) { return item.slug === slug; })[0];
    if (!exam) return;
    if (!user) {
      window.location.href = S.loginPath ? S.loginPath() : "/login?next=" + encodeURIComponent("/exams");
      return;
    }
    const plan = S.planBySlug("pro") || {};
    const qr = plan.paymentQr || "assets/img/payment-qr.webp";
    const till = plan.paymentTill || "860008826";
    const payNote = plan.paymentNote || "Scan the QR or pay to the till ID, then upload the receipt screenshot for verification.";
    const verified = Boolean(user.emailVerifiedAt);
    const machines = Number(exam.machineCount) || (exam.machines ? exam.machines.length : 0);
    const fee = "PKR " + S.formatCount(exam.pricePkr);

    const html =
      '<div class="modal-head">' +
        '<div><div class="eyebrow">Enroll <span class="slash">/</span> ' + S.escape(exam.title) + "</div>" +
          "<h3>Register for this exam</h3></div>" +
        '<button class="icon-btn" type="button" data-exam-dialog-close aria-label="Close">' + S.icon("x") + "</button>" +
      "</div>" +
      '<p class="modal-lead">' + S.escape(exam.tagline || "Pay the exam fee, attach the receipt and wait for manual approval.") + "</p>" +
      '<div class="exam-enroll-grid">' +
        '<div class="exam-pay">' +
          '<div class="exam-pay-head"><span class="eyebrow">Exam fee</span><strong class="exam-pay-amount">' + S.escape(fee) + "</strong></div>" +
          '<img class="exam-pay-qr" src="' + S.escape(qr) + '" alt="Payment QR code" loading="lazy">' +
          '<div class="exam-pay-till">' +
            "<span>Till / account</span>" +
            "<code>" + S.escape(till) + "</code>" +
            '<button class="btn btn-sm btn-ghost" type="button" data-exam-copy-till="' + S.escape(till) + '">' + S.icon("copy") + "Copy</button>" +
          "</div>" +
          '<p class="form-hint">' + S.escape(payNote) + "</p>" +
          '<ul class="exam-pay-facts">' +
            "<li>Time frame: <strong>" + S.escape(durationLabel(exam.durationMinutes)) + "</strong> — starts when an operator approves your receipt.</li>" +
            "<li>Machines allocated on approval: <strong>" + S.escape(String(machines)) + "</strong>.</li>" +
            "<li>Collect every flag, submit them in one field, then upload your PDF or DOCX report.</li>" +
            "<li>Receipt screenshots are deleted after " + S.escape(String(state.receiptRetentionDays)) + " business days.</li>" +
          "</ul>" +
        "</div>" +
        '<form class="proof-form exam-enroll-form" data-exam-enroll-form novalidate>' +
          (verified ? "" :
            '<div class="exam-notice">' + S.icon("alert") +
              '<span>Verify your email address before enrolling. <a href="/account#email-verification">Open Account → Email verification</a>.</span></div>') +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Paid with</span>' +
              '<select name="method">' +
                '<option value="qr">QR scan</option>' +
                '<option value="till">Till / counter</option>' +
                '<option value="transfer">Bank transfer</option>' +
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
              S.icon("receipt") + "Submit enrollment</button>" +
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
        S.toast((data && data.message) || "Enrollment submitted for review.", "ok");
        await loadEnrollments({ force: true });
        const target = document.getElementById("exam-attempts");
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
          err.code === "exam_not_approved" || err.code === "lab_hosting_unavailable" ||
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
        if (err && (err.code === "exam_expired" || err.code === "exam_completed" || err.code === "exam_not_approved")) break;
      }
    }
    if (!failures) {
      S.toast(pending.length + " " + S.plural(pending.length, "machine") + " reserved. Provisioning started.", "ok");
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
        if (err && (err.code === "exam_expired" || err.code === "exam_completed" || err.code === "exam_not_approved")) {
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
      if (err && (err.code === "exam_expired" || err.code === "exam_completed" || err.code === "exam_not_approved")) {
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

  async function loadEnrollments(opts) {
    const options = opts || {};
    if (!user) {
      renderAttempts();
      return;
    }
    try {
      const data = await S.api("/api/exams/enrollments");
      state.reportRetentionDays = Number(data && data.reportRetentionDays) || state.reportRetentionDays;
      state.enrollments = (data && data.items) || [];
    } catch (err) {
      if (options.silent && state.enrollments.length) {
        schedulePoll();
        return;
      }
      if (attemptsMetaEl) attemptsMetaEl.textContent = "Unavailable";
      attemptsEl.innerHTML = S.emptyState(
        "server",
        "Could not load your exam attempts",
        (err && err.message) || "The API did not respond.",
        '<button class="btn btn-primary" type="button" data-exam-retry-attempts>Try again</button>'
      );
      S.icons(attemptsEl);
      return;
    }
    if (options.silent && !options.force && isTypingInAttempts()) {
      updateAttemptCounts();
      renderCatalog();
      schedulePoll();
      return;
    }
    renderAttempts();
    renderCatalog();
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
      state.reportRetentionDays = Number(data.reportRetentionDays) || state.reportRetentionDays;
      state.receiptRetentionDays = Number(data.receiptRetentionDays) || state.receiptRetentionDays;
      renderCatalog();
      return;
    }
    const reason = results[0].reason;
    if (metaEl) metaEl.textContent = "Catalog unavailable";
    listEl.innerHTML = S.emptyState(
      "server",
      "Could not load the exam catalog",
      (reason && reason.message) || "The API did not respond.",
      '<button class="btn btn-primary" type="button" data-exam-retry>Try again</button>'
    );
    S.icons(listEl);
  }

  /* ----------------------------------------------------------------- events */

  document.addEventListener("click", function (event) {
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
    await Promise.allSettled([loadCatalog(), loadEnrollments({ force: true })]);
  }

  boot();
})();
