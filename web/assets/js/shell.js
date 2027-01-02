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
      window.location.pathname + window.location.search
    );
    const adminLink = !guest && user.role === "admin"
      ? '<a class="nav-item" data-nav="admin" href="/admin">' +
          S.icon("lock") + "<span>Admin portal</span>" +
        "</a>"
      : "";

    const agent = guest
      ? '<a class="agent-mini agent-mini-guest" href="/login?next=' + guestNext + '">' +
          '<span class="agent-mini-mark">' + S.icon("fingerprint") + "</span>" +
          '<span class="agent-mini-info">' +
            "<strong>Guest session</strong>" +
            "<span>Sign in to save progress</span>" +
          "</span>" +
          '<span class="agent-mini-go">' + S.icon("chevronRight") + "</span>" +
        "</a>"
      : '<a class="agent-mini" href="/account" data-agent-mini>' +
          '<span data-agent-avatar>' + S.avatar(user) + "</span>" +
          '<span class="agent-mini-info">' +
            '<strong data-agent-handle>' + S.escape(user.handle) + "</strong>" +
            '<span data-agent-meta>Level — · Newbie</span>' +
          "</span>" +
          '<span class="tier-tag" data-agent-level>LVL —</span>' +
        "</a>";

    return (
      '<aside class="sidebar" aria-label="Primary navigation">' +
        '<a class="brand" href="/" aria-label="Skeler Labs home">' +
          '<span class="brand-mark"><img src="/assets/img/plush-mark.png" width="128" height="128" alt="" decoding="async"></span>' +
          '<span class="brand-text"><strong>SKELER</strong><span>LABS</span></span>' +
        "</a>" +
        '<div class="sidebar-scroll">' +
          agent +
          '<nav class="nav-group" aria-label="Platform">' +
            '<span class="nav-label">Platform</span>' +
            '<a class="nav-item" data-nav="dashboard" href="/">' +
              S.icon("grid") + "<span>Dashboard</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="onboarding" href="/onboarding">' +
              S.icon("server") + "<span>Getting started</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="labs" href="/labs">' +
              S.icon("layers") + "<span>Labs</span>" +
              '<span class="nav-badge" data-count-total>—</span>' +
            "</a>" +
            '<a class="nav-item" data-nav="roadmap" href="/roadmap">' +
              S.icon("route") + "<span>Roadmap</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="tracks" href="/tracks">' +
              S.icon("cap") + "<span>Modules</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="leaderboard" href="/leaderboard">' +
              S.icon("trophy") + "<span>Leaderboard</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="manual" href="/about">' +
              S.icon("book") + "<span>Manual</span>" +
            "</a>" +
          "</nav>" +
          '<nav class="nav-group" aria-label="Filter by delivery">' +
            '<span class="nav-label">Categories</span>' +
            '<a class="nav-item" data-nav="download" href="/labs?type=download">' +
              S.icon("download") + "<span>Download labs</span>" +
              '<span class="nav-badge" data-count-download>—</span>' +
            "</a>" +
            '<a class="nav-item" data-nav="hosted" href="/labs?type=hosted">' +
              S.icon("globe") + "<span>Hosted labs</span>" +
              '<span class="nav-badge" data-count-hosted>—</span>' +
            "</a>" +
            '<a class="nav-item" data-nav="challenge" href="/labs?type=challenge">' +
              S.icon("flag") + "<span>Challenges</span>" +
              '<span class="nav-badge" data-count-challenge>—</span>' +
            "</a>" +
          "</nav>" +
          '<nav class="nav-group" aria-label="Programs">' +
            '<span class="nav-label">Programs</span>' +
            '<a class="nav-item" data-nav="exams" href="/exams">' +
              S.icon("flag") + "<span>Certification Exams</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="advance-labs" href="/advance-labs">' +
              S.icon("terminal") + "<span>Advance Labs</span>" +
            "</a>" +
            '<a class="nav-item" data-nav="enterprise-environments" href="/enterprise-environments">' +
              S.icon("building") + "<span>Enterprise Environments</span>" +
            "</a>" +
          "</nav>" +
          (adminLink
            ? '<nav class="nav-group" aria-label="Administration">' +
                '<span class="nav-label">Administration</span>' + adminLink +
              "</nav>"
            : "") +
          (guest
            ? ""
            : '<nav class="nav-group" aria-label="Organizations">' +
                '<span class="nav-label">Organizations</span>' +
                '<a class="nav-item" data-nav="corporate-launcher" href="/corporate-launcher">' +
                  S.icon("building") + "<span>Corporate</span>" +
                "</a>" +
                '<a class="nav-item" data-nav="university-launcher" href="/university-launcher">' +
                  S.icon("cap") + "<span>University</span>" +
                "</a>" +
              "</nav>") +
        "</div>" +
        '<div class="sidebar-foot">' +
          '<a class="sidebar-upgrade" data-upgrade-cta href="/upgrade">' +
            '<span class="sidebar-upgrade-icon">' + S.emoji("ticket") + "</span>" +
            '<span class="sidebar-upgrade-copy"><strong>Go Pro</strong>' +
              '<span data-upgrade-price data-upgrade-price-long>$4 / month · PKR 1,000</span></span>' +
            S.icon("arrowRight", "sidebar-upgrade-go") +
          "</a>" +
        "</div>" +
      "</aside>"
    );
  }

  function topbarHTML(user, guest) {
    const guestNext = encodeURIComponent(
      window.location.pathname + window.location.search
    );
    const adminLink = !guest && user.role === "admin"
      ? '<a class="menu-item" href="/admin">' + S.emoji("crown") + "Admin portal</a>"
      : "";
    const verifyChip = !guest && !user.emailVerifiedAt
      ? '<button type="button" class="verify-chip" data-verify-chip ' +
          'title="Confirm your email address">' +
          S.emoji("alert") + "<span>Verify email</span>" +
        "</button>"
      : "";
    const vpnRows = !guest
      ? '<button class="connect-row" type="button" data-connect-vpn="udp" role="menuitem">' +
          '<span class="connect-row-icon">' + S.icon("shield") + "</span>" +
          '<span class="connect-row-copy"><strong>VPN profile · UDP</strong>' +
            "<span>OpenVPN · port 1194</span></span>" +
          '<span class="connect-row-tag">Download</span>' +
        "</button>" +
        '<button class="connect-row" type="button" data-connect-vpn="tcp" role="menuitem">' +
          '<span class="connect-row-icon">' + S.icon("shield") + "</span>" +
          '<span class="connect-row-copy"><strong>VPN profile · TCP</strong>' +
            "<span>OpenVPN · port 443</span></span>" +
          '<span class="connect-row-tag">Download</span>' +
        "</button>"
      : '<a class="connect-row" href="/login?next=' + guestNext + '" role="menuitem">' +
          '<span class="connect-row-icon">' + S.icon("shield") + "</span>" +
          '<span class="connect-row-copy"><strong>VPN profile</strong>' +
            "<span>Sign in to download OpenVPN profiles</span></span>" +
          '<span class="connect-row-tag is-muted">Sign in</span>' +
        "</a>";
    const connect =
      '<div class="connect-menu" data-connect-menu>' +
        '<button class="connect-btn" type="button" data-connect-toggle ' +
          'aria-haspopup="menu" aria-expanded="false" aria-label="Connection options" title="Connection options">' +
          '<span class="dot" data-connect-dot></span>' +
          "<span>Connect</span>" +
          S.icon("chevronDown") +
        "</button>" +
        '<div class="menu-pop connect-pop" data-connect-pop hidden role="menu">' +
          '<div class="connect-status">' +
            '<span class="dot" data-connect-dot></span>' +
            '<span class="connect-status-copy">' +
              '<strong data-connect-state>Checking uplink</strong>' +
              "<span>API status</span>" +
            "</span>" +
          "</div>" +
          '<a class="connect-row" href="/labs?type=hosted" role="menuitem">' +
            '<span class="connect-row-icon">' + S.icon("globe") + "</span>" +
            '<span class="connect-row-copy"><strong>Hosted labs</strong>' +
              "<span>Browser web labs and VPN targets</span></span>" +
            '<span class="connect-row-tag">Ready</span>' +
          "</a>" +
          vpnRows +
        "</div>" +
      "</div>";
    const submitFlag = !guest
      ? '<button class="btn btn-sm top-flag" type="button" data-submit-flag>' +
          S.icon("flag") + '<span class="top-flag-label">Submit flag</span>' +
        "</button>"
      : "";
    const account = guest
      ? '<div class="guest-actions">' +
          '<a class="btn btn-sm" href="/login?next=' + guestNext + '">Sign in</a>' +
          '<a class="btn btn-primary btn-sm" href="/login?mode=register&next=' + guestNext + '">Create account</a>' +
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
            '<a class="menu-item" href="/account" role="menuitem">' + S.icon("fingerprint") + "Account settings</a>" +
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
        connect +
        verifyChip +
        submitFlag +
        '<a class="upgrade-chip" data-upgrade-cta href="/upgrade">' +
          S.emoji("ticket") + "<span>Upgrade</span>" +
          '<strong data-upgrade-price>$4</strong>' +
        "</a>" +
        account +
      "</div>"
    );
  }

  function footerHTML() {
    const year = new Date().getFullYear();
    return (
      '<div class="f-meta">' +
        "<span>© " + year + " Skeler Security · Train on your own terms.</span>" +
        '<span class="iso-claim" title="Self-attested alignment. No external auditor has reviewed this platform.">' +
          S.icon("shield") + "<span>ISO/IEC 27001:2022 aligned</span>" +
        "</span>" +
      "</div>" +
      '<div class="f-links">' +
        '<a href="/about">Manual</a>' +
        '<a href="/roadmap">Roadmap</a>' +
        '<a href="/tracks">Modules</a>' +
        '<a href="/exams">Certification Exams</a>' +
        '<a href="/advance-labs">Advance Labs</a>' +
        '<a href="/enterprise-environments">Enterprise Environments</a>' +
        '<a href="/universities">Universities &amp; companies</a>' +
        '<a href="/account">Account</a>' +
        '<a href="/leaderboard">Leaderboard</a>' +
      "</div>" +
      '<div class="f-links f-legal">' +
        '<a href="/terms">Terms</a>' +
        '<a href="/privacy">Privacy</a>' +
        '<a href="/data-protection">Data Protection</a>' +
        '<a href="/cookies">Cookies</a>' +
        '<a href="/acceptable-use">Acceptable Use</a>' +
        '<a href="/refunds">Payments &amp; Refunds</a>' +
        '<button class="link-btn" type="button" data-cookie-settings>Manage cookies</button>' +
      "</div>"
    );
  }

  function wireCookieSettings() {
    document.querySelectorAll("[data-cookie-settings]").forEach(function (el) {
      if (el.dataset.cookieWired) return;
      el.dataset.cookieWired = "1";
      el.addEventListener("click", function () {
        if (window.Cookiebot && typeof window.Cookiebot.show === "function") {
          window.Cookiebot.show();
          return;
        }
        S.toast("Consent service not loaded yet — try again in a moment.", "warn");
      });
    });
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

  function applyPlans(plans) {
    S.state.plans = (plans && plans.items) || [];
    const price = S.planPrice(S.proPlan());
    document.querySelectorAll("[data-upgrade-price]").forEach(function (el) {
      el.textContent = el.hasAttribute("data-upgrade-price-long") ? price.both : price.price;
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

  function applyHealth(health) {
    S.state.health = health;
    const ok = health && health.database === "up";
    document.querySelectorAll("[data-connect-dot]").forEach(function (el) {
      el.classList.toggle("ok", !!ok);
      el.classList.toggle("bad", !ok);
    });
    setText("[data-connect-state]", ok ? "Uplink online" : "Uplink degraded");
    const menu = document.querySelector("[data-connect-menu]");
    if (menu) menu.classList.toggle("is-bad", !ok);
  }

  let inFlight = null;

  async function hydrate() {
    if (inFlight) return inFlight;
    inFlight = (async function () {
      const signedIn = Boolean(S.session());
      const requests = [
        S.api("/api/stats"),
        S.api("/api/health"),
        S.api("/api/plans"),
      ];
      if (signedIn) requests.push(S.api("/api/profile"));
      const results = await Promise.allSettled(requests);

      if (results[0].status === "fulfilled") applyStats(results[0].value);
      if (results[1].status === "fulfilled") applyHealth(results[1].value);
      else applyHealth({ database: "down" });
      if (results[2].status === "fulfilled") applyPlans(results[2].value);
      if (signedIn && results[3] && results[3].status === "fulfilled") {
        applyProfile(results[3].value);
      }
      if (signedIn) {
        try {
          const me = await S.api("/api/auth/me", { skipAuthRedirect: true });
          if (me && me.user) {
            const merged = Object.assign({}, me.user, { workspace: me.workspace || null });
            S.updateUser(merged);
            S.state.user = merged;
            applyPlanChrome(merged);
            applyVerifyChrome(merged);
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
      window.location.href = "/labs" + S.qs({ q: term });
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

  async function downloadConnectProfile(button, transport) {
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

  function wireConnect() {
    const wrap = document.querySelector("[data-connect-menu]");
    if (!wrap) return;
    const toggle = wrap.querySelector("[data-connect-toggle]");
    const pop = wrap.querySelector("[data-connect-pop]");
    if (!toggle || !pop) return;
    const close = function () {
      if (pop.hidden) return;
      pop.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    };
    toggle.addEventListener("click", function (event) {
      event.stopPropagation();
      const open = pop.hidden;
      pop.hidden = !open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) {
        const first = pop.querySelector("a,button");
        if (first) first.focus();
      }
    });
    pop.addEventListener("click", function (event) {
      const vpn = event.target.closest("[data-connect-vpn]");
      if (!vpn || vpn.disabled) return;
      event.preventDefault();
      downloadConnectProfile(vpn, vpn.getAttribute("data-connect-vpn"));
    });
    document.addEventListener("click", function (event) {
      if (!wrap.contains(event.target)) close();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") close();
    });
  }

  /* ------------------------------------------------------------ submit flag */

  let flagLabs = null;

  // Runnable targets validate the per-session proof; everything else that is
  // not a standalone challenge carries two hashes and needs an explicit stage.
  function labNeedsStage(lab) {
    return Boolean(lab) && !lab.runnable && lab.labType !== "challenge";
  }

  function flagOption(lab) {
    const title = S.labTitle ? S.labTitle(lab) : lab.title;
    return '<option value="' + S.escape(lab.slug) + '">' + S.escape(title) + "</option>";
  }

  function loadFlagLabs() {
    if (flagLabs) return Promise.resolve(flagLabs);
    return S.api("/api/labs" + S.qs({ limit: 200 })).then(function (data) {
      flagLabs = (data.items || []).filter(function (lab) {
        return !lab.solved;
      }).sort(function (a, b) {
        return String(a.title).localeCompare(String(b.title));
      });
      return flagLabs;
    });
  }

  async function openFlagModal() {
    if (document.querySelector("[data-flag-modal]")) return;
    if (!S.session()) {
      window.location.href = "/login?next=" +
        encodeURIComponent(window.location.pathname + window.location.search);
      return;
    }

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.setAttribute("data-flag-modal", "");
    scrim.innerHTML =
      '<form class="modal-card is-wide flag-submit-card" data-flag-form role="dialog" aria-modal="true" ' +
        'aria-labelledby="flag-submit-title">' +
        '<div class="modal-head">' +
          "<div>" +
            '<div class="eyebrow">Flags <span class="slash">/</span> Submit</div>' +
            '<h3 id="flag-submit-title">Submit a flag</h3>' +
          "</div>" +
          '<button class="icon-btn" type="button" data-flag-close aria-label="Close dialog">' +
            S.icon("x") +
          "</button>" +
        "</div>" +
        '<p class="modal-lead">Choose the lab, then paste the flag exactly as issued.</p>' +
        '<div class="modal-form">' +
          '<label class="field-label" for="global-flag-lab">Lab</label>' +
          '<select class="select" id="global-flag-lab" data-flag-lab>' +
            '<option value="">Loading labs…</option>' +
          "</select>" +
          '<div data-flag-stage-wrap hidden>' +
            '<span class="field-label">Flag type</span>' +
            '<div class="seg" role="group" aria-label="Flag type">' +
              '<button type="button" class="active" data-flag-stage="user">User flag</button>' +
              '<button type="button" data-flag-stage="root">Root flag</button>' +
            "</div>" +
          "</div>" +
          '<label class="field-label" for="global-flag-value">Flag</label>' +
          '<input class="input" id="global-flag-value" data-flag-value type="text" ' +
            'placeholder="SKLER{...}" autocomplete="off" spellcheck="false" required>' +
          '<div class="form-msg" data-flag-msg role="status"></div>' +
          '<button class="btn btn-primary btn-block" type="submit" data-flag-submit disabled>' +
            S.icon("flag") + "Submit flag" +
          "</button>" +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const modal = scrim.querySelector("[data-flag-form]");
    const select = modal.querySelector("[data-flag-lab]");
    const stageWrap = modal.querySelector("[data-flag-stage-wrap]");
    const flagInput = modal.querySelector("[data-flag-value]");
    const msg = modal.querySelector("[data-flag-msg]");
    const submit = modal.querySelector("[data-flag-submit]");
    const trigger = document.querySelector("[data-submit-flag]");
    let stage = "user";

    const show = function (kind, text) {
      msg.className = "form-msg show " + kind;
      msg.textContent = text;
    };

    const close = function () {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
      if (trigger) trigger.focus();
    };
    const onKey = function (event) {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim) close();
    });
    modal.querySelector("[data-flag-close]").addEventListener("click", close);

    const syncStage = function () {
      const lab = flagLabs ? flagLabs.filter(function (item) {
        return item.slug === select.value;
      })[0] : null;
      const dual = labNeedsStage(lab);
      stageWrap.hidden = !dual;
      stage = dual ? "user" : "";
      modal.querySelectorAll("[data-flag-stage]").forEach(function (button) {
        button.classList.toggle("active", dual && button.getAttribute("data-flag-stage") === "user");
      });
      flagInput.placeholder = dual ? "SKLER{user...}" : "SKLER{...}";
    };
    select.addEventListener("change", syncStage);
    modal.querySelectorAll("[data-flag-stage]").forEach(function (button) {
      button.addEventListener("click", function () {
        stage = button.getAttribute("data-flag-stage");
        modal.querySelectorAll("[data-flag-stage]").forEach(function (other) {
          other.classList.toggle("active", other === button);
        });
        flagInput.placeholder = stage === "root" ? "SKLER{root...}" : "SKLER{user...}";
        flagInput.focus();
      });
    });

    modal.addEventListener("submit", async function (event) {
      event.preventDefault();
      const slug = select.value;
      const value = flagInput.value.trim();
      if (!slug) {
        show("bad", "Choose a lab first.");
        return;
      }
      if (!value) {
        show("bad", "Enter a flag first.");
        flagInput.focus();
        return;
      }

      const original = submit.innerHTML;
      submit.disabled = true;
      submit.textContent = "Checking…";
      msg.className = "form-msg";
      msg.textContent = "";

      try {
        const payload = { flag: value };
        if (stage) payload.stage = stage;
        const result = await S.api("/api/labs/" + encodeURIComponent(slug) + "/submit", {
          method: "POST",
          body: JSON.stringify(payload),
        });

        if (result.completed) {
          const xp = Number(result.pointsAwarded) || 0;
          show("ok", (result.message || "Flag accepted.") + (xp ? " +" + xp + " XP." : ""));
          S.toast(xp ? "Lab solved — " + S.formatXP(xp) + " awarded." : "Flag accepted — lab solved.", "ok");
          flagLabs = null;
          S.emitProgress();
          window.setTimeout(close, 1200);
          return;
        }

        show("ok", result.message || "User flag accepted. Root flag next.");
        S.toast("User flag accepted — root flag next.", "ok");
        flagLabs = null;
        flagInput.value = "";
        submit.disabled = false;
        submit.innerHTML = original;
        S.icons(submit);
        flagInput.focus();
      } catch (err) {
        if (err.status === 409) flagLabs = null;
        show("bad", err.status === 422
          ? "Flag rejected. Check the format and try again."
          : err.message || "Could not submit that flag.");
        submit.disabled = false;
        submit.innerHTML = original;
        S.icons(submit);
        flagInput.focus();
      }
    });

    try {
      const labs = await loadFlagLabs();
      if (!labs.length) {
        select.innerHTML = '<option value="">No unsolved labs</option>';
        show("bad", "Every lab on this account is already solved.");
        return;
      }
      select.innerHTML = labs.map(flagOption).join("");
      syncStage();
      submit.disabled = false;
      flagInput.focus();
    } catch (err) {
      select.innerHTML = '<option value="">Catalog unavailable</option>';
      show("bad", err.message || "Could not load the lab list.");
    }
  }

  function wireFlagSubmit() {
    const trigger = document.querySelector("[data-submit-flag]");
    if (!trigger) return;
    trigger.addEventListener("click", openFlagModal);
  }

  function openVerifyModal() {
    const account = S.currentUser() || {};
    if (account.emailVerifiedAt) {
      applyVerifyChrome(account);
      S.toast("This address is already confirmed.", "ok");
      return;
    }
    const email = account.email || "your inbox";

    const dialog = S.openDialog(
      '<div class="modal-head">' +
        '<div><div class="eyebrow">Account <span class="slash">/</span> Email</div>' +
        "<h3>Verify your email</h3></div>" +
        '<button class="icon-btn" type="button" data-verify-close aria-label="Close">' + S.icon("x") + "</button>" +
      "</div>" +
      '<p class="modal-lead">Send a fresh confirmation link to <strong>' + S.escape(email) +
        "</strong>. Confirming the address unlocks payment receipts and account notices.</p>" +
      '<div class="verify-modal-state" data-verify-state role="status" aria-live="polite">' +
        '<span class="verify-modal-icon" data-verify-icon>' + S.emoji("verifyPulse") + "</span>" +
        '<div><strong data-verify-title>Address not confirmed</strong>' +
          '<span data-verify-copy>Links are single-use and expire if left unused. Check spam if one does not arrive.</span>' +
        "</div>" +
      "</div>" +
      '<div class="modal-form">' +
        '<button class="btn btn-primary btn-block" type="button" data-verify-send>' +
          S.emoji("verifyPulse") + "Send verification email</button>" +
        '<a class="btn btn-sm btn-ghost btn-block" href="/account#email-verification">Open account settings</a>' +
      "</div>"
    );

    const card = dialog.card;
    const sendBtn = card.querySelector("[data-verify-send]");
    const stateEl = card.querySelector("[data-verify-state]");
    const iconEl = card.querySelector("[data-verify-icon]");
    const titleEl = card.querySelector("[data-verify-title]");
    const copyEl = card.querySelector("[data-verify-copy]");

    card.querySelector("[data-verify-close]").addEventListener("click", function () { dialog.close(); });

    function setState(kind, iconName, title, copy) {
      stateEl.className = "verify-modal-state" + (kind ? " is-" + kind : "");
      iconEl.innerHTML = S.emoji(iconName);
      titleEl.textContent = title;
      copyEl.textContent = copy;
    }

    sendBtn.addEventListener("click", async function () {
      sendBtn.disabled = true;
      sendBtn.innerHTML = S.emoji("loading") + "Sending…";
      setState("busy", "loading", "Sending confirmation link", "Delivering to " + email + "…");
      try {
        const data = await S.api("/api/auth/verification/resend", { method: "POST" });
        const refreshed = data && data.user;
        if (refreshed) {
          S.updateUser(refreshed);
          S.state.user = refreshed;
          applyVerifyChrome(refreshed);
        }
        const message = (data && data.message) || "Verification email sent.";
        setState("ok", "verifiedPulse", "Confirmation link sent", message + " Check your inbox and spam folder.");
        S.toast("Verification email sent. Check your inbox and spam folder.", "ok");
        sendBtn.innerHTML = S.emoji("verify") + "Send another email";
      } catch (err) {
        const message = (err && err.message) || "Could not send the verification email.";
        setState("bad", "alert", "Email not sent", message);
        sendBtn.innerHTML = S.emoji("verifyPulse") + "Try again";
      } finally {
        sendBtn.disabled = false;
      }
    });
  }

  function wireVerify() {
    document.querySelectorAll("[data-verify-chip]").forEach(function (el) {
      el.addEventListener("click", openVerifyModal);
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
    wireConnect();
    wireFlagSubmit();
    wireVerify();
    wireCookieSettings();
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
