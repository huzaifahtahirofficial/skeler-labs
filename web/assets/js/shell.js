/* ==========================================================================
   Skeler Labs — shell.js
   Persistent app chrome: sidebar, topbar, account menu and footer. App pages
   require a signed-in session; pages that pass { public: true } (the manual)
   render a guest shell instead of redirecting to the login screen.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;

  function sidebarHTML(user, guest) {
    const guestNext = encodeURIComponent(
      window.location.pathname.split("/").pop() + window.location.search
    );
    const adminLink = !guest && user.role === "admin"
      ? '<a class="nav-item" data-nav="admin" href="admin.html">' +
          S.icon("lock") + "<span>Admin portal</span>" +
        "</a>"
      : "";

    const agent = guest
      ? '<a class="agent-mini agent-mini-guest" href="login.html?next=' + guestNext + '">' +
          '<span class="agent-mini-mark">' + S.icon("fingerprint") + "</span>" +
          '<span class="agent-mini-info">' +
            "<strong>Guest session</strong>" +
            "<span>Sign in to save progress</span>" +
          "</span>" +
          '<span class="agent-mini-go">' + S.icon("chevronRight") + "</span>" +
        "</a>"
      : '<a class="agent-mini" href="account.html" data-agent-mini>' +
          '<span data-agent-avatar>' + S.avatar(user) + "</span>" +
          '<span class="agent-mini-info">' +
            '<strong data-agent-handle>' + S.escape(user.handle) + "</strong>" +
            '<span data-agent-meta>Level — · Newbie</span>' +
          "</span>" +
          '<span class="tier-tag" data-agent-level>LVL —</span>' +
        "</a>";

    return (
      '<aside class="sidebar" aria-label="Primary navigation">' +
        '<a class="brand" href="index.html" aria-label="Skeler Labs home">' +
          '<span class="brand-mark"><img src="assets/img/plush-mark.png" width="128" height="128" alt="" decoding="async"></span>' +
          '<span class="brand-text"><strong>SKELER</strong><span>LABS</span></span>' +
        "</a>" +
        '<div class="sidebar-scroll">' +
          agent +
          '<nav class="nav-group" aria-label="Platform">' +
            '<span class="nav-label">Platform</span>' +
            '<a class="nav-item" data-nav="dashboard" href="index.html">' +
              S.icon("grid") + "<span>Dashboard</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="onboarding" href="onboarding.html">' +
              S.icon("server") + "<span>Getting started</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="labs" href="labs.html">' +
              S.icon("layers") + "<span>Labs</span>" +
              '<span class="nav-badge" data-count-total>—</span>' +
            "</a>" +
            '<a class="nav-item" data-nav="seasons" href="seasons.html">' +
              S.icon("calendar") + "<span>Seasons</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="tracks" href="tracks.html">' +
              S.icon("route") + "<span>Modules</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="leaderboard" href="leaderboard.html">' +
              S.icon("trophy") + "<span>Leaderboard</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="universities" href="universities.html">' +
              S.icon("cap") + "<span>Universities</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="manual" href="about.html">' +
              S.icon("book") + "<span>Manual</span>" +
            "</a>" +
          "</nav>" +
          '<nav class="nav-group" aria-label="Filter by delivery">' +
            '<span class="nav-label">Categories</span>' +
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
          (adminLink
            ? '<nav class="nav-group" aria-label="Administration">' +
                '<span class="nav-label">Administration</span>' + adminLink +
              "</nav>"
            : "") +
        "</div>" +
        '<div class="sidebar-foot">' +
          '<a class="sidebar-upgrade" data-upgrade-cta href="upgrade.html">' +
            '<span class="sidebar-upgrade-icon">' + S.icon("key") + "</span>" +
            '<span class="sidebar-upgrade-copy"><strong>Go Pro</strong>' +
              '<span data-upgrade-price>500 PKR</span></span>' +
            S.icon("arrowRight", "sidebar-upgrade-go") +
          "</a>" +
          '<div class="uplink">' +
            '<span class="dot" data-health-dot></span>' +
            '<span data-health-short>Checking uplink</span>' +
            '<span data-health-latency></span>' +
          "</div>" +
          '<div class="foot-links">' +
            '<a href="about.html">Manual</a>' +
            '<a href="account.html">Account</a>' +
            '<a href="about.html#api">API</a>' +
          "</div>" +
        "</div>" +
      "</aside>"
    );
  }

  function topbarHTML(user, guest) {
    const guestNext = encodeURIComponent(
      window.location.pathname.split("/").pop() + window.location.search
    );
    const adminLink = !guest && user.role === "admin"
      ? '<a class="menu-item" href="admin.html">' + S.icon("lock") + "Admin portal</a>"
      : "";
    const verifyChip = !guest && !user.emailVerifiedAt
      ? '<a class="verify-chip" data-verify-chip href="account.html#email-verification" ' +
          'title="Confirm your email address">' +
          S.icon("alert") + "<span>Verify email</span>" +
        "</a>"
      : "";
    const account = guest
      ? '<div class="guest-actions">' +
          '<a class="btn btn-sm" href="login.html?next=' + guestNext + '">Sign in</a>' +
          '<a class="btn btn-primary btn-sm" href="login.html?mode=register&next=' + guestNext + '">Create account</a>' +
        "</div>"
      : '<div class="account-menu" data-account-menu>' +
          '<button class="agent-pill" type="button" data-account-toggle aria-haspopup="menu" aria-expanded="false">' +
            '<span data-agent-avatar-pill>' + S.avatar(user, "sm") + "</span>" +
            '<span class="handle" data-agent-handle-pill>' + S.escape(user.handle) + "</span>" +
            S.icon("chevronDown") +
          "</button>" +
          '<div class="menu-pop" data-account-pop hidden role="menu">' +
            '<div class="menu-id">' +
              '<strong data-agent-handle-menu>' + S.escape(user.handle) + "</strong>" +
              "<span>" + S.escape(user.email) + "</span>" +
            "</div>" +
            '<a class="menu-item" href="account.html" role="menuitem">' + S.icon("fingerprint") + "Account settings</a>" +
            adminLink +
            '<button class="menu-item danger" type="button" data-signout role="menuitem">' + S.icon("external") + "Sign out</button>" +
          "</div>" +
        "</div>";
    return (
      '<button class="nav-toggle" type="button" data-nav-toggle aria-label="Open navigation" aria-expanded="false">' +
        S.icon("menu") +
      "</button>" +
      '<form class="global-search" data-search-form role="search">' +
        S.icon("search") +
        '<input type="search" name="q" placeholder="Search labs, categories, platforms" ' +
          'autocomplete="off" aria-label="Search the lab catalog" data-search-input>' +
        "<kbd>Ctrl /</kbd>" +
      "</form>" +
      '<div class="top-meta">' +
        '<span class="season-chip" data-season-chip>' + S.icon("spark") +
          '<span data-season-name>' + S.escape(S.config.season || "Season 01") + "</span>" +
        "</span>" +
        '<span class="status-chip" data-health-chip>' +
          '<span class="dot"></span><span data-health-text>Uplink</span>' +
        "</span>" +
        verifyChip +
        '<a class="upgrade-chip" data-upgrade-cta href="upgrade.html">' +
          S.icon("key") + "<span>Upgrade</span>" +
          '<strong data-upgrade-price>500 PKR</strong>' +
        "</a>" +
        account +
      "</div>"
    );
  }

  function footerHTML() {
    const year = new Date().getFullYear();
    return (
      "<span>© " + year + " Skeler Security · Train on your own terms.</span>" +
      '<div class="f-links">' +
        '<a href="about.html">Manual</a>' +
        '<a href="seasons.html">Seasons</a>' +
        '<a href="tracks.html">Modules</a>' +
        '<a href="universities.html">Universities</a>' +
        '<a href="account.html">Account</a>' +
        '<a href="about.html#api">API</a>' +
      "</div>"
    );
  }

  function setAvatar(selector, subject, size) {
    document.querySelectorAll(selector).forEach(function (el) {
      el.innerHTML = S.avatar(subject, size);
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
    setAvatar("[data-agent-avatar]", profile, "");
    setAvatar("[data-agent-avatar-pill]", profile, "sm");
    setText("[data-agent-handle]", profile.handle);
    setText("[data-agent-handle-pill]", profile.handle);
    setText("[data-agent-meta]", "Level " + profile.level + " · " + S.rankLabel(profile) + " · " + S.formatXP(profile.xp));
    setText("[data-agent-level]", "LVL " + profile.level);
  }

  function applySeasons(seasons) {
    const items = (seasons && seasons.items) || [];
    S.state.seasons = items;
    const active = items.filter(function (season) { return season.isActive; })[0];
    if (!active) return;
    setText("[data-season-name]", active.name);
    const chip = document.querySelector("[data-season-chip]");
    if (chip) chip.setAttribute("title", active.tagline || active.name);
  }

  function applyPlans(plans) {
    S.state.plans = (plans && plans.items) || [];
    const price = S.planPrice(S.proPlan());
    document.querySelectorAll("[data-upgrade-price]").forEach(function (el) {
      el.textContent = price.price;
    });
  }

  // Paid accounts and admins do not see the upgrade call to action. The same
  // markup is rendered everywhere so a single toggle keeps the chrome in sync
  // after the session refreshes.
  function applyPlanChrome(user) {
    const premium = S.premiumActive(user);
    document.querySelectorAll("[data-upgrade-cta]").forEach(function (el) {
      el.hidden = premium;
    });
  }

  // The cached session paints the chip immediately; this keeps it honest after
  // the fresh /api/auth/me response lands.
  function applyVerifyChrome(user) {
    document.querySelectorAll("[data-verify-chip]").forEach(function (el) {
      el.hidden = !user || Boolean(user.emailVerifiedAt);
    });
  }

  function applyHealth(health, latencyMs) {    S.state.health = health;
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
    setText("[data-health-text]", ok ? "Online" : "Degraded");
    setText("[data-health-short]", ok ? "Uplink online" : "Uplink degraded");
    setText("[data-health-latency]", ok && latencyMs ? latencyMs + " ms" : "");
  }

  let inFlight = null;

  async function hydrate() {
    if (inFlight) return inFlight;
    inFlight = (async function () {
      const started = performance.now();
      const signedIn = Boolean(S.session());
      const requests = [
        S.api("/api/stats"),
        S.api("/api/health"),
        S.api("/api/seasons"),
        S.api("/api/plans"),
      ];
      if (signedIn) requests.push(S.api("/api/profile"));
      const results = await Promise.allSettled(requests);
      const latency = Math.round(performance.now() - started);

      if (results[0].status === "fulfilled") applyStats(results[0].value);
      if (results[1].status === "fulfilled") applyHealth(results[1].value, latency);
      else applyHealth({ database: "down" }, 0);
      if (results[2].status === "fulfilled") applySeasons(results[2].value);
      if (results[3].status === "fulfilled") applyPlans(results[3].value);
      if (signedIn && results[4] && results[4].status === "fulfilled") {
        applyProfile(results[4].value);
      }
      if (signedIn) {
        try {
          const me = await S.api("/api/auth/me", { skipAuthRedirect: true });
          if (me && me.user) {
            S.updateUser(me.user);
            applyPlanChrome(me.user);
            applyVerifyChrome(me.user);
          }
        } catch (err) {
          /* the cached session stays authoritative while the API is unreachable */
        }
      }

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
      if (window.innerWidth > 1024) close();
    });
  }

  function wireAccountMenu() {
    const wrap = document.querySelector("[data-account-menu]");
    if (!wrap) return;
    const toggle = wrap.querySelector("[data-account-toggle]");
    const pop = wrap.querySelector("[data-account-pop]");
    const close = function () {
      if (!pop || pop.hidden) return;
      pop.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    };
    const open = function () {
      pop.hidden = false;
      toggle.setAttribute("aria-expanded", "true");
      const first = pop.querySelector("a,button");
      if (first) first.focus();
    };
    toggle.addEventListener("click", function (event) {
      event.stopPropagation();
      if (pop.hidden) open(); else close();
    });
    document.addEventListener("click", function (event) {
      if (!wrap.contains(event.target)) close();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") close();
    });
    const signout = wrap.querySelector("[data-signout]");
    if (signout) {
      signout.addEventListener("click", function () {
        signout.disabled = true;
        S.logout();
      });
    }
  }

  function markActive(active) {
    let key = active;
    const type = S.param("type", "");
    if (key === "labs" && type) key = type;
    document.querySelectorAll("[data-nav]").forEach(function (link) {
      link.classList.toggle("active", link.getAttribute("data-nav") === key);
    });
  }

  function mountShell(active, options) {
    const isPublic = Boolean(options && options.public);
    const session = isPublic ? S.session() : S.requireAuth();
    if (!session && !isPublic) return null;

    const guest = !session;
    const user = session ? session.user : { handle: "guest", email: "", role: "guest" };
    S.state.user = user;
    if (guest) document.body.classList.add("is-guest");

    const page = document.getElementById("page");
    if (!page) {
      console.error("Skeler shell: <main id=\"page\"> not found.");
      return null;
    }

    const shell = document.createElement("div");
    shell.className = "shell";
    shell.innerHTML = sidebarHTML(user, guest);

    const scrim = document.createElement("div");
    scrim.className = "nav-scrim";
    scrim.setAttribute("data-scrim", "");

    const main = document.createElement("div");
    main.className = "main";

    const topbar = document.createElement("header");
    topbar.className = "topbar";
    topbar.innerHTML = topbarHTML(user, guest);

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
    wireAccountMenu();
    applyPlanChrome(user);
    applyVerifyChrome(guest ? null : user);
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
