/* ==========================================================================
   Skeler Labs — shell.js
   Renders the persistent sidebar, topbar and footer around <main id="page">.
   Pages call Skeler.mountShell("dashboard" | "labs" | "tracks" |
   "leaderboard" | "manual") once, before their page script renders content.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;

  function sidebarHTML() {
    return (
      '<aside class="sidebar" aria-label="Primary navigation">' +
        '<a class="brand" href="index.html">' +
          '<span class="brand-mark">' + S.icon("skull") + "</span>" +
          '<span class="brand-text"><strong>SKELER</strong><span>Labs Platform</span></span>' +
        "</a>" +
        '<div class="sidebar-scroll">' +
          '<a class="agent-mini" href="index.html#agent" data-agent-mini>' +
            '<span data-agent-avatar>' + S.avatar("agent") + "</span>" +
            '<span class="agent-mini-info">' +
              '<strong data-agent-handle>agent</strong>' +
              '<span data-agent-meta>Connecting…</span>' +
            "</span>" +
            '<span class="tier-tag" data-agent-level>LVL —</span>' +
          "</a>" +
          '<nav class="nav-group" aria-label="Platform">' +
            '<span class="nav-label">Platform</span>' +
            '<a class="nav-item" data-nav="dashboard" href="index.html">' +
              S.icon("grid") + "<span>Dashboard</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="labs" href="labs.html">' +
              S.icon("layers") + "<span>Lab Catalog</span>" +
              '<span class="nav-badge" data-count-total>—</span>' +
            "</a>" +
            '<a class="nav-item" data-nav="tracks" href="tracks.html">' +
              S.icon("route") + "<span>Tracks</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="leaderboard" href="leaderboard.html">' +
              S.icon("trophy") + "<span>Leaderboard</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="manual" href="about.html">' +
              S.icon("book") + "<span>Manual</span>" +
            "</a>" +
          "</nav>" +
          '<nav class="nav-group" aria-label="Filter by delivery">' +
            '<span class="nav-label">By delivery</span>' +
            '<a class="nav-item" data-nav="download" href="labs.html?type=download">' +
              S.icon("download") + "<span>Download labs</span>" +
              '<span class="nav-badge" data-count-download>—</span>' +
            "</a>" +
            '<a class="nav-item" data-nav="hosted" href="labs.html?type=hosted">' +
              S.icon("globe") + "<span>Hosted labs</span>" +
              '<span class="nav-badge" data-count-hosted>—</span>' +
            "</a>" +
            '<a class="nav-item" data-nav="challenge" href="labs.html?type=challenge">' +
              S.icon("flag") + "<span>Challenges</span>" +
              '<span class="nav-badge" data-count-challenge>—</span>' +
            "</a>" +
          "</nav>" +
        "</div>" +
        '<div class="sidebar-foot">' +
          '<div class="uplink">' +
            '<span class="dot" data-health-dot></span>' +
            '<span data-health-short>Checking uplink</span>' +
            '<span data-health-latency></span>' +
          "</div>" +
          '<div class="foot-links">' +
            '<a href="about.html">Manual</a>' +
            '<a href="labs.html">Catalog</a>' +
            '<a href="about.html#api">API</a>' +
          "</div>" +
        "</div>" +
      "</aside>"
    );
  }

  function topbarHTML() {
    return (
      '<button class="nav-toggle" type="button" data-nav-toggle aria-label="Open navigation" aria-expanded="false">' +
        S.icon("menu") +
      "</button>" +
      '<form class="global-search" data-search-form role="search">' +
        S.icon("search") +
        '<input type="search" name="q" placeholder="Search the catalog — title, OS, category" ' +
          'autocomplete="off" aria-label="Search the lab catalog" data-search-input>' +
        "<kbd>Ctrl /</kbd>" +
      "</form>" +
      '<div class="top-meta">' +
        '<span class="demo-chip" data-demo-chip>Demo catalog</span>' +
        '<span class="status-chip" data-health-chip>' +
          '<span class="dot"></span><span data-health-text>Uplink</span>' +
        "</span>" +
        '<a class="agent-pill" href="leaderboard.html" data-agent-pill>' +
          '<span data-agent-avatar-pill>' + S.avatar("agent", "sm") + "</span>" +
          '<span class="handle" data-agent-handle-pill>agent</span>' +
          S.icon("chevronDown") +
        "</a>" +
      "</div>"
    );
  }

  function footerHTML() {
    const year = new Date().getFullYear();
    return (
      "<span>© " + year + " Skeler Security · Train on your own terms.</span>" +
      '<div class="f-links">' +
        '<a href="about.html">Manual</a>' +
        '<a href="tracks.html">Tracks</a>' +
        '<a href="about.html#api">API</a>' +
      "</div>"
    );
  }

  function setAvatar(selector, handle, size) {
    document.querySelectorAll(selector).forEach(function (el) {
      el.innerHTML = S.avatar(handle, size);
    });
  }

  function setText(selector, value) {
    document.querySelectorAll(selector).forEach(function (el) {
      el.textContent = value;
    });
  }

  function applyStats(stats) {
    if (!stats) return;
    S.state.stats = stats;
    setText("[data-count-total]", stats.total);
    setText("[data-count-download]", stats.downloads);
    setText("[data-count-hosted]", stats.hosted);
    setText("[data-count-challenge]", stats.challenges);
  }

  function applyProfile(profile) {
    if (!profile) return;
    S.state.profile = profile;
    setAvatar("[data-agent-avatar]", profile.handle, "");
    setAvatar("[data-agent-avatar-pill]", profile.handle, "sm");
    setText("[data-agent-handle]", profile.handle);
    setText("[data-agent-handle-pill]", profile.handle);
    setText("[data-agent-meta]", "Level " + profile.level + " · " + profile.rank + " · " + S.formatXP(profile.xp));
    setText("[data-agent-level]", "LVL " + profile.level);
  }

  function applyHealth(health, latencyMs) {
    S.state.health = health;
    const ok = health && health.database === "up";
    const chip = document.querySelector("[data-health-chip]");
    if (chip) {
      chip.classList.toggle("is-ok", !!ok);
      chip.classList.toggle("is-bad", !ok);
    }
    const dot = document.querySelector("[data-health-dot]");
    if (dot) {
      dot.classList.toggle("ok", !!ok);
      dot.classList.toggle("bad", !ok);
    }
    setText("[data-health-text]", ok ? "Uplink online" : "Uplink degraded");
    setText("[data-health-short]", ok ? "Uplink online" : "Uplink degraded");
    setText("[data-health-latency]", ok && latencyMs ? latencyMs + " ms" : "");
  }

  let inFlight = null;

  async function hydrate() {
    if (inFlight) return inFlight;
    inFlight = (async function () {
      const started = performance.now();
      const results = await Promise.allSettled([
        S.api("/api/stats"),
        S.api("/api/health"),
        S.api("/api/profile"),
      ]);
      const latency = Math.round(performance.now() - started);

      if (results[0].status === "fulfilled") applyStats(results[0].value);
      if (results[1].status === "fulfilled") applyHealth(results[1].value, latency);
      else applyHealth({ database: "down" }, 0);
      if (results[2].status === "fulfilled") applyProfile(results[2].value);

      document.dispatchEvent(new CustomEvent("skeler:shell"));
      inFlight = null;
    })();
    return inFlight;
  }

  function wireSearch() {
    const form = document.querySelector("[data-search-form]");
    if (!form) return;
    const input = form.querySelector("[data-search-input]");
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      const term = (input && input.value || "").trim();
      window.location.href = "labs.html" + S.qs({ q: term });
    });

    document.addEventListener("keydown", function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key === "/") {
        event.preventDefault();
        if (input) {
          input.focus();
          input.select();
        }
      }
      if (event.key === "Escape" && document.activeElement === input) {
        input.blur();
      }
    });
  }

  function wireNav() {
    const toggle = document.querySelector("[data-nav-toggle]");
    const scrim = document.querySelector("[data-scrim]");
    const close = function () {
      document.body.classList.remove("nav-open");
      if (toggle) toggle.setAttribute("aria-expanded", "false");
    };
    if (toggle) {
      toggle.addEventListener("click", function () {
        const open = document.body.classList.toggle("nav-open");
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
      });
    }
    if (scrim) scrim.addEventListener("click", close);
    document.querySelectorAll(".sidebar a").forEach(function (link) {
      link.addEventListener("click", close);
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") close();
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 960) close();
    });
  }

  function markActive(active) {
    let key = active;
    const type = S.param("type", "");
    if (key === "labs" && type) key = type;
    document.querySelectorAll("[data-nav]").forEach(function (link) {
      link.classList.toggle("active", link.getAttribute("data-nav") === key);
    });
  }

  function mountShell(active) {
    const page = document.getElementById("page");
    if (!page) {
      console.error("Skeler shell: <main id=\"page\"> not found.");
      return null;
    }

    const shell = document.createElement("div");
    shell.className = "shell";
    shell.innerHTML = sidebarHTML();

    const scrim = document.createElement("div");
    scrim.className = "nav-scrim";
    scrim.setAttribute("data-scrim", "");

    const main = document.createElement("div");
    main.className = "main";

    const topbar = document.createElement("header");
    topbar.className = "topbar";
    topbar.innerHTML = topbarHTML();

    const footer = document.createElement("footer");
    footer.className = "footer";
    footer.innerHTML = footerHTML();

    main.appendChild(topbar);
    main.appendChild(page);
    main.appendChild(footer);

    shell.appendChild(scrim);
    shell.appendChild(main);
    document.body.insertBefore(shell, document.body.firstChild);

    if (!document.getElementById("toasts")) {
      const toasts = document.createElement("div");
      toasts.id = "toasts";
      toasts.className = "toasts";
      toasts.setAttribute("role", "status");
      toasts.setAttribute("aria-live", "polite");
      document.body.appendChild(toasts);
    }

    if (S.config.demo === false) {
      document.querySelectorAll("[data-demo-chip]").forEach(function (el) {
        el.remove();
      });
    }

    markActive(active);
    wireSearch();
    wireNav();
    S.icons(document);

    document.addEventListener("skeler:progress", function () {
      hydrate();
    });

    hydrate();

    return {
      refresh: hydrate,
      applyProfile: applyProfile,
      applyStats: applyStats,
    };
  }

  S.mountShell = mountShell;
  S.hydrateShell = hydrate;
})();
