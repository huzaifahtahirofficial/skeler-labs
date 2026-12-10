/* ==========================================================================
   Skeler Labs — dashboard.js
   Operator home: identity, rank, clearance, activity, tabbed operations and
   the modules / leaderboard rail. Every number comes from the account API.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("dashboard");

  const headEl = document.querySelector("[data-dash-head]");
  const topEl = document.querySelector("[data-dash-top]");
  const opsEl = document.querySelector("[data-ops-grid]");
  const tabsEl = document.querySelector(".ops-tabs");
  const modulesEl = document.querySelector("[data-modules]");
  const lbEl = document.querySelector("[data-leaderboard]");
  const trackCountEl = document.querySelector("[data-track-count]");
  const communityEl = document.querySelector("[data-dash-community]");
  const heroEl = document.querySelector("[data-dash-hero]");
  const heroTrackEl = document.querySelector("[data-hero-track]");
  const heroViewportEl = document.querySelector("[data-hero-viewport]");
  const heroDotsEl = document.querySelector("[data-hero-dots]");
  const heroPrevBtn = document.querySelector("[data-hero-prev]");
  const heroNextBtn = document.querySelector("[data-hero-next]");
  const heroPrevIconEl = document.querySelector("[data-hero-prev-icon]");
  const monthLabel = S.currentMonthLabel();

  const EMPTY_STATS = { total: 0, downloads: 0, hosted: 0, challenges: 0, pointsAvailable: 0 };

  const state = {
    groups: { "for-you": [], "in-progress": [], completed: [] },
    tab: "for-you",
    profile: null,
    community: null,
  };

  function pct(part, total) {
    return total ? Math.round((Number(part) || 0) / total * 100) : 0;
  }

  /* ------------------------------------------------------------------ head */

  function renderHead(p, stats, target) {
    const continueAction = target
      ? '<a class="btn btn-primary btn-sm" href="' + S.labHref(target.lab) + '">' +
          S.icon("target") + "Continue lab</a>"
      : '<a class="btn btn-primary btn-sm" href="labs.html">' + S.icon("layers") + "Browse labs</a>";
    const orgChip = p.organization
      ? '<a class="org-chip" href="universities.html" title="' +
          S.escape(p.organization.name) + ' seat program">' +
          S.icon(p.organization.kind === "company" ? "building" : "cap") +
          "<span>" + S.escape(p.organization.name) + "</span></a>"
      : "";

    return (
      '<div class="dash-identity">' +
        S.avatar(p, "lg") +
        '<div class="dash-id-copy">' +
          '<span class="eyebrow">' + S.escape(monthLabel) + ' <span class="slash">/</span> Operator</span>' +
          "<h1>" + S.escape(p.handle) + "</h1>" +
          orgChip +
        "</div>" +
      "</div>" +
      '<div class="dash-quick">' +
        '<span class="dash-quick-item"><em>Level</em><strong>' + p.level + "</strong></span>" +
        '<span class="dash-quick-item"><em>XP banked</em><strong>' + S.formatCount(p.xp) + "</strong></span>" +
        '<span class="dash-quick-item"><em>Labs cleared</em><strong>' + p.solves +
          "<i> / " + (stats.total || 0) + "</i></strong></span>" +
      "</div>" +
      '<div class="dash-head-actions">' +
        '<a class="btn btn-sm" href="/u/' + encodeURIComponent(p.handle) + '">' +
          S.icon("fingerprint") + "Public profile</a>" +
        '<button class="btn btn-sm" type="button" data-dash-share>' +
          S.icon("share") + "Share</button>" +
        continueAction +
      "</div>"
    );
  }

  /* ------------------------------------------------------------- top cards */

  function renderRank(p) {
    const progress = S.percent(p.xpIntoLevel, p.xpForNext);
    const remaining = Math.max(0, (Number(p.xpForNext) || 0) - (Number(p.xpIntoLevel) || 0));
    return (
      '<article class="dash-card rank-card dash-rank">' +
        '<div class="rank-head">' +
          '<div class="rank-copy">' +
            '<span class="dash-label">Current rank</span>' +
            '<strong class="rank-name">' + S.escape(S.rankLabel(p)) + "</strong>" +
            '<span class="rank-level">Level <b>' + p.level + "</b></span>" +
          "</div>" +
          '<span class="rank-crest" aria-hidden="true">' + S.rankInsignia(p) + "</span>" +
        "</div>" +
        '<div class="dash-meter-block">' +
          '<div class="dash-meter-label"><span>Next level</span>' +
            "<span>" + S.formatCount(p.xpIntoLevel) + " / " + S.formatCount(p.xpForNext) + " XP</span></div>" +
          '<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + p.xpForNext +
            '" aria-valuenow="' + p.xpIntoLevel + '"><i style="width:' + progress + '%"></i></div>' +
        "</div>" +
        '<div class="dash-card-foot"><span>' + S.formatCount(p.xp) + " XP total</span>" +
          "<span>" + S.formatCount(remaining) + " XP to go</span></div>" +
      "</article>"
    );
  }

  function clearRow(label, done, total) {
    const value = total ? Math.min(pct(done, total), 100) : 0;
    return (
      '<div class="clear-row">' +
        "<span>" + S.escape(label) + "</span>" +
        '<span class="clear-track" aria-hidden="true"><i style="width:' + value + '%"></i></span>' +
        '<span class="clear-count">' + done + " / " + total + "</span>" +
      "</div>"
    );
  }

  function renderClearance(p, stats) {
    const total = stats.total || 0;
    const overall = S.percent(p.solves, total);
    return (
      '<article class="dash-card clearance-card">' +
        '<span class="dash-label">Catalog clearance</span>' +
        '<div class="clear-top"><strong>' + overall + "%</strong>" +
          '<span>' + p.solves + " of " + total + " cleared</span></div>" +
        '<div class="clear-rows">' +
          clearRow("Challenges", p.challenges, stats.challenges || 0) +
          clearRow("Hosted", p.hosted, stats.hosted || 0) +
          clearRow("Downloads", p.downloads, stats.downloads || 0) +
        "</div>" +
        '<div class="dash-card-foot"><span>' + S.formatCount(stats.pointsAvailable) + " XP still on the table</span></div>" +
      "</article>"
    );
  }

  function weekBuckets(solves, count) {
    const buckets = new Array(count).fill(0);
    const now = new Date();
    const mondayOffset = (now.getDay() + 6) % 7;
    const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
    (solves || []).forEach(function (solve) {
      const when = new Date(solve.solvedAt);
      if (isNaN(when.getTime())) return;
      const solveWeek = new Date(
        when.getFullYear(), when.getMonth(), when.getDate() - ((when.getDay() + 6) % 7)
      );
      const weeksAgo = Math.round((weekStart.getTime() - solveWeek.getTime()) / 604800000);
      if (weeksAgo >= 0 && weeksAgo < count) {
        buckets[count - 1 - weeksAgo] += Number(solve.points) || 0;
      }
    });
    return buckets;
  }

  function sparkline(buckets) {
    const width = 168;
    const height = 46;
    const gap = 5;
    const barWidth = (width - gap * (buckets.length - 1)) / buckets.length;
    const max = Math.max.apply(null, buckets.concat([1]));
    const bars = buckets.map(function (value, index) {
      const h = value ? Math.max(3, Math.round(value / max * height)) : 2;
      const last = index === buckets.length - 1;
      return (
        '<rect x="' + (index * (barWidth + gap)).toFixed(2) + '" y="' + (height - h) +
          '" width="' + barWidth.toFixed(2) + '" height="' + h + '" rx="1.5" fill="' +
          (last ? "#ff3b41" : "rgba(255,255,255,0.2)") + '"></rect>'
      );
    }).join("");
    return (
      '<svg class="spark" viewBox="0 0 ' + width + " " + height + '" preserveAspectRatio="none" ' +
        'aria-hidden="true" focusable="false">' + bars + "</svg>"
    );
  }

  function renderActivity(p) {
    const buckets = weekBuckets(p.solvedLabs, 8);
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const xp30 = (p.solvedLabs || []).reduce(function (sum, solve) {
      const when = new Date(solve.solvedAt).getTime();
      return when >= cutoff ? sum + (Number(solve.points) || 0) : sum;
    }, 0);
    const last = (p.solvedLabs || [])[0];
    return (
      '<article class="dash-card activity-card">' +
        '<span class="dash-label">Activity</span>' +
        '<div class="activity-top">' +
          '<div class="activity-streak"><strong>' + p.streakWeeks + "</strong>" +
            "<span>" + S.plural(p.streakWeeks, "week") + " streak</span></div>" +
          '<div class="activity-xp"><span>XP / 30d</span><strong>' + S.formatCount(xp30) + "</strong></div>" +
        "</div>" +
        sparkline(buckets) +
        '<div class="dash-card-foot"><span>' +
          (last ? "Last solve " + S.escape(S.shortDate(last.solvedAt)) : "No solves recorded yet") +
          "</span><span>8-week trend</span></div>" +
      "</article>"
    );
  }

  /* ------------------------------------------------------------- operations */

  function buildGroups(labs, tracks, profile) {
    const solved = {};
    (profile.solvedLabs || []).forEach(function (item) { solved[item.slug] = true; });
    labs.forEach(function (lab) { if (lab.solved) solved[lab.slug] = true; });

    const active = {};
    let hasStarted = false;
    (tracks || []).forEach(function (track) {
      if (!track.solvedCount) return;
      hasStarted = true;
      (track.labs || []).forEach(function (lab) {
        if (!lab.solved) active[lab.slug] = true;
      });
    });

    const unsolved = labs.filter(function (lab) { return !solved[lab.slug]; });
    const completed = labs.filter(function (lab) { return solved[lab.slug]; });
    let inProgress = labs.filter(function (lab) {
      return !solved[lab.slug] && (!hasStarted || active[lab.slug]);
    });
    if (!inProgress.length) inProgress = unsolved;

    return {
      "for-you": unsolved.concat(completed),
      "in-progress": inProgress,
      completed: completed,
    };
  }

  function renderOpsCounts() {
    Object.keys(state.groups).forEach(function (key) {
      const el = document.querySelector('[data-ops-count="' + key + '"]');
      if (el) el.textContent = String(state.groups[key].length);
    });
  }

  function emptyOps(key) {
    if (key === "completed") {
      return S.emptyState("flag", "No solves yet",
        "Submit a challenge flag or mark a lab complete and it will show up here.",
        '<a class="btn" href="labs.html">Browse the catalog</a>');
    }
    if (key === "in-progress") {
      return S.emptyState("route", "Nothing in progress",
        "Open a module or pick an operation to start tracking progress.",
        '<a class="btn" href="tracks.html">Open modules</a>');
    }
    return S.emptyState("layers", "The catalog is empty",
      "Publish an operation through the admin portal and it will appear here.",
      '<a class="btn" href="admin.html">Open admin</a>');
  }

  function setTab(key) {
    if (!state.groups[key]) return;
    state.tab = key;
    if (tabsEl) {
      tabsEl.querySelectorAll("[data-ops-tab]").forEach(function (button) {
        const active = button.getAttribute("data-ops-tab") === key;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
      });
    }
    if (opsEl) opsEl.setAttribute("aria-labelledby", "ops-tab-" + key);
    const items = state.groups[key];
    opsEl.innerHTML = items.length
      ? items.slice(0, 6).map(S.labCard).join("")
      : emptyOps(key);
    S.icons(opsEl);
  }

  function wireTabs() {
    if (!tabsEl) return;
    tabsEl.addEventListener("click", function (event) {
      const button = event.target.closest("[data-ops-tab]");
      if (button) setTab(button.getAttribute("data-ops-tab"));
    });
    tabsEl.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const buttons = Array.prototype.slice.call(tabsEl.querySelectorAll("[data-ops-tab]"));
      const index = buttons.indexOf(document.activeElement);
      if (index === -1) return;
      event.preventDefault();
      const next = buttons[(index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
      next.focus();
      setTab(next.getAttribute("data-ops-tab"));
    });
  }

  /* ------------------------------------------------------------------- rail */

  function renderModules(tracks) {
    if (!tracks.length) {
      return '<p class="side-empty">No modules published yet.</p>';
    }
    return tracks.slice(0, 3).map(function (track) {
      const progress = S.percent(track.solvedCount, track.labCount);
      return (
        '<a class="side-module" href="module/' + encodeURIComponent(track.slug) + '">' +
          '<span class="side-module-icon">' + S.icon(track.icon || "route") + "</span>" +
          '<span class="side-module-body">' +
            '<span class="side-module-top"><strong>' + S.escape(track.title) + "</strong>" +
              "<span>" + track.solvedCount + " / " + track.labCount + "</span></span>" +
            '<span class="bar slim"><i style="width:' + progress + '%"></i></span>' +
          "</span>" +
        "</a>"
      );
    }).join("");
  }

  function rankIconMark(row) {
    if (!row.rankIcon) return "";
    return '<img class="side-lb-icon" src="' + S.escape(row.rankIcon) +
      '" alt="" loading="lazy" decoding="async">';
  }

  function renderLeaderboard(lb) {
    if (!lb || !lb.leaders || !lb.leaders.length) {
      return '<p class="side-empty">Leaderboard unavailable.</p>';
    }
    let rows = lb.leaders.slice(0, 5).map(function (row) {
      return (
        '<a class="side-lb-row' + (row.you ? " is-you" : "") + '" href="leaderboard.html">' +
          '<span class="side-lb-rank">' + String(row.rank).padStart(2, "0") + "</span>" +
          rankIconMark(row) +
          '<span class="side-lb-name">' + S.escape(row.handle) + "</span>" +
          '<span class="side-lb-xp">' + S.formatCount(row.xp) + "</span>" +
        "</a>"
      );
    }).join("");

    if (lb.you && !lb.leaders.slice(0, 5).some(function (row) { return row.you; })) {
      rows +=
        '<a class="side-lb-row is-you" href="leaderboard.html">' +
          '<span class="side-lb-rank">' + String(lb.you.rank).padStart(2, "0") + "</span>" +
          rankIconMark(lb.you) +
          '<span class="side-lb-name">' + S.escape(lb.you.handle) + ' <span class="side-you">you</span></span>' +
          '<span class="side-lb-xp">' + S.formatCount(lb.you.xp) + "</span>" +
        "</a>";
    }
    return rows;
  }

  /* -------------------------------------------------------------- community */

  const INVITE_STICKER = "https://i.ibb.co/RpS4YpDB/invite-skully-logo.webp";

  function mediaMark(url, iconName, fallbackURL) {
    if (!url) return S.icon(iconName);
    return (
      '<img src="' + S.escape(url) + '" alt="" loading="lazy" decoding="async" data-media-icon="' +
      iconName + '"' +
      (fallbackURL ? ' data-media-fallback="' + S.escape(fallbackURL) + '"' : "") + ">"
    );
  }

  function wireMedia(root) {
    root.querySelectorAll("img[data-media-icon]").forEach(function (img) {
      function glyph() {
        const holder = document.createElement("span");
        holder.innerHTML = S.icon(img.getAttribute("data-media-icon"));
        if (holder.firstChild) img.replaceWith(holder.firstChild);
      }
      function retry() {
        const fb = img.getAttribute("data-media-fallback");
        if (fb && !img.dataset.mediaRetried) {
          img.dataset.mediaRetried = "1";
          img.setAttribute("src", fb);
          img.addEventListener("error", glyph, { once: true });
          return;
        }
        glyph();
      }
      if (img.complete && img.naturalWidth === 0) retry();
      else img.addEventListener("error", retry, { once: true });
    });
  }

  function invitePhrase(count) {
    if (!count) return "Share your link and bring an operator in.";
    return count === 1
      ? "1 operator joined through your link."
      : S.formatCount(count) + " operators joined through your link.";
  }

  function renderCommunity(settings, profile) {
    if (!communityEl) return;
    settings = settings || {};
    const discordURL = settings.discordUrl || "";
    const invites = Number(profile && profile.invites) || 0;

    let discord;
    if (discordURL) {
      discord =
        '<a class="dash-help dash-community-card" href="' + S.escape(discordURL) + '" ' +
          'target="_blank" rel="noopener noreferrer">' +
          '<span class="dash-help-media">' + mediaMark(settings.discordLogo, "chat") + "</span>" +
          '<span class="dash-help-copy"><strong>Our Discord community</strong>' +
            "<span>Ops chatter, write-ups and first access. Join the server.</span></span>" +
          '<span class="dash-help-go" data-icon="arrowRight"></span>' +
        "</a>";
    } else {
      discord =
        '<div class="dash-help dash-community-card is-muted">' +
          '<span class="dash-help-media">' + mediaMark(settings.discordLogo, "chat") + "</span>" +
          '<span class="dash-help-copy"><strong>Our Discord community</strong>' +
            "<span>Server address is being configured by an admin.</span></span>" +
        "</div>";
    }

    const invite =
      '<button class="dash-help dash-community-card dash-invite" type="button" data-invite-open>' +
        '<span class="dash-help-media">' +
          mediaMark(settings.inviteIcon || INVITE_STICKER, "userPlus", INVITE_STICKER) + "</span>" +
        '<span class="dash-help-copy"><strong>Invite a friend</strong>' +
          "<span>" + S.escape(invitePhrase(invites)) + "</span></span>" +
        '<span class="dash-help-go" data-icon="arrowRight"></span>' +
      "</button>";

    communityEl.innerHTML = discord + invite;
    S.icons(communityEl);
    wireMedia(communityEl);
  }

  function inviteLink(code) {
    return location.origin + "/login.html?mode=register&invite=" + encodeURIComponent(code);
  }

  function copyInvite(link, message) {
    S.copyText(link).then(function () {
      S.toast(message || "Invite link copied — paste it to a friend.", "ok");
    }, function () {
      S.toast("Could not copy — select the link manually.", "warn");
    });
  }

  function shareInvite(link) {
    if (navigator.share) {
      navigator.share({
        title: "Skeler Labs",
        text: "Join me in the vaults on Skeler Labs — hands-on security labs that feel like real operations.",
        url: link,
      }).catch(function (err) {
        if (err && err.name === "AbortError") return;
        copyInvite(link, "Share sheet unavailable — invite link copied.");
      });
      return;
    }
    copyInvite(link, "Share is not supported here — invite link copied.");
  }

  function openInviteDialog() {
    const profile = state.profile;
    const settings = state.community || {};
    const code = profile && profile.inviteCode ? String(profile.inviteCode) : "";
    const invites = Number(profile && profile.invites) || 0;
    const link = code ? inviteLink(code) : "";
    const art = settings.invitePopupIcon || INVITE_STICKER;

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim invite-scrim";
    scrim.innerHTML =
      '<div class="modal-card invite-card" role="dialog" aria-modal="true" aria-labelledby="invite-title">' +
        '<button class="invite-close" type="button" data-invite-close aria-label="Close invite dialog">' +
          S.icon("x") + "</button>" +
        '<div class="invite-hero">' + mediaMark(art, "userPlus", INVITE_STICKER) + "</div>" +
        '<span class="eyebrow invite-eyebrow">Squad up</span>' +
        '<h3 id="invite-title">Bring a friend into the vault</h3>' +
        '<p class="invite-copy">Good ops are better with backup. Send your link to someone you trust — ' +
          "when they join through it, they are linked to you and counted on your record.</p>" +
        (link
          ? '<div class="invite-link-row">' +
              '<code class="invite-link">' + S.escape(link) + "</code>" +
              '<button class="btn btn-primary btn-sm" type="button" data-invite-share title="Open your share sheet or copy the link">' +
                S.icon("share") + "Share invite</button>" +
            "</div>" +
            '<div class="invite-code-row"><span>Invite code</span>' +
              "<strong>" + S.escape(code) + "</strong>" +
              '<button class="btn btn-sm btn-ghost" type="button" data-invite-copy-code>Copy code</button>' +
            "</div>"
          : '<div class="access-note">' + S.icon("alert") +
              "<span>Your invite code has not loaded yet. Reload the dashboard and try again.</span></div>") +
        '<div class="invite-stats"><strong>' + S.formatCount(invites) + "</strong>" +
          "<span>" + S.plural(invites, "operator") + " joined through your link</span></div>" +
        '<div class="modal-actions">' +
          '<button class="btn btn-ghost" type="button" data-invite-close>Close</button>' +
        "</div>" +
      "</div>";
    document.body.appendChild(scrim);
    S.icons(scrim);
    wireMedia(scrim);
    const firstAction =
      scrim.querySelector("[data-invite-share]") ||
      scrim.querySelector("[data-invite-close]");
    if (firstAction) firstAction.focus();

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-invite-close]")) close();
      if (event.target.closest("[data-invite-share]") && link) shareInvite(link);
      if (event.target.closest("[data-invite-copy-code]") && code) {
        S.copyText(code).then(function () {
          S.toast("Invite code copied.", "ok");
        }, function () {
          S.toast("Could not copy — select the code manually.", "warn");
        });
      }
    });
  }

  function wireCommunity() {
    if (!communityEl) return;
    communityEl.addEventListener("click", function (event) {
      if (event.target.closest("[data-invite-open]")) openInviteDialog();
    });
  }

  /* --------------------------------------------------------------- fallback */

  function nextTarget(tracks, labs) {
    const bySlug = {};
    labs.forEach(function (lab) { bySlug[lab.slug] = lab; });
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      const candidate = (track.labs || []).filter(function (lab) { return !lab.solved; })[0];
      if (candidate) return { lab: bySlug[candidate.slug] || candidate, track: track };
    }
    const fallback = labs.filter(function (lab) { return !lab.solved; })[0] || labs[0] || null;
    return fallback ? { lab: fallback, track: null } : null;
  }

  function renderUnavailable(message) {
    headEl.innerHTML =
      '<div class="dash-identity">' +
        '<span class="rank-medal">' + S.icon("server") + "</span>" +
        '<div class="dash-id-copy"><span class="eyebrow">Uplink</span>' +
          "<h1>Dashboard unavailable</h1><p class=\"dash-id-meta\">" + S.escape(message) + "</p></div>" +
      "</div>" +
      '<div class="dash-head-actions"><a class="btn btn-primary btn-sm" href="/about#status">' +
        S.icon("activity") + "Platform status</a></div>";
    topEl.innerHTML = "";
    opsEl.innerHTML = S.emptyState("server", "Could not load your operations", message,
      '<a class="btn btn-primary" href="/about#status">Check platform status</a>');
    if (modulesEl) modulesEl.innerHTML = '<p class="side-empty">Unavailable.</p>';
    if (lbEl) lbEl.innerHTML = '<p class="side-empty">Unavailable.</p>';
    headEl.removeAttribute("aria-busy");
  }

  /* ---------------------------------------------------------------- hero slider */

  // Slides that point at a real lab are rendered from catalogue data so the
  // artwork, difficulty and points always match the lab itself. Only promo
  // slides without a lab keep the admin-set banner.
  function heroCta(lab) {
    if (lab.labType === "hosted") return "Deploy target";
    if (lab.labType === "challenge") return "Open challenge";
    return "Open lab";
  }

  function featuredSlide(lab) {
    const type = S.typeMeta(lab.labType);
    const points = Number(lab.points) || 0;
    const glyph = lab.thumbnail
      ? '<span class="hero-glyph is-img" style="' + S.thumbStyle(lab.thumbnail) + '"></span>'
      : '<span class="hero-glyph">' + S.icon(type.glyph) + "</span>";

    return (
      '<a class="hero-slide is-featured" href="' + S.labHref(lab) + '" tabindex="-1">' +
        '<span class="hero-copy">' +
          '<span class="hero-tag">' +
            '<span class="hero-tag-dot" aria-hidden="true"></span>Featured operation' +
            '<span class="hero-tag-sep">•</span>' + S.escape(S.diffLabel(lab.difficulty)) +
            (points ? '<span class="hero-tag-sep">•</span>+' + S.formatCount(points) + " XP" : "") +
          "</span>" +
          '<strong class="hero-title">' + S.escape(S.labTitle(lab)) + "</strong>" +
          '<span class="hero-body">' + S.escape(lab.tagline || "") + "</span>" +
          '<span class="hero-cta-btn">' + S.escape(heroCta(lab)) + S.icon("arrowRight") + "</span>" +
        "</span>" +
        '<span class="hero-stage" aria-hidden="true">' +
          '<span class="hero-glow"></span>' +
          '<span class="hero-hex"></span>' +
          glyph +
        "</span>" +
      "</a>"
    );
  }

  function slideLabel(slide, lab) {
    return lab ? S.labTitle(lab) : slide.title || slide.imageAlt || "Recommended lab";
  }

  function heroSlide(slide, index, labsBySlug) {
    const lab = slide.labSlug ? labsBySlug[slide.labSlug] : null;
    if (lab) return featuredSlide(lab);

    const href = slide.labSlug ? S.labHref({ slug: slide.labSlug }) : "/labs";
    const banner = slide.imageUrl || "";
    const label = S.escape(slide.imageAlt || slide.title || "Recommended lab");

    if (banner) {
      return (
        '<a class="hero-slide is-picture" href="' + href + '" aria-label="' + label + '">' +
          '<img class="hero-picture" src="' + S.escape(banner) + '" width="1920" height="600" alt="' +
            label + '" ' +
            (index === 0 ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"') +
            ' decoding="async">' +
        "</a>"
      );
    }

    return (
      '<a class="hero-slide is-text" href="' + href + '" tabindex="-1">' +
        '<span class="hero-copy">' +
          (slide.eyebrow ? '<span class="hero-eyebrow">' + S.escape(slide.eyebrow) + "</span>" : "") +
          '<strong class="hero-title">' + S.escape(slide.title) + "</strong>" +
          (slide.body ? '<span class="hero-body">' + S.escape(slide.body) + "</span>" : "") +
          '<span class="hero-cta">' + S.escape(slide.ctaLabel || "Open lab") + S.icon("arrowRight") + "</span>" +
        "</span>" +
      "</a>"
    );
  }

  function renderHero(slides, labs) {
    if (!heroEl || !slides.length) return;
    const labsBySlug = {};
    (labs || []).forEach(function (lab) { labsBySlug[lab.slug] = lab; });
    heroEl.hidden = false;
    if (heroPrevIconEl) heroPrevIconEl.innerHTML = S.icon("arrowRight");
    heroTrackEl.innerHTML = slides.map(function (slide, index) {
      return heroSlide(slide, index, labsBySlug);
    }).join("");
    heroDotsEl.innerHTML = slides.map(function (slide, index) {
      const label = slideLabel(slide, labsBySlug[slide.labSlug]);
      return (
        '<button class="hero-dot' + (index === 0 ? " is-active" : "") + '" type="button" role="tab" ' +
          'aria-selected="' + (index === 0 ? "true" : "false") + '" aria-label="' +
          S.escape("Show " + label) + '" data-hero-index="' + index + '"></button>'
      );
    }).join("");

    let index = 0;
    let timer = null;
    let paused = false;
    const AUTOPLAY_MS = 5200;

    function show(next) {
      index = (next + slides.length) % slides.length;
      heroTrackEl.style.transform = "translateX(-" + index * 100 + "%)";
      Array.prototype.forEach.call(heroTrackEl.children, function (slide, i) {
        const active = i === index;
        slide.tabIndex = active ? 0 : -1;
        slide.setAttribute("aria-hidden", active ? "false" : "true");
      });
      Array.prototype.forEach.call(heroDotsEl.children, function (dot, i) {
        const active = i === index;
        dot.classList.toggle("is-active", active);
        dot.setAttribute("aria-selected", active ? "true" : "false");
      });
    }

    function stop() {
      if (timer) window.clearTimeout(timer);
      timer = null;
    }

    /* Advance on a chained timeout rather than a fixed interval, so pausing
       mid-cycle is clean and the next slide always gets a full turn. */
    function start() {
      stop();
      if (paused || slides.length < 2) return;
      timer = window.setTimeout(function () {
        show(index + 1);
        start();
      }, AUTOPLAY_MS);
    }

    function pause() {
      paused = true;
      stop();
    }

    function resume() {
      paused = false;
      start();
    }

    heroDotsEl.addEventListener("click", function (event) {
      const dot = event.target.closest("[data-hero-index]");
      if (!dot) return;
      show(parseInt(dot.getAttribute("data-hero-index"), 10) || 0);
      start();
    });
    if (heroPrevBtn) {
      heroPrevBtn.addEventListener("click", function () { show(index - 1); start(); });
    }
    if (heroNextBtn) {
      heroNextBtn.addEventListener("click", function () { show(index + 1); start(); });
    }
    if (heroEl) {
      heroEl.addEventListener("pointerenter", function (event) {
        if (event.pointerType === "mouse") pause();
      });
      heroEl.addEventListener("pointerleave", function (event) {
        if (event.pointerType === "mouse") resume();
      });
      heroEl.addEventListener("focusin", pause);
      heroEl.addEventListener("focusout", function (event) {
        if (!heroEl.contains(event.relatedTarget)) resume();
      });
    }

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) stop();
      else if (!paused) start();
    });

    let swipe = null;
    if (heroViewportEl) {
      heroViewportEl.addEventListener("pointerdown", function (event) {
        if (event.pointerType === "mouse") return;
        swipe = { x: event.clientX, y: event.clientY };
      });
      heroViewportEl.addEventListener("pointerup", function (event) {
        if (!swipe) return;
        const dx = event.clientX - swipe.x;
        const dy = event.clientY - swipe.y;
        swipe = null;
        if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
        show(index + (dx < 0 ? 1 : -1));
        start();
      });
      heroViewportEl.addEventListener("pointercancel", function () { swipe = null; });
    }

    show(0);
    start();
  }

  /* ------------------------------------------------------------------- boot */

  async function init() {
    const results = await Promise.allSettled([
      S.api("/api/profile"),
      S.api("/api/stats"),
      S.api("/api/labs?limit=24&sort=rating"),
      S.api("/api/leaderboard"),
      S.api("/api/tracks"),
      S.api("/api/community"),
      S.api("/api/recommended"),
    ]);

    const profile = results[0].status === "fulfilled" ? results[0].value : null;
    const stats = results[1].status === "fulfilled" ? results[1].value : EMPTY_STATS;
    const labs = results[2].status === "fulfilled" ? (results[2].value.items || []) : [];
    const lb = results[3].status === "fulfilled" ? results[3].value : null;
    const tracks = results[4].status === "fulfilled" ? (results[4].value.items || []) : [];
    const community = results[5].status === "fulfilled" ? results[5].value : null;
    const recommendations = results[6].status === "fulfilled" ? (results[6].value.items || []) : [];

    if (!profile) {
      renderUnavailable("Your operator profile could not be loaded. Check the uplink and reload.");
      return;
    }

    renderHero(recommendations, labs);

    state.profile = profile;
    state.community = community;
    renderCommunity(community, profile);
    wireCommunity();

    const target = nextTarget(tracks, labs);
    headEl.innerHTML = renderHead(profile, stats, target);
    topEl.innerHTML = renderRank(profile) + renderClearance(profile, stats) + renderActivity(profile);
    S.icons(headEl);
    S.icons(topEl);
    headEl.removeAttribute("aria-busy");

    state.groups = buildGroups(labs, tracks, profile);
    renderOpsCounts();
    wireTabs();
    setTab("for-you");

    modulesEl.innerHTML = renderModules(tracks);
    S.icons(modulesEl);
    if (trackCountEl) trackCountEl.textContent = String(tracks.length);

    lbEl.innerHTML = renderLeaderboard(lb);
    S.icons(document);
  }

  headEl.addEventListener("click", function (event) {
    if (event.target.closest("[data-dash-share]") && state.profile) {
      S.shareProfile(state.profile);
    }
  });

  init();
})();
