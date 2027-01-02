/* ==========================================================================
   Skeler Labs — lab.js
   Detail page for every delivery type: download, hosted and challenge.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("labs");

  const crumbsEl = document.querySelector("[data-crumbs]");
  const rootEl = document.querySelector("[data-lab-root]");
  const heroEl = document.querySelector("[data-hero]");
  const mainEl = document.querySelector("[data-main]");
  const asideEl = document.querySelector("[data-aside]");
  const errorEl = document.querySelector("[data-lab-error]");
  const relatedWrap = document.querySelector("[data-related-wrap]");
  const relatedEl = document.querySelector("[data-related]");

  // /lab/<slug> rewrites hide the query string, so read the slug from the path
  // when it is not passed as ?slug=.
  const labSegments = window.location.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  const routeSlug = labSegments[0] === "lab" && labSegments[1] ? decodeURIComponent(labSegments[1]) : "";
  const slug = S.param("slug", routeSlug);
  const RUNTIME_STORE_KEY = "skeler.labRuntime.v1";
  let lab = null;
  let runtimeTimer = 0;
  let provisionTimer = 0;
  let countdownTimer = 0;

  function renderDescription(text) {
    const blocks = String(text || "").trim().split(/\n\s*\n/);
    return blocks.map(function (block) {
      let lines = block.split("\n").map(function (line) { return line.trim(); }).filter(Boolean);
      if (!lines.length) return "";

      function isBullet(line) {
        return /^[-*•]\s+/.test(line);
      }
      function bulletList(rows) {
        return "<ul>" + rows.map(function (line) {
          return "<li>" + S.escape(line.replace(/^[-*•]\s+/, "")) + "</li>";
        }).join("") + "</ul>";
      }

      const bullets = lines.filter(isBullet);
      if (bullets.length === lines.length) return bulletList(lines);

      const first = lines[0];
      const headLike = lines.length > 1 && first.length < 64 && !/[.!?:]$/.test(first) && !isBullet(first);
      if (headLike) {
        const rest = lines.slice(1);
        if (rest.every(isBullet)) return "<h3>" + S.escape(first) + "</h3>" + bulletList(rest);
        const allBullets = rest.filter(isBullet);
        const prose = rest.filter(function (line) { return !isBullet(line); });
        let out = "<h3>" + S.escape(first) + "</h3>";
        if (prose.length) out += "<p>" + prose.map(S.escape).join("<br>") + "</p>";
        if (allBullets.length) out += bulletList(allBullets);
        return out;
      }

      if (bullets.length) {
        const prose = lines.filter(function (line) { return !isBullet(line); });
        let out = prose.length ? "<p>" + prose.map(S.escape).join("<br>") + "</p>" : "";
        return out + bulletList(bullets);
      }

      return "<p>" + lines.map(S.escape).join("<br>") + "</p>";
    }).join("");
  }

  function ratingLabel(lab) {
    const rating = Number(lab.rating) || 0;
    const count = Number(lab.ratingCount) || 0;
    if (count) return rating.toFixed(1) + " · " + count + " " + S.plural(count, "rating");
    return rating ? rating.toFixed(1) + " rating" : "Not rated";
  }

  function chipRow(lab) {
    const os = S.osMeta(lab.os);
    const points = Number(lab.points) || 0;
    const hot = lab.difficulty === "hard" || lab.difficulty === "insane";
    const access = S.accessMeta(lab);
    const chips = [
      '<span class="chip' + (hot ? " hot" : "") + '">' +
        (S.diffEmoji(lab.difficulty) || (hot ? S.emoji("flame") : S.icon("activity"))) +
        S.escape(S.diffLabel(lab.difficulty)) + "</span>",
      '<span class="chip">' + S.emoji("xp") + (points ? S.formatXP(points) : "No XP") + "</span>",
      '<span class="chip">' + S.icon(os.icon) + S.escape(os.label) + "</span>",
      '<span class="chip">' + S.icon("layers") + S.escape(lab.category) + "</span>",
      '<span class="chip" data-rating-chip>' + S.emoji("star") + S.escape(ratingLabel(lab)) + "</span>",
      '<span class="chip">' + S.icon("users") + S.formatCount(lab.solves) + " solves</span>",
    ];
    if (S.monthLabel(lab)) {
      chips.push('<span class="chip">' + S.icon("calendar") + S.escape(S.monthLabel(lab)) + "</span>");
    }
    if (access.state === "locked") {
      chips.push('<span class="chip hot">' + S.icon("lock") + "Premium lab</span>");
    } else if (access.state === "early") {
      chips.push('<span class="chip hot">' + S.icon("clock") + "Early access</span>");
    } else if (access.state === "scheduled") {
      chips.push('<span class="chip">' + S.icon("calendar") + "Scheduled</span>");
    }
    if (lab.runnable || lab.labType === "challenge") {
      chips.push('<span class="chip">' + S.icon("flag") + "Single flag</span>");
    } else if (lab.flagsReady) {
      chips.push('<span class="chip">' + S.icon("flag") + "User + root flags</span>");
    }
    if (lab.userSolved && !lab.solved) {
      chips.push('<span class="chip hot">' + S.icon("check") + "User flag captured</span>");
    }
    if (lab.isDemo) {
      chips.push('<span class="chip hot">' + S.icon("alert") + "Demo entry</span>");
    }
    if (lab.solved) {
      chips.push(
        '<span class="chip" style="border-color:rgba(154,209,163,.35);background:rgba(154,209,163,.08);color:var(--sage)">' +
          S.emoji("verified") + "Solved</span>"
      );
    }
    return chips.join("");
  }

  function primaryAction(lab) {
    const access = S.accessMeta(lab);
    if (access.state !== "open") {
      return '<a class="btn" href="#access">' + S.icon(access.icon) + S.escape(access.label) + "</a>";
    }
    if (lab.runnable) {
      return '<a class="btn btn-primary" href="#access">' + S.icon("terminal") +
        (lab.solved ? "Replay lab" : "Start lab") + "</a>";
    }
    if (lab.labType === "download") {
      return '<button class="btn btn-primary" type="button" data-download>' +
        S.icon("download") + "Download</button>";
    }
    if (lab.labType === "hosted" && lab.hosted) {
      return '<a class="btn btn-primary" href="' + S.escape(lab.hosted.url) + '" target="_blank" rel="noopener noreferrer">' +
        S.icon("external") + "Launch</a>";
    }
    if (lab.labType === "challenge") {
      return '<a class="btn ' + (lab.solved ? "" : "btn-primary") + '" href="#access">' +
        S.icon("flag") + (lab.solved ? "Replay challenge" : "Submit flag") + "</a>";
    }
    if (!lab.solved) {
      return '<a class="btn btn-primary" href="#access">' + S.icon("flag") + "Submit flags</a>";
    }
    return '<a class="btn" href="#access">' + S.icon("flag") + "Replay flags</a>";
  }

  function rateCard(lab) {
    const rating = Number(lab.rating) || 0;
    const count = Number(lab.ratingCount) || 0;
    const mine = Number(lab.myRating) || 0;
    const buttons = [1, 2, 3, 4, 5].map(function (value) {
      return (
        '<button class="rate-star' + (value <= mine ? " is-on" : "") + '" type="button" ' +
          'data-rate="' + value + '" aria-label="' + value + ' out of 5" ' +
          'aria-pressed="' + (value === mine ? "true" : "false") + '">' + S.emoji("star") + "</button>"
      );
    }).join("");
    const interaction = S.session()
      ? '<div class="rate-stars" role="group" aria-label="Rate this lab">' + buttons + "</div>" +
        '<div class="form-msg" data-rate-msg role="status"></div>'
      : '<p class="rate-signin"><a class="btn btn-ghost btn-sm" href="' + S.loginPath() + '">' +
          S.icon("fingerprint") + "Sign in to rate this lab</a></p>";
    return (
      '<section class="card info-card rate-card" data-rate-card>' +
        '<div class="rate-head">' +
          "<div><h2>" + S.emoji("star") + "Rate this lab</h2>" +
            '<p class="form-hint">One rating per operator. You can change it at any time.</p></div>' +
          '<div class="rate-score"><strong data-rate-average>' + (rating ? rating.toFixed(1) : "—") + "</strong>" +
            '<span data-rate-count>' +
              (count ? count + " " + S.plural(count, "rating") : "No ratings yet") +
            "</span></div>" +
        "</div>" +
        interaction +
      "</section>"
    );
  }

  function renderHero(lab) {
    const type = S.typeMeta(lab.labType);
    const title = S.labTitle(lab);
    const heroIcon = lab.thumbnail
      ? '<span class="lab-hero-icon is-img" style="' + S.thumbStyle(lab.thumbnail) + '" role="img" aria-label="' + S.escape(title) + ' icon"></span>'
      : '<span class="lab-hero-icon" aria-hidden="true">' + S.icon(type.glyph) + "</span>";
    return (
      '<div class="lab-hero-main">' +
        heroIcon +
        '<div class="eyebrow">' + S.escape(type.label) +
          ' <span class="slash">/</span> ' + S.escape(lab.category) + "</div>" +
        "<h1>" + S.escape(title) + "</h1>" +
        '<p class="lab-tagline-lg">' + S.escape(lab.tagline) + "</p>" +
        '<div class="chip-row">' + chipRow(lab) + "</div>" +
      "</div>" +
      '<div class="head-actions">' +
        '<a class="btn btn-ghost" href="/labs">Back to catalog</a>' +
        primaryAction(lab) +
      "</div>"
    );
  }

  function renderMain(lab) {
    let html =
      '<section class="card info-card">' +
        "<h2>" + S.icon("info") + "Briefing</h2>" +
        (lab.narrative
          ? '<div class="prose"><p><em>' + S.escape(lab.narrative) + "</em></p></div>"
          : "") +
        '<div class="prose">' + renderDescription(lab.description || lab.tagline) + "</div>" +
        (lab.objective
          ? '<div class="access-note">' + S.icon("target") +
              "<span><strong>Objective.</strong> " + S.escape(lab.objective) + "</span>" +
            "</div>"
          : "") +
        '<div class="access-note">' + S.icon("shield") +
          "<span><strong>Training use only.</strong> These environments exist for authorised practice, not production targets. " +
          "Flags are often embedded in the challenge file or artifact itself — inspect what the lab ships before pivoting to the network.</span>" +
        "</div>" +
        '<div class="lab-mitre">' +
          '<a class="framework-mark is-bare" href="https://attack.mitre.org/" target="_blank" rel="noopener noreferrer" aria-label="MITRE ATT&amp;CK — opens in a new tab">' +
            '<img src="/assets/img/mitre-attack-lockup.svg" alt="MITRE ATT&amp;CK" width="286" height="30" loading="lazy" decoding="async">' +
          "</a>" +
          '<p>Scenario behaviour maps to <strong>MITRE ATT&amp;CK</strong> tactics and techniques. ' +
            "Skeler Labs is an independent training platform, not affiliated with MITRE.</p>" +
        "</div>" +
      "</section>";

    if (lab.access && lab.access.state === "open") {
      html += rateCard(lab);
    }

    if (lab.hints && lab.hints.length) {
      html +=
        '<section class="card info-card">' +
          "<h2>" + S.icon("key") + "Hints" +
            '<span class="chip" style="margin-left:auto">' + lab.hints.length + " available</span></h2>" +
          '<div class="hints">' +
            lab.hints.map(function (hint) {
              return (
                '<details class="hint">' +
                  "<summary>" + S.icon("key") + "Hint " + String(hint.position).padStart(2, "0") +
                    S.icon("chevronDown", "chev") + "</summary>" +
                  '<div class="hint-body">' + S.escape(hint.body) + "</div>" +
                "</details>"
              );
            }).join("") +
          "</div>" +
          '<p class="form-hint" style="margin-top:10px">Progressive clues. Open one at a time — the solve still counts in full.</p>' +
        "</section>";
    }

    if (lab.tracks && lab.tracks.length) {
      html +=
        '<section class="card info-card">' +
          "<h2>" + S.icon("route") + "Part of these tracks</h2>" +
          '<div class="track-chips">' +
            lab.tracks.map(function (track) {
              return '<a class="track-chip" href="/labs?track=' + encodeURIComponent(track.slug) + '">' +
                S.icon("route") + S.escape(track.title) + "</a>";
            }).join("") +
          "</div>" +
        "</section>";
    }

    return html;
  }

  function row(label, value) {
    return '<div class="access-row"><span>' + S.escape(label) + "</span><strong>" + value + "</strong></div>";
  }

  function solvedPanel(lab) {
    const points = Number(lab.points) || 0;
    const dual = lab.labType !== "challenge";
    return (
      '<div class="solved-panel">' +
        '<div class="badge-line">' + S.emoji("clap") + (dual ? "Both flags accepted" : "Completed") + "</div>" +
        "<p>" +
          (dual
            ? "User and root flags were recorded on this account. "
            : "Flag accepted. ") +
          (points
            ? S.formatXP(points) + " recorded against your account."
            : "This delivery type carries no XP, but it counts toward catalog clearance.") +
          " Re-solving is open for practice and awards no additional XP." +
        "</p>" +
        '<button class="btn btn-primary btn-block" type="button" data-view-cert>' +
          S.icon("badge") + "View completion card</button>" +
      "</div>"
    );
  }

  function accessNote(iconName, text) {
    return '<div class="access-note">' + S.icon(iconName || "info") + "<span>" + text + "</span></div>";
  }

  function dropLabel(access) {
    const date = access.opensAt ? S.shortDate(access.opensAt) : "";
    const countdown = S.dropCountdown(access.opensAt);
    if (!date) return "shortly";
    return countdown ? countdown + " · " + date : date;
  }

  function gatePanel(lab) {
    const access = S.accessMeta(lab);
    const drop = dropLabel(access);
    const isAdvance = access.tier === "advance";
    const isEnterprise = isAdvance && lab && lab.category === "Enterprise Environments";
    const advancedName = isEnterprise ? "Enterprise Environments" : "Advance Labs";
    const pro = S.proPlan();
    const plan = isAdvance
      ? (S.planBySlug("advance") || { name: "Advance Labs", pricePkr: 2000, periodDays: 30 })
      : pro;
    const price = S.planPrice(plan);
    const accountLink = S.session()
      ? '<a class="btn btn-ghost btn-block" href="/account">Membership status</a>'
      : '<a class="btn btn-ghost btn-block" href="' + S.loginPath() + '">Sign in to your account</a>';
    const upgrade = function () {
      return (
        '<a class="btn btn-primary btn-block" href="/upgrade">' +
          S.icon("key") + "Upgrade — " + S.escape(price.price) + " / " + S.escape(price.period) + "</a>"
      );
    };
    const priceLine =
      '<div class="membership-price"><strong>' + S.escape(price.price) + "</strong><span>" +
        S.escape(price.period) + " · " + S.escape(plan.name) + "</span></div>";
    const number =
      '<p class="form-hint">Redeem a voucher instantly, or pay in USD by bank transfer or PKR by QR / till and attach the ' +
      "receipt screenshot on the upgrade page.</p>";

    if (access.state === "locked") {
      return (
        '<div class="gate-panel">' +
          '<div class="gate-head">' +
            '<span class="gate-icon">' + S.icon("lock") + "</span>" +
            (isAdvance
              ? "<div><strong>" + advancedName + "</strong><span>Separate subscription required</span></div>"
              : "<div><strong>Subscriber lab</strong><span>Active membership required</span></div>") +
          "</div>" +
          "<p>" + (isAdvance
            ? (isEnterprise
              ? "This environment copies a big-tech architecture and is part of Enterprise Environments. The Advance Labs subscription opens it, billed separately from Pro and Squad."
              : "This advanced Linux-environment lab is part of Advance Labs. The Advance Labs subscription opens it, billed separately from Pro and Squad.")
            : "This drop is held back for subscribers. A membership opens it for good, along with the retired premium archive.") + "</p>" +
          priceLine +
          '<ul class="gate-list">' +
            (isAdvance
              ? "<li>" + S.icon(isEnterprise ? "building" : "terminal") +
                (isEnterprise
                  ? "Every Enterprise Environments blueprint"
                  : "Advanced Linux-environment labs on drop day") + "</li>" +
                "<li>" + S.icon("layers") + "Every Advance Labs and Enterprise Environments lab</li>" +
                "<li>" + S.icon("key") + "Hints and artifacts included with the lab</li>"
              : "<li>" + S.icon("clock") + "New free labs before they go public</li>" +
                "<li>" + S.icon("layers") + "Every old premium lab, permanently unlocked</li>" +
                "<li>" + S.icon("key") + "Hints and artifacts included with the lab</li>") +
          "</ul>" +
          upgrade() + number + accountLink +
        "</div>"
      );
    }

    if (access.state === "early") {
      return (
        '<div class="gate-panel">' +
          '<div class="gate-head">' +
            '<span class="gate-icon">' + S.icon("clock") + "</span>" +
            "<div><strong>Early access</strong><span>Free drop " + S.escape(drop) + "</span></div>" +
          "</div>" +
          "<p>Subscribers are inside this lab now. Free accounts can open it on the weekly " +
            "Monday drop — starting the hosted machine needs a paid plan.</p>" +
          priceLine +
          '<ul class="gate-list">' +
            "<li>" + S.icon("clock") + "New labs join the free catalog every Monday</li>" +
            "<li>" + S.icon("layers") + "Every old premium lab, permanently unlocked</li>" +
            "<li>" + S.icon("key") + "Hints and artifacts included with the lab</li>" +
          "</ul>" +
          upgrade() + number + accountLink +
        "</div>"
      );
    }

    return (
      '<div class="gate-panel">' +
        '<div class="gate-head">' +
          '<span class="gate-icon">' + S.icon("calendar") + "</span>" +
          "<div><strong>Scheduled</strong><span>Unlocks " + S.escape(drop) + "</span></div>" +
        "</div>" +
        "<p>This lab is staged but not live yet. It joins the public catalog on the next Monday drop.</p>" +
        '<a class="btn btn-ghost btn-block" href="/labs">Back to catalog</a>' +
      "</div>"
    );
  }

  function stageForm(stage, label, placeholder) {
    return (
      '<form class="flag-form stage-form" data-flag-form data-stage="' + stage + '">' +
        '<label for="flag-' + stage + '">' + S.escape(label) + "</label>" +
        '<input class="flag-input" id="flag-' + stage + '" name="flag" type="text" placeholder="' +
          S.escape(placeholder) + '" autocomplete="off" spellcheck="false" required>' +
        '<button class="btn btn-primary btn-block" type="submit">' +
          S.icon("flag") + "Submit " + S.escape(label.toLowerCase()) + "</button>" +
        '<div class="form-msg" data-flag-msg role="status"></div>' +
      "</form>"
    );
  }

  function stageHead(number, label, done, locked) {
    const state = done
      ? '<span class="stage-state is-done">' + S.icon("check") + "Accepted</span>"
      : locked
        ? '<span class="stage-state is-locked">' + S.icon("lock") + "Locked</span>"
        : '<span class="stage-state">Pending</span>';
    return (
      '<div class="stage-head">' +
        '<span class="stage-num">' + number + "</span>" +
        "<strong>" + S.escape(label) + "</strong>" + state +
      "</div>"
    );
  }

  // Runnable labs prove a single per-session flag; there is no root stage.
  function sessionFlagForm() {
    return (
      '<form class="flag-form" data-flag-form>' +
        '<label for="flag">Submit flag</label>' +
        '<input class="flag-input" id="flag" name="flag" type="text" placeholder="SKLER{...}" ' +
          'autocomplete="off" spellcheck="false" required>' +
        '<button class="btn btn-primary btn-block" type="submit">' + S.icon("flag") + "Submit flag</button>" +
        '<p class="form-hint">Eight attempts per minute. Extra solves award no additional XP.</p>' +
        '<div class="form-msg" data-flag-msg role="status"></div>' +
      "</form>"
    );
  }

  // Dual-stage panel for hosted and download labs. The user flag records a
  // partial solve; only the root flag closes the lab and records the solve.
  function flagPanel(lab, replay) {
    if (!lab.flagsReady) {
      return accessNote("alert",
        "<strong>Flags pending.</strong> An administrator has not configured the user and root flags for this lab yet.");
    }
    const userDone = Boolean(lab.userSolved);
    const rootDone = Boolean(lab.rootSolved);
    const showUserForm = replay || !userDone;
    const rootLocked = !replay && !userDone;
    const showRootForm = replay || (userDone && !rootDone);
    return (
      '<div class="flag-stages">' +
        '<div class="flag-stage' + (userDone ? " is-done" : "") + '">' +
          stageHead("01", "User flag", userDone, false) +
          (showUserForm
            ? stageForm("user", "User flag", "SKLER{user...}")
            : '<p class="stage-note">Recorded. The root stage is open.</p>') +
        "</div>" +
        '<div class="flag-stage' + (rootLocked ? " is-locked" : "") + (rootDone ? " is-done" : "") + '">' +
          stageHead("02", "Root flag", rootDone, rootLocked) +
          (showRootForm
            ? stageForm("root", "Root flag", "SKLER{root...}") +
              '<p class="form-hint">' +
                (replay
                  ? "Re-solving awards no additional XP."
                  : "The root flag closes the lab and records the solve.") +
              "</p>"
            : rootLocked
              ? '<p class="stage-note">' + S.icon("lock") +
                " Capture the user flag before attempting root.</p>"
              : "") +
        "</div>" +
      "</div>"
    );
  }

  // A runnable lab leases one container from the API. The browser only stores
  // the opaque session id so a refresh can resume polling without keeping the
  // flag or machine credentials anywhere.
  function runtimeStore() {
    try {
      const raw = window.localStorage.getItem(RUNTIME_STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  function runtimeSessionID(labSlug) {
    return String(runtimeStore()[labSlug] || "");
  }

  function rememberRuntime(labSlug, id) {
    const map = runtimeStore();
    map[labSlug] = id;
    try {
      window.localStorage.setItem(RUNTIME_STORE_KEY, JSON.stringify(map));
    } catch (err) {
      /* storage can be unavailable; the current tab still works */
    }
  }

  function forgetRuntime(labSlug) {
    const map = runtimeStore();
    delete map[labSlug];
    try {
      window.localStorage.setItem(RUNTIME_STORE_KEY, JSON.stringify(map));
    } catch (err) {
      /* ignore */
    }
  }

  function runtimeLabel(status) {
    switch (status) {
      case "queued": return "Queued";
      case "starting": return "Provisioning";
      case "running": return "Running";
      case "stopped": return "Stopped";
      case "failed": return "Failed";
      case "expired": return "Expired";
      default: return "Not started";
    }
  }

  function runtimeClock(value) {
    const date = value ? new Date(value) : null;
    if (!date || isNaN(date.getTime())) return "—";
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function runtimeExpired(session) {
    const expires = session && session.expiresAt ? Date.parse(session.expiresAt) : 0;
    return Boolean(expires) && expires <= Date.now();
  }

  function runtimeStartButton() {
    return '<button class="btn btn-primary btn-block" type="button" data-start-lab>' +
      S.icon("terminal") + "Start lab</button>";
  }

  const RUNTIME_INTRO_VPN =
    "One isolated target per operator on the 10.20.0.0/16 lab network, played through your own Skeler VPN profile. " +
    "Download and import a profile into OpenVPN Connect once, keep the tunnel connected, then start any lab and attack its target IP. " +
    "The machine shuts down automatically when the timer ends.";
  const RUNTIME_INTRO_WEB =
    "One isolated lab instance per operator, exposed on a public HTTPS link — no VPN or install needed. " +
    "Open it in your browser, work through the lab, and submit the flag. The instance shuts down automatically after 30 minutes.";

  function runtimeWebPlayable(lab) {
    return Boolean(lab && lab.runnable &&
      String(lab.category || "").toLowerCase() === "web" &&
      String(lab.os || "").toLowerCase() === "web");
  }

  function runtimePaidTier() {
    const user = S.currentUser ? S.currentUser() : null;
    return Boolean(user) && S.currentTier(user) !== "free";
  }

  // Free accounts play Web labs directly over HTTPS on the personal Fly pool.
  // Paid tiers keep the VPN lab network, so the initial copy depends on both.
  function runtimePublicWebLab(lab) {
    return runtimeWebPlayable(lab) && !runtimePaidTier();
  }

  function runtimePanel(lab) {
    const publicWeb = runtimePublicWebLab(lab);
    return (
      '<div class="gate-panel" data-runtime-panel>' +
        '<div class="gate-head">' +
          '<span class="gate-icon">' + S.icon("terminal") + "</span>" +
          "<div><strong>" + (publicWeb ? "Disposable web lab" : "Disposable environment") +
            "</strong><span data-runtime-state>Not started</span></div>" +
        "</div>" +
        '<p data-runtime-intro>' + (publicWeb ? RUNTIME_INTRO_WEB : RUNTIME_INTRO_VPN) + "</p>" +
        '<div data-runtime-target hidden></div>' +
        '<div class="runtime-vpn"' + (publicWeb ? " hidden" : "") + ">" +
          '<span class="runtime-vpn-label">Skeler VPN profile — import once into OpenVPN Connect. Use TCP if your network blocks UDP.</span>' +
          '<button class="btn btn-ghost btn-block" type="button" data-download-vpn-profile="udp">' +
            S.icon("download") + "UDP profile · port 1194</button>" +
          '<button class="btn btn-ghost btn-block" type="button" data-download-vpn-profile="tcp">' +
            S.icon("download") + "TCP profile · port 443</button>" +
        "</div>" +
        '<div class="access-rows" data-runtime-rows hidden></div>' +
        '<div data-runtime-actions>' + runtimeStartButton() + "</div>" +
        '<div class="form-msg" data-runtime-msg role="status"></div>' +
      "</div>"
    );
  }

  function runtimeMessage(panel, kind, text) {
    const el = panel.querySelector("[data-runtime-msg]");
    if (!el) return;
    el.className = kind ? "form-msg show " + kind : "form-msg";
    el.textContent = text || "";
  }

  function stopProvisionClock() {
    if (provisionTimer) {
      window.clearInterval(provisionTimer);
      provisionTimer = 0;
    }
  }

  // The elapsed counter runs on the client while the session is provisioning.
  // It ticks every second from the session's created_at, so a page refresh
  // resumes the same count instead of restarting it.
  function startProvisionClock(panel, startedAt) {
    stopProvisionClock();
    const clock = panel.querySelector("[data-provision-clock]");
    const msg = panel.querySelector("[data-runtime-msg]");
    const begin = startedAt || Date.now();
    function tick() {
      const seconds = Math.max(0, Math.round((Date.now() - begin) / 1000));
      if (clock) clock.textContent = "(" + seconds + "s)";
      if (msg) msg.textContent = "Provisioning your target machine… (" + seconds + "s)";
    }
    tick();
    provisionTimer = window.setInterval(tick, 1000);
  }

  // Paid Fly labs are reachable only over the WireGuard tunnel; their public
  // sslip.io edge drops non-wg0 input, so the UI must never offer it as a
  // target or an "Open" link. Free Web labs on the personal Fly pool are the
  // opposite: they play directly over the public HTTPS slot URL.
  function runtimeIsWireGuard(session) {
    const provider = String((session && session.provider) || "");
    if (provider === "fly_paid") return true;
    if (provider === "fly") return false;
    return Boolean(session && session.vpnConf);
  }

  function runtimeIsPublicWeb(session) {
    return String((session && session.provider) || "") === "fly" && !runtimeIsWireGuard(session);
  }

  function runtimeTarget(session, wireGuard) {
    if (session.internalIp) return session.internalIp;
    return wireGuard ? "" : (session.prettyHost || "");
  }

  function runtimeCountdownText(seconds) {
    if (seconds <= 0) return "00:00";
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    const pad = function (value) { return String(value).padStart(2, "0"); };
    return hours > 0 ? hours + ":" + pad(minutes) + ":" + pad(secs) : pad(minutes) + ":" + pad(secs);
  }

  function runtimeTargetCard(targetIp, expiresAt, label, iconName, isURL) {
    const caption = label || "Target IP";
    const timer = expiresAt
      ? '<span class="runtime-target-timer">' + S.icon("clock") +
          '<span data-runtime-countdown>--:--</span></span>'
      : "";
    return (
      '<div class="runtime-target">' +
        '<div class="runtime-target-head">' +
          '<span class="runtime-target-label">' + S.icon(iconName || "target") + S.escape(caption) + "</span>" +
          timer +
        "</div>" +
        '<div class="runtime-target-body">' +
          '<span class="runtime-target-ip' + (isURL ? " is-url" : "") + '">' + S.escape(targetIp) + "</span>" +
          '<button class="runtime-copy" type="button" data-copy-target="' + S.escape(targetIp) +
            '" data-copy-kind="' + S.escape(caption) +
            '" aria-label="Copy ' + S.escape(caption.toLowerCase()) + " " + S.escape(targetIp) + '">' +
            S.icon("copy") + "<span>Copy</span></button>" +
        "</div>" +
      "</div>"
    );
  }

  function stopCountdownClock() {
    if (countdownTimer) {
      window.clearInterval(countdownTimer);
      countdownTimer = 0;
    }
  }

  function startCountdownClock(panel, expiresAt) {
    stopCountdownClock();
    const el = panel.querySelector("[data-runtime-countdown]");
    const end = Date.parse(expiresAt || "");
    if (!el || !end) return;
    function tick() {
      const remaining = Math.max(0, Math.round((end - Date.now()) / 1000));
      el.textContent = runtimeCountdownText(remaining);
      el.classList.toggle("is-expired", remaining <= 0);
    }
    tick();
    countdownTimer = window.setInterval(tick, 1000);
  }

  function renderRuntime(panel, session, hint) {
    const stateEl = panel.querySelector("[data-runtime-state]");
    const targetEl = panel.querySelector("[data-runtime-target]");
    const rowsEl = panel.querySelector("[data-runtime-rows]");
    const actionsEl = panel.querySelector("[data-runtime-actions]");
    if (!stateEl || !rowsEl || !actionsEl || !session) return;

    // Every render starts without the counters; only the states below restart
    // them, so running/failed panels never keep ticking.
    stopProvisionClock();
    stopCountdownClock();

    const status = String(session.status || "");
    const wireGuard = runtimeIsWireGuard(session);
    const publicWeb = runtimeIsPublicWeb(session);
    const vpnBlock = panel.querySelector(".runtime-vpn");
    const introEl = panel.querySelector("[data-runtime-intro]");
    if (wireGuard || publicWeb) {
      if (vpnBlock) vpnBlock.hidden = !wireGuard;
      if (introEl) introEl.textContent = wireGuard ? RUNTIME_INTRO_VPN : RUNTIME_INTRO_WEB;
    }
    const instanceLabel = publicWeb ? "web lab" : "target machine";
    const cancel = '<button class="btn btn-ghost btn-block" type="button" data-stop-lab>Cancel</button>';
    let targetHtml = "";
    let countdownEnd = "";
    let rows = "";
    let actions = runtimeStartButton();
    let message = "";
    let kind = "";
    let provisionStart = 0;

    stateEl.textContent = runtimeLabel(status);

    if (status === "queued") {
      rows = row("State", "Queued");
      const queuedTarget = wireGuard ? "" : (session.internalIp || session.prettyHost);
      if (queuedTarget) rows += row("Target", S.escape(queuedTarget));
      if (session.queuePosition) rows += row("Position", S.escape(session.queuePosition));
      if (hint && hint.estimatedWaitSeconds) {
        rows += row("Estimate", S.escape(Math.max(1, Math.ceil(hint.estimatedWaitSeconds / 60))) + " min");
      }
      actions =
        '<button class="btn btn-primary btn-block" type="button" disabled>Waiting for a slot…</button>' + cancel;
      message = "All lab seats are busy. This page checks again every few seconds; leave it open.";
    } else if (status === "starting") {
      const startingTarget = runtimeTarget(session, wireGuard);
      if (startingTarget) targetHtml = runtimeTargetCard(startingTarget, "");
      rows = row("State", "Provisioning");
      rows +=
        '<div class="runtime-provision">' +
          '<span class="runtime-provision-label">Provisioning your ' + instanceLabel + "…</span>" +
          '<span class="runtime-provision-clock" data-provision-clock>(0s)</span>' +
          '<span class="runtime-provision-bar" aria-hidden="true"><span></span></span>' +
        "</div>";
      actions =
        '<button class="btn btn-primary btn-block" type="button" disabled>' +
          '<span class="btn-spinner" aria-hidden="true"></span>Provisioning…</button>' + cancel;
      message = "Provisioning your " + instanceLabel + "…";
      provisionStart = (session.createdAt && Date.parse(session.createdAt)) || Date.now();
    } else if (status === "running" && publicWeb) {
      const labURL = session.url || "";
      if (labURL) {
        targetHtml = runtimeTargetCard(labURL, session.expiresAt || "", "Lab URL", "globe", true);
        if (session.expiresAt) countdownEnd = session.expiresAt;
      }
      rows = row("State", "Running");
      if (session.expiresAt) rows += row("Expires", S.escape(runtimeClock(session.expiresAt)));
      if (labURL) {
        actions =
          '<a class="btn btn-primary btn-block" href="' + S.escape(labURL) + '" target="_blank" rel="noopener noreferrer">' +
            S.icon("external") + "Open Lab</a>" +
          '<button class="btn btn-ghost btn-block" type="button" data-stop-lab>Stop lab</button>';
        message = "Your lab is live at " + labURL + ". Open it in your browser, then submit the flag below.";
        kind = "ok";
      } else {
        actions = '<button class="btn btn-ghost btn-block" type="button" data-stop-lab>Stop lab</button>';
        message = "The lab is running, but its public link is still resolving. This page checks again shortly.";
        kind = "warn";
      }
    } else if (status === "running") {
      const targetIp = runtimeTarget(session, wireGuard);
      if (targetIp) {
        targetHtml = runtimeTargetCard(targetIp, session.expiresAt || "");
        if (session.expiresAt) countdownEnd = session.expiresAt;
      }
      rows = row("State", "Running");
      if (!wireGuard && session.internalIp && session.prettyHost) {
        rows += row("Host", S.escape(session.prettyHost));
      }
      if (session.expiresAt) rows += row("Expires", S.escape(runtimeClock(session.expiresAt)));
      if (wireGuard) {
        const health = session.vpnHealth || null;
        const healthState = health ? String(health.state || "") : "";
        let tunnelChip = "";
        if (healthState === "connected") {
          tunnelChip = '<span class="chip good">Connected</span>';
        } else if (healthState === "waiting") {
          tunnelChip = '<span class="chip">Waiting for Skeler VPN</span>';
        } else if (healthState === "unknown") {
          tunnelChip = '<span class="chip">Status unknown</span>';
        }
        if (tunnelChip) rows += row("Tunnel", tunnelChip);
        const target = targetIp || "the target";
        let nextStep = "start with http://" + target + ":8080 and scan the host with nmap -sT -p- " + target;
        if (session.labSlug === "openline") {
          nextStep = "open http://" + target + ":8080 for the telnet session page, or run telnet " + target + " 2323 and sign in as operator / operator";
        } else if (session.labSlug === "anondrop") {
          nextStep = "open http://" + target + ":8080 for the FTP file browser, or run ftp " + target + " 2121 (anonymous)";
        } else if (session.labSlug === "memoryleak") {
          nextStep = "open http://" + target + ":8080 for the Redis console, or run redis-cli -h " + target + " -p 6379";
        } else if (session.labSlug === "lightsaber") {
          nextStep = "open http://" + target + ":8080 for the printer and feed console, then work ports 9100 and 9000";
        } else if (session.labSlug === "scjpt-range") {
          nextStep = "open http://" + target + ":8080 for the Asterion jump box shell and start with nmap -sT -Pn -n 10.66.10.11-15";
        }
        actions = (targetIp
          ? '<a class="btn btn-primary btn-block" href="http://' + S.escape(targetIp) + ':8080/" target="_blank" rel="noopener noreferrer">' +
            S.icon("external") + "Open Target</a>"
          : "") +
          '<button class="btn btn-ghost btn-block" type="button" data-stop-lab>Stop lab</button>';
        if (healthState === "connected") {
          message = "Skeler VPN is connected. Attack " + target + " (" + nextStep + "). Submit the flag below.";
          kind = "ok";
        } else {
          message = "Connect Skeler VPN with your profile above, then attack " + target + " (" + nextStep +
            "). Submit the flag below.";
          kind = "warn";
        }
      } else {
        actions =
          '<a class="btn btn-primary btn-block" href="' + S.escape(session.url) + '" target="_blank" rel="noopener noreferrer">' +
            S.icon("terminal") + "Open Terminal</a>" +
          '<button class="btn btn-ghost btn-block" type="button" data-stop-lab>Stop lab</button>';
        message = "The machine is ready. Open the root attack shell in a new tab, work against " +
          (session.prettyHost ? session.prettyHost : "the target") + ", then submit its flag below.";
        kind = "ok";
      }
    } else if (status === "failed") {
      rows = row("State", "Failed");
      if (session.error) rows += row("Reason", S.escape(session.error));
      message = session.error || "The machine failed to start. Start a new session.";
      kind = "bad";
    } else if (status === "expired" || status === "stopped") {
      rows = row("State", runtimeLabel(status));
      message = status === "expired"
        ? "This session expired. Start a fresh one for a new proof."
        : "Session stopped.";
    }

    if (rows && session.labSlug) rows += row("Lab", S.escape(session.labSlug));
    if (targetEl) {
      targetEl.innerHTML = targetHtml;
      targetEl.hidden = !targetHtml;
    }
    rowsEl.innerHTML = rows;
    rowsEl.hidden = !rows;
    actionsEl.innerHTML = actions;
    runtimeMessage(panel, kind, message);
    S.icons(panel);
    // Start the counters only after the DOM is in place, otherwise they
    // hold references to replaced nodes and never tick.
    if (provisionStart) startProvisionClock(panel, provisionStart);
    if (countdownEnd) startCountdownClock(panel, countdownEnd);
  }

  function scheduleRuntimeRefresh(lab, panel, id, delay) {
    if (runtimeTimer) window.clearTimeout(runtimeTimer);
    runtimeTimer = window.setTimeout(function () {
      runtimeTimer = 0;
      refreshRuntime(lab, panel, id);
    }, delay || 3000);
  }

  function applyRuntimePayload(lab, panel, payload) {
    const session = payload && payload.session ? payload.session : payload;
    if (!session || !session.id) {
      renderRuntime(panel, { status: "stopped" });
      return;
    }
    if (session.labSlug && session.labSlug !== lab.slug) {
      forgetRuntime(lab.slug);
      renderRuntime(panel, { status: "stopped" });
      runtimeMessage(panel, "bad", "That saved session belongs to another lab. Start a fresh one.");
      return;
    }
    // A polling client can outlive its TTL before the reaper closes the row.
    // Never offer the terminal for a session that has already expired.
    let view = session;
    if (session.status === "queued" || session.status === "starting" || session.status === "running") {
      if (runtimeExpired(session)) {
        view = Object.assign({}, session, {
          status: "expired", url: "", vpnConf: "", vpnHealth: null,
        });
      }
      if (view.status === "expired") forgetRuntime(lab.slug);
      else rememberRuntime(lab.slug, session.id);
    } else {
      forgetRuntime(lab.slug);
    }
    renderRuntime(panel, view, payload);
    if (view.status === "queued" || view.status === "starting") {
      scheduleRuntimeRefresh(lab, panel, session.id, 3000);
    } else if (view.status === "running" && (runtimeIsWireGuard(session) || runtimeIsPublicWeb(session))) {
      // Poll slow enough to be free, fast enough to notice the VPN client connecting
      // or a free Web session reaching its 30-minute cutoff.
      scheduleRuntimeRefresh(lab, panel, session.id, 15000);
    }
  }

  async function startRuntime(lab, panel) {
    const actionsEl = panel.querySelector("[data-runtime-actions]");
    if (actionsEl) {
      actionsEl.innerHTML =
        '<button class="btn btn-primary btn-block" type="button" disabled>' +
          '<span class="btn-spinner" aria-hidden="true"></span>Requesting a machine…</button>';
    }
    runtimeMessage(panel, "", "");
    try {
      const payload = await S.api("/api/labs/" + encodeURIComponent(lab.slug) + "/session", { method: "POST" });
      applyRuntimePayload(lab, panel, payload);
    } catch (err) {
      if (err && err.code === "phone_verification_required") {
        if (actionsEl) actionsEl.innerHTML = runtimeStartButton();
        S.icons(panel);
        const verified = await S.verifyPhone();
        if (verified) {
          S.toast("Phone verified — starting the machine.", "ok");
          startRuntime(lab, panel);
        } else {
          runtimeMessage(panel, "bad", "Confirm your phone number to start a machine.");
        }
        return;
      }
      if (err && (err.code === "upgrade_required" || err.code === "free_pool_budget_reached")) {
        if (actionsEl) {
          actionsEl.innerHTML =
            '<a class="btn btn-primary btn-block" href="/upgrade">' +
              S.icon("key") +
              (err.code === "free_pool_budget_reached" ? "Upgrade for dedicated labs" : "Upgrade to start this lab") +
              "</a>";
        }
        const text = err.message || "Dedicated lab containers are part of the paid plan.";
        runtimeMessage(panel, "bad", text);
        S.toast(text, "warn");
        S.icons(panel);
        return;
      }
      if (actionsEl) actionsEl.innerHTML = runtimeStartButton();
      runtimeMessage(panel, "bad", err.message || "Could not start the lab.");
      S.toast(err.message || "Could not start the lab.", "warn");
      S.icons(panel);
    }
  }

  async function refreshRuntime(lab, panel, id) {
    if (!id) return;
    try {
      const payload = await S.api("/api/lab-sessions/" + encodeURIComponent(id));
      applyRuntimePayload(lab, panel, payload);
    } catch (err) {
      if (err.status === 404) {
        forgetRuntime(lab.slug);
        renderRuntime(panel, { status: "stopped" });
        runtimeMessage(panel, "bad", "That session is no longer available. Start a fresh one.");
        return;
      }
      runtimeMessage(panel, "bad", err.message || "Could not refresh the lab session.");
      scheduleRuntimeRefresh(lab, panel, id, 8000);
      S.icons(panel);
    }
  }

  async function stopRuntime(lab, panel) {
    const id = runtimeSessionID(lab.slug);
    if (!id) {
      renderRuntime(panel, { status: "stopped" });
      return;
    }
    const actionsEl = panel.querySelector("[data-runtime-actions]");
    if (actionsEl) {
      actionsEl.innerHTML = '<button class="btn btn-primary btn-block" type="button" disabled>Stopping…</button>';
    }
    try {
      const payload = await S.api("/api/lab-sessions/" + encodeURIComponent(id), { method: "DELETE" });
      forgetRuntime(lab.slug);
      renderRuntime(panel, payload && payload.session ? payload.session : { status: "stopped" });
      S.toast("Lab session stopped.", "ok");
    } catch (err) {
      if (err.status === 404) {
        forgetRuntime(lab.slug);
        renderRuntime(panel, { status: "stopped" });
        return;
      }
      runtimeMessage(panel, "bad", err.message || "Could not stop the session.");
      scheduleRuntimeRefresh(lab, panel, id, 3000);
      S.icons(panel);
    }
  }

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

  function bindRuntime(lab) {
    const panel = asideEl.querySelector("[data-runtime-panel]");
    if (!panel) return;
    if (runtimeTimer) {
      window.clearTimeout(runtimeTimer);
      runtimeTimer = 0;
    }
    stopProvisionClock();
    stopCountdownClock();
    panel.addEventListener("click", function (event) {
      const start = event.target.closest("[data-start-lab]");
      if (start && !start.disabled) {
        event.preventDefault();
        startRuntime(lab, panel);
        return;
      }
      const copy = event.target.closest("[data-copy-target]");
      if (copy) {
        event.preventDefault();
        const value = copy.getAttribute("data-copy-target") || "";
        const copyKind = copy.getAttribute("data-copy-kind") || "Target IP";
        S.copyText(value).then(function () {
          S.toast(copyKind + " copied.", "ok");
          const label = copy.querySelector("span");
          copy.classList.add("is-copied");
          if (label) label.textContent = "Copied";
          window.setTimeout(function () {
            if (!copy.isConnected) return;
            copy.classList.remove("is-copied");
            if (label) label.textContent = "Copy";
          }, 1600);
        }).catch(function () {
          S.toast("Could not copy the " + copyKind.toLowerCase() + ".", "warn");
        });
        return;
      }
      const profile = event.target.closest("[data-download-vpn-profile]");
      if (profile && !profile.disabled) {
        event.preventDefault();
        downloadVPNProfile(profile, profile.getAttribute("data-download-vpn-profile"));
        return;
      }
      const stop = event.target.closest("[data-stop-lab]");
      if (stop && !stop.disabled) {
        event.preventDefault();
        stopRuntime(lab, panel);
      }
    });
    const id = runtimeSessionID(lab.slug);
    if (id) refreshRuntime(lab, panel, id);
  }

  function renderAside(lab) {
    const type = S.typeMeta(lab.labType);
    const points = Number(lab.points) || 0;
    const access = S.accessMeta(lab);
    const open = access.state === "open";
    let rows = "";
    let action = "";

    if (lab.labType === "download" && lab.download) {
      rows =
        row("Delivery", S.escape(type.label)) +
        row("Format", S.escape(lab.download.format || "Archive")) +
        row("Size", S.escape(S.formatSize(lab.download.sizeMb))) +
        row("SHA256", lab.download.sha256
          ? '<code title="' + S.escape(lab.download.sha256) + '">' + S.escape(lab.download.sha256.slice(0, 16)) + "…</code>"
          : '<span class="muted">placeholder</span>') +
        row("Reward", points ? S.emoji("xp") + " " + S.formatXP(points) : '<span class="muted">No XP</span>') +
        row("Released", S.escape(S.shortDate(lab.releaseDate))) +
        row("Solves", S.formatCount(lab.solves));

      if (open) {
        action =
          '<button class="btn btn-primary btn-block" type="button" data-download>' +
            S.icon("download") + "Download " + S.escape(lab.download.format || "artifact") + "</button>";

        if (lab.download.placeholder) {
          action += accessNote("info",
            "<strong>Demo artifact.</strong> This entry returns a short manifest instead of the real appliance. " +
            "Set <code>labs.download_url</code> to your hosted file to go live — the button switches automatically.");
        }

        action += (lab.solved ? solvedPanel(lab) : "") + flagPanel(lab, lab.solved);

        action +=
          '<figure class="access-sticker">' +
            '<img src="assets/img/skully-holding-lab.webp" width="2000" height="2000" loading="lazy" decoding="async" alt="">' +
            "<figcaption><strong>Take it home.</strong> Verify the checksum, then boot the appliance on your own hardware.</figcaption>" +
          "</figure>";
      }
    } else if (lab.labType === "hosted" && lab.hosted) {
      const runnable = Boolean(lab.runnable);
      rows =
        row("Delivery", S.escape(type.label)) +
        (runnable
          ? row("Provider", "Skeler") + row("Session", "Auto-expires")
          : row("Provider", S.escape(lab.hosted.provider || "External"))) +
        row("Reward", points ? S.emoji("xp") + " " + S.formatXP(points) : '<span class="muted">No XP</span>') +
        row("Released", S.escape(S.shortDate(lab.releaseDate))) +
        row("Solves", S.formatCount(lab.solves));

      if (open) {
        if (runnable) {
          action = (lab.solved ? solvedPanel(lab) : "") + runtimePanel(lab) + sessionFlagForm();
        } else {
          action =
            (lab.solved ? solvedPanel(lab) : "") +
            '<a class="btn btn-primary btn-block" href="' + S.escape(lab.hosted.url) + '" ' +
              'target="_blank" rel="noopener noreferrer">' +
              S.icon("external") + "Launch environment</a>" +
            accessNote("globe",
              "Runs on a third-party public instance. Nothing is hosted by Skeler and no data you enter is stored by us.") +
            flagPanel(lab, lab.solved);
        }
      }
    } else if (lab.labType === "challenge") {
      rows =
        row("Delivery", S.escape(type.label)) +
        row("Flag format", "<code>SKLER{...}</code>") +
        (lab.runnable ? row("Session", "Auto-expires") : "") +
        row("Hints", lab.challenge && lab.challenge.hints ? lab.challenge.hints + " available" : "None") +
        row("Reward", points ? S.emoji("xp") + " " + S.formatXP(points) : '<span class="muted">No XP</span>') +
        row("Released", S.escape(S.shortDate(lab.releaseDate))) +
        row("Solves", S.formatCount(lab.solves));

      if (open) {
        action = lab.solved ? solvedPanel(lab) : "";
        if (!lab.flagsReady) {
          action += (lab.runnable ? runtimePanel(lab) : "") +
            accessNote("alert", "<strong>Flag pending.</strong> An administrator has not configured this challenge yet.");
        } else {
          action += (lab.runnable ? runtimePanel(lab) : "") + sessionFlagForm();
        }
      }
    }

    if (lab.labType !== "challenge" && !lab.runnable) {
      rows += row("Flags",
        '<span class="flag-pair">' +
          '<span class="' + (lab.userSolved ? "is-done" : "") + '">User ' +
            S.icon(lab.userSolved ? "check" : "flag") + "</span>" +
          '<span class="' + (lab.solved ? "is-done" : "") + '">Root ' +
            S.icon(lab.solved ? "check" : "flag") + "</span>" +
        "</span>");
    }

    rows += row("Month", S.monthLabel(lab)
      ? '<a class="mono" href="/roadmap#month-' + S.escape(lab.month) + '">' + S.escape(S.monthLabel(lab)) + "</a>"
      : '<span class="muted">Unscheduled</span>');
    rows += row("Access",
      open
        ? '<span class="gate-open">' + S.icon("check") + "Open</span>"
        : '<span class="gate-flag">' + S.icon(access.icon) + S.escape(access.label) + "</span>");

    if (!open) {
      action = gatePanel(lab);
    }

    return (
      '<div class="access-head"><h3>Access</h3>' +
        '<span class="chip">' + S.icon(type.icon) + S.escape(type.label) + "</span></div>" +
      '<div class="access-rows">' + rows + "</div>" +
      action
    );
  }

  function renderRelated(items) {
    if (!items.length) {
      relatedWrap.hidden = true;
      return;
    }
    relatedEl.innerHTML = items.map(function (item) {
      const type = S.typeMeta(item.labType);
      return (
        '<a class="related-card ' + type.tone + '" href="' + S.labHref(item) + '">' +
          (item.thumbnail
            ? '<span class="thumb is-img" style="' + S.thumbStyle(item.thumbnail) + '"></span>'
            : '<span class="thumb">' + S.icon(type.glyph) + "</span>") +
          "<div><strong>" + S.escape(item.title) + "</strong>" +
            "<span>" + S.escape(type.label) + " · " +
              S.diffEmoji(item.difficulty) + S.escape(S.diffLabel(item.difficulty)) + "</span></div>" +
        "</a>"
      );
    }).join("");
    relatedWrap.hidden = false;
    S.icons(relatedEl);
  }

  async function loadRelated(lab) {
    try {
      const data = await S.api("/api/labs?limit=50");
      const all = (data.items || []).filter(function (item) { return item.slug !== lab.slug; });
      const sameCategory = all.filter(function (item) { return item.category === lab.category; });
      const rest = all.filter(function (item) { return item.category !== lab.category; });
      renderRelated(sameCategory.concat(rest).slice(0, 3));
    } catch (err) {
      relatedWrap.hidden = true;
    }
  }

  function showFlagMessage(el, kind, message) {
    el.className = "form-msg show " + kind;
    el.textContent = message;
  }

  function bindDownload(root, lab) {
    root.querySelectorAll("[data-download]").forEach(function (button) {
      button.addEventListener("click", async function () {
        const original = button.innerHTML;
        button.disabled = true;
        button.textContent = "Preparing…";
        try {
          await S.downloadLab(lab);
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
        } catch (err) {
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
          S.toast(err.message || "Could not prepare the download.", "warn");
        }
      });
    });
  }

  function bindRating(root, lab) {
    const card = root.querySelector("[data-rate-card]");
    if (!card) return;
    const buttons = Array.prototype.slice.call(card.querySelectorAll("[data-rate]"));
    if (!buttons.length) return;
    const averageEl = card.querySelector("[data-rate-average]");
    const countEl = card.querySelector("[data-rate-count]");
    const msg = card.querySelector("[data-rate-msg]");
    let busy = false;

    function paint(stars) {
      buttons.forEach(function (button) {
        const value = Number(button.getAttribute("data-rate"));
        button.classList.toggle("is-on", value <= stars);
        button.setAttribute("aria-pressed", value === stars ? "true" : "false");
      });
    }

    buttons.forEach(function (button) {
      button.addEventListener("click", async function () {
        if (busy) return;
        const stars = Number(button.getAttribute("data-rate")) || 0;
        if (!stars) return;
        busy = true;
        buttons.forEach(function (item) { item.disabled = true; });
        try {
          const result = await S.api("/api/labs/" + encodeURIComponent(lab.slug) + "/rate", {
            method: "POST",
            body: JSON.stringify({ stars: stars }),
          });
          lab.rating = result.rating;
          lab.ratingCount = result.count;
          lab.myRating = result.myRating;
          paint(result.myRating || stars);
          if (averageEl) averageEl.textContent = (Number(result.rating) || 0).toFixed(1);
          if (countEl) countEl.textContent = result.count + " " + S.plural(result.count, "rating");
          const chip = document.querySelector("[data-rating-chip]");
          if (chip) chip.innerHTML = S.emoji("star") + S.escape(ratingLabel(lab));
          showFlagMessage(msg, "ok", "Saved — you rated this lab " + (result.myRating || stars) + " of 5.");
          S.toast("Rating saved.", "ok");
        } catch (err) {
          showFlagMessage(msg, "bad", err.message || "Could not save the rating.");
        } finally {
          busy = false;
          buttons.forEach(function (item) { item.disabled = false; });
        }
      });
    });
  }

  function bindAside(lab) {
    bindDownload(asideEl, lab);

    asideEl.querySelectorAll("[data-view-cert]").forEach(function (button) {
      button.addEventListener("click", function () {
        S.shareWin(lab, { pointsAwarded: Number(lab.points) || 0 });
      });
    });

    asideEl.querySelectorAll("[data-flag-form]").forEach(function (form) {
      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        const input = form.querySelector("input[name=flag]");
        const button = form.querySelector("button[type=submit]");
        const msg = form.querySelector("[data-flag-msg]");
        const stage = form.getAttribute("data-stage") || "";
        const value = (input.value || "").trim();
        if (!value) {
          showFlagMessage(msg, "bad", "Enter a flag first.");
          input.focus();
          return;
        }

        const original = button.innerHTML;
        button.disabled = true;
        button.textContent = "Checking…";

        try {
          const payload = { flag: value };
          if (stage) payload.stage = stage;
          const result = await S.api("/api/labs/" + encodeURIComponent(lab.slug) + "/submit", {
            method: "POST",
            body: JSON.stringify(payload),
          });

          if (result.completed) {
            const xp = Number(result.pointsAwarded) || 0;
            showFlagMessage(msg, "ok",
              (result.message || "Flag accepted.") +
              (xp ? " +" + xp + " XP · " + S.formatCount(result.xp) + " XP total." : ""));
            S.toast(
              xp
                ? "Lab solved — " + S.formatXP(xp) + " awarded."
                : result.already
                  ? "Flag accepted — re-solved with no extra XP."
                  : "Flag accepted — lab solved.",
              "ok"
            );
            if (lab.runnable) {
              // A solved lab should not keep one of the paid Fly slots busy.
              // The reaper is the backstop if this best-effort stop is lost.
              const sessionID = runtimeSessionID(lab.slug);
              if (sessionID) {
                S.api("/api/lab-sessions/" + encodeURIComponent(sessionID), { method: "DELETE" })
                  .catch(function () { /* the reaper will clean it up */ });
                forgetRuntime(lab.slug);
              }
            }
            S.emitProgress();
            S.shareWin(lab, result);
          } else {
            showFlagMessage(msg, "ok", result.message || "User flag accepted. Root flag next.");
            S.toast("User flag accepted — root flag next.", "ok");
          }
          window.setTimeout(load, 800);
        } catch (err) {
          if (err.status === 409) {
            S.toast(err.message || "That stage is already recorded.", "warn");
            window.setTimeout(load, 600);
            return;
          }
          showFlagMessage(msg, "bad",
            err.status === 429
              ? "Too many attempts. Wait a minute, then try again."
              : err.message || "Flag rejected. Check the format and try again.");
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
        }
      });
    });

    S.icons(asideEl);
  }

  function renderError(title, message) {
    rootEl.hidden = true;
    relatedWrap.hidden = true;
    errorEl.hidden = false;
    errorEl.innerHTML = S.emptyState("alert", title, message,
      '<a class="btn btn-primary" href="/labs">Back to catalog</a>');
    S.icons(errorEl);
  }

  function applyLab(lab) {
    const title = S.labTitle(lab);
    document.title = title + " · Skeler Labs";
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute("content", lab.tagline + " — " + S.typeMeta(lab.labType).label + " lab on Skeler Labs.");

    errorEl.hidden = true;
    rootEl.hidden = false;

    crumbsEl.innerHTML =
      '<a href="/">Dashboard</a>' + S.icon("chevronRight") +
      '<a href="/labs">Catalog</a>' + S.icon("chevronRight") +
      "<span>" + S.escape(title) + "</span>";

    heroEl.innerHTML = renderHero(lab);
    mainEl.innerHTML = renderMain(lab);
    asideEl.innerHTML = renderAside(lab);

    S.icons(crumbsEl);
    S.icons(heroEl);
    S.icons(mainEl);
    bindRating(mainEl, lab);
    bindDownload(heroEl, lab);
    bindAside(lab);
    bindRuntime(lab);
    loadRelated(lab);
  }

  async function load() {
    if (!slug) {
      renderError("No lab selected", "Open a lab from the catalog to see its briefing and access panel.");
      return;
    }

    heroEl.innerHTML = '<div class="skel" style="height:140px;width:100%;border:0;background:transparent"></div>';
    mainEl.innerHTML = '<div class="skel" style="height:320px"></div>';
    asideEl.innerHTML = '<div class="skel" style="height:420px"></div>';
    asideEl.removeAttribute("id");

    try {
      const data = await S.api("/api/labs/" + encodeURIComponent(slug));
      lab = data;
      asideEl.id = "access";
      applyLab(data);
    } catch (err) {
      if (err.status === 404) {
        renderError("Lab not found", "That slug is not in the catalog. It may have been unpublished or renamed.");
      } else {
        renderError("Could not load this lab", err.message || "The API did not respond. Check the uplink and try again.");
      }
    }
  }

  load();
})();
