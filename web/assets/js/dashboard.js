/* ==========================================================================
   Skeler Labs — dashboard.js
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("dashboard");

  const heroEl = document.querySelector("[data-agent-hero]");
  const triageEl = document.querySelector("[data-triage]");
  const featuredEl = document.querySelector("[data-featured-grid]");
  const featuredCount = document.querySelector("[data-featured-count]");
  const bottomEl = document.querySelector("[data-bottom]");
  const season = S.config.season || "Season 01";

  const EMPTY_STATS = { total: 0, downloads: 0, hosted: 0, challenges: 0, pointsAvailable: 0 };

  function fallbackProfile() {
    const id = S.clientId();
    return {
      clientId: id,
      handle: "agent_" + id.slice(-6),
      xp: 0,
      level: 1,
      rank: "Initiate",
      xpIntoLevel: 0,
      xpForNext: 40,
      levelStart: 0,
      levelEnd: 40,
      solves: 0,
      streakWeeks: 0,
      downloads: 0,
      hosted: 0,
      challenges: 0,
      solvedLabs: [],
    };
  }

  function renderHero(p, stats) {
    const rank = p.rank || "Initiate";
    return (
      '<span class="avatar-ring">' + S.avatar(p.handle, "lg") + "</span>" +
      '<div class="hero-id">' +
        "<h2>" + S.escape(p.handle) +
          ' <span class="rank-tag">' + S.icon("shield") + S.escape(rank) + "</span>" +
        "</h2>" +
        '<div class="hero-sub">' +
          "<span>Level " + p.level + "</span>" +
          '<span class="slash">/</span>' +
          "<span>" + S.formatXP(p.xp) + " banked</span>" +
          '<span class="slash">/</span>' +
          "<span>" + p.solves + " of " + (stats.total || 0) + " operations cleared</span>" +
        "</div>" +
      "</div>" +
      '<div class="hero-stats">' +
        '<div class="hero-stat"><strong>' + S.formatCount(p.xp) + "</strong><span>Total XP</span></div>" +
        '<div class="hero-stat"><strong>' + p.solves + "</strong><span>Solves</span></div>" +
        '<div class="hero-stat"><strong>' + p.streakWeeks + "</strong><span>Week streak</span></div>" +
      "</div>"
    );
  }

  function renderRankCard(p, stats) {
    const cleared = S.percent(p.solves, stats.total);
    return (
      '<article class="card rank-card">' +
        S.icon("skull", "sigil") +
        '<div class="rank-level">Level <strong>' + p.level + "</strong></div>" +
        '<div class="progress-block">' +
          '<div class="progress-label"><span>Next level</span>' +
            '<span class="tag">' + S.formatCount(p.xpIntoLevel) + " / " + S.formatCount(p.xpForNext) + " XP</span></div>" +
          '<div class="bar"><i style="width:' + S.percent(p.xpIntoLevel, p.xpForNext) + '%"></i></div>' +
        "</div>" +
        '<div class="mini-grid">' +
          '<div class="mini-stat"><strong>' + S.formatCount(p.xp) + "</strong><span>XP banked</span></div>" +
          '<div class="mini-stat"><strong>' + cleared + "%</strong><span>Catalog cleared</span></div>" +
          '<div class="mini-stat"><strong>' + (p.downloads + p.hosted) + "</strong><span>Self-paced</span></div>" +
          '<div class="mini-stat"><strong>' + p.challenges + "</strong><span>Challenges</span></div>" +
        "</div>" +
      "</article>"
    );
  }

  function renderCycleCard(p, stats) {
    return (
      '<article class="card cycle-card">' +
        '<div class="cycle-head"><span class="pill-select">' +
          S.icon("spark") + S.escape(season) + S.icon("chevronDown") +
        "</span></div>" +
        '<div class="hex-avatar">' + S.avatar(p.handle) + "</div>" +
        '<span class="tier-tag ranked">Ranked</span>' +
        '<div class="cycle-rank">' + S.escape((p.rank || "Initiate").toUpperCase()) + " · LVL " + p.level + "</div>" +
        '<div class="progress-block">' +
          '<div class="progress-label"><span>Season clearance</span>' +
            '<span class="tag">' + p.solves + " / " + (stats.total || 0) + "</span></div>" +
          '<div class="bar"><i style="width:' + S.percent(p.solves, stats.total) + '%"></i></div>' +
        "</div>" +
        '<p class="muted" style="margin-top:12px;font-size:10.5px;line-height:1.5">' +
          "Hosted and download entries count toward clearance once you mark them complete. " +
          "Challenge labs count when the flag lands." +
        "</p>" +
      "</article>"
    );
  }

  function renderStreakCard(p) {
    const today = new Date();
    const solved = p.solvedLabs || [];
    const days = solved.map(function (item) {
      return new Date(item.solvedAt).toDateString();
    });
    const solvedSet = new Set(days);
    let dots = "";
    let weekSolves = 0;
    const weekAgo = new Date(today.getTime() - 6 * 86400000);

    for (let i = 6; i >= 0; i--) {
      const day = new Date(today.getTime() - i * 86400000);
      const on = solvedSet.has(day.toDateString());
      const label = day.toLocaleDateString("en-US", { weekday: "narrow" });
      dots +=
        '<span class="day-dot' + (on ? " on" : "") + '" title="' + day.toDateString() + '">' +
          "<i></i>" + S.escape(label) +
        "</span>";
      if (day >= weekAgo) {
        solved.forEach(function (item) {
          if (new Date(item.solvedAt).toDateString() === day.toDateString()) weekSolves++;
        });
      }
    }

    const objective = 3;
    return (
      '<article class="card streak-card">' +
        '<div class="card-head"><h3>Field streak</h3><span>Last 7 days</span></div>' +
        '<div class="streak-count">' + S.icon("flame") +
          "<strong>" + p.streakWeeks + "</strong>" +
          "<span>" + S.plural(p.streakWeeks, "week") + " running</span>" +
        "</div>" +
        '<div class="week-dots">' + dots + "</div>" +
        '<div class="streak-objective">' +
          '<div class="row"><span>Weekly objective</span><span>' + weekSolves + " / " + objective + " solves</span></div>" +
          '<div class="bar"><i style="width:' + S.percent(weekSolves, objective) + '%"></i></div>' +
        "</div>" +
      "</article>"
    );
  }

  function leaderRows(lb) {
    if (!lb || !lb.leaders || !lb.leaders.length) {
      return '<p class="muted" style="padding:10px 4px;font-size:11.5px">Leaderboard unavailable right now.</p>';
    }
    let rows = lb.leaders.map(function (row) {
      return (
        '<div class="lb-row' + (row.you ? " you" : "") + '">' +
          '<span class="lb-rank">' + String(row.rank).padStart(2, "0") + "</span>" +
          '<span class="lb-handle">' + S.avatar(row.handle, "xs") +
            "<strong>" + S.escape(row.handle) + "</strong>" +
            '<span class="country">' + S.escape(row.country) + "</span>" +
            (row.you ? '<span class="lb-you-label">YOU</span>' : "") +
          "</span>" +
          '<span class="lb-xp">' + S.formatCount(row.xp) + "</span>" +
        "</div>"
      );
    }).join("");

    if (lb.you) {
      const inTop = lb.leaders.some(function (row) { return row.you; });
      if (!inTop) {
        rows +=
          '<div class="lb-row you">' +
            '<span class="lb-rank">' + String(lb.you.rank).padStart(2, "0") + "</span>" +
            '<span class="lb-handle">' + S.avatar(lb.you.handle, "xs") +
              "<strong>" + S.escape(lb.you.handle) + "</strong>" +
              '<span class="lb-you-label">YOU</span>' +
            "</span>" +
            '<span class="lb-xp">' + S.formatCount(lb.you.xp) + "</span>" +
          "</div>";
      }
    }
    return rows;
  }

  function renderBottom(lb) {
    return (
      '<div class="cert-banner">' +
        '<span class="cert-kicker">' + S.icon("shield") + "Skeler Certified</span>" +
        '<h2 class="cert-title">Prove you can <em>break it</em> — and write it up.</h2>' +
        '<div class="cert-tags">' +
          "<span>Practical exam</span><span>48-hour window</span><span>Report graded</span><span>Coming soon</span>" +
        "</div>" +
        '<a class="btn" href="about.html">' + S.icon("book") + "Read the manual</a>" +
      "</div>" +
      '<article class="card leaderboard-card">' +
        '<div class="card-head"><h3>Leaderboard</h3><span>Top operators</span></div>' +
        '<div class="lb-list">' + leaderRows(lb) + "</div>" +
        '<a class="btn btn-block" href="leaderboard.html">' + S.icon("trophy") + "Full board</a>" +
      "</article>"
    );
  }

  function renderUnavailable(message) {
    heroEl.innerHTML = S.emptyState("server", "Uplink unavailable", message,
      '<a class="btn btn-primary" href="about.html#api">Troubleshoot the API</a>');
    triageEl.innerHTML = "";
    featuredEl.innerHTML = S.emptyState("layers", "Catalog unavailable", message, "");
    if (featuredCount) featuredCount.textContent = "—";
    bottomEl.innerHTML = renderBottom(null);
    S.icons(bottomEl);
  }

  async function init() {
    const results = await Promise.allSettled([
      S.api("/api/profile"),
      S.api("/api/stats"),
      S.api("/api/labs?limit=6&sort=rating"),
      S.api("/api/leaderboard"),
    ]);

    const profile = results[0].status === "fulfilled" ? results[0].value : null;
    const stats = results[1].status === "fulfilled" ? results[1].value : EMPTY_STATS;
    const labsResult = results[2];
    const lb = results[3].status === "fulfilled" ? results[3].value : null;

    if (!profile && results[1].status !== "fulfilled") {
      renderUnavailable("The dashboard could not reach the Skeler API. Start the Go service and reload.");
      return;
    }

    const p = profile || fallbackProfile();

    if (profile) {
      heroEl.innerHTML = renderHero(p, stats);
      triageEl.innerHTML = renderRankCard(p, stats) + renderCycleCard(p, stats) + renderStreakCard(p);
      S.icons(heroEl);
      S.icons(triageEl);
      heroEl.removeAttribute("aria-busy");
    } else {
      heroEl.innerHTML = S.emptyState("alert", "Agent dossier unavailable",
        "Your anonymous identity could not be loaded. The catalog may still be browsable.", "");
    }

    const labs = labsResult.status === "fulfilled" ? (labsResult.value.items || []) : [];
    if (labs.length) {
      featuredEl.innerHTML = labs.map(S.labCard).join("");
      if (featuredCount) featuredCount.textContent = String(labs.length);
    } else {
      featuredEl.innerHTML = S.emptyState("layers", "No operations published yet",
        "The catalog is empty. Seed or publish a lab through the API to see it here.",
        '<a class="btn" href="tracks.html">Browse tracks</a>');
    }

    bottomEl.innerHTML = renderBottom(lb);
    S.icons(featuredEl);
    S.icons(bottomEl);
  }

  init();
})();
