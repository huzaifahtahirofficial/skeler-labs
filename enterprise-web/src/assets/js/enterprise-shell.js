/* ==========================================================================
   Skeler Enterprise — enterprise-shell.js
   Chrome for the organization console. The landing chooser uses a single
   product bar; the university/corporate workspace is a full-height app frame
   whose sidebar carries the brand, organization switcher, navigation, batch
   tiles and account. Links that belong to the consumer app (labs, global
   leaderboard, legal pages) open on the main domain instead of dead-ending
   on this deployment.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const MAIN_APP = String((S.config && S.config.mainApp) || "").replace(/\/+$/, "") ||
    "https://app.skelersecurity.space";

  // Root-relative paths that this deployment actually serves.
  const OWN_PATHS = {
    "/login": true,
    "/login.html": true,
    "/auth-callback": true,
    "/auth-callback.html": true,
    "/university": true,
    "/university.html": true,
    "/corporate": true,
    "/corporate.html": true,
    "/config.js": true,
    "/robots.txt": true,
    "/favicon-32.png": true,
    "/favicon-192.png": true,
    "/favicon.svg": true,
    "/apple-touch-icon.png": true,
  };

  let chromeMounted = false;
  let observer = null;

  function mainAppURL(path) {
    const suffix = String(path || "/");
    return MAIN_APP + (suffix.charAt(0) === "/" ? suffix : "/" + suffix);
  }

  function ownPath(pathname) {
    if (pathname === "/" || pathname === "/index.html") return true;
    if (pathname.indexOf("/assets/") === 0) return true;
    return Boolean(OWN_PATHS[pathname]);
  }

  /* ------------------------------------------------------------- top bar */

  function accountHTML(user) {
    if (!user) return "";
    const name = user.handle || user.email || "Account";
    return (
      '<span class="ent-user">' + S.avatar(user) +
        '<span class="ent-user-name">' + S.escape(name) + "</span>" +
      "</span>" +
      '<button type="button" class="ent-signout" data-ent-signout>' +
        S.icon("external") + "<span>Sign out</span>" +
      "</button>"
    );
  }

  function barHTML(active) {
    const consoleActive = active === "console";
    return (
      '<a class="brand" href="/" aria-label="Skeler Enterprise console home">' +
        '<span class="brand-mark"><img src="assets/img/plush-mark.png" width="128" height="128" alt="" decoding="async"></span>' +
        '<span class="brand-text"><strong>SKELER</strong><span>ENTERPRISE</span></span>' +
      "</a>" +
      '<nav class="ent-nav" aria-label="Enterprise console">' +
        '<a class="ent-nav-item' + (consoleActive ? " is-active" : "") + '" href="/">' +
          S.icon("grid") + "<span>Console</span>" +
        "</a>" +
        '<a class="ent-nav-item" href="' + mainAppURL("/") + '">' +
          "<span>Skeler Labs</span>" + S.icon("external", "ent-nav-out") +
        "</a>" +
      "</nav>" +
      '<div class="ent-account" data-ent-account aria-live="polite"></div>'
    );
  }

  function hydrate() {
    const slot = document.querySelector("[data-ent-account]");
    if (slot) {
      const session = S.session();
      slot.innerHTML = accountHTML(session && session.user);
      S.icons(slot);
    }
    if (document.body.classList.contains("ent-workspace")) decorateWorkspace();
  }

  /* --------------------------------------------------------- link routing */

  function rewriteAnchor(anchor) {
    if (!anchor || anchor.nodeType !== 1) return;
    const raw = anchor.getAttribute("href");
    if (!raw || raw.charAt(0) !== "/" || raw.charAt(1) === "/") return;
    let target;
    try {
      target = new URL(raw, window.location.origin);
    } catch (err) {
      return;
    }
    if (target.origin !== window.location.origin) return;
    if (ownPath(target.pathname)) return;
    anchor.setAttribute("href", MAIN_APP + target.pathname + target.search + target.hash);
  }

  function scanLinks(root) {
    const scope = root && root.nodeType === 1 ? root : document;
    if (scope.matches && scope.matches("a[href]")) rewriteAnchor(scope);
    if (scope.querySelectorAll) {
      scope.querySelectorAll("a[href]").forEach(rewriteAnchor);
    }
  }

  function observeLinks() {
    scanLinks(document);
    if (observer || typeof MutationObserver !== "function" || !document.body) return;
    observer = new MutationObserver(function (mutations) {
      for (let i = 0; i < mutations.length; i++) {
        const mutation = mutations[i];
        if (mutation.type === "attributes") {
          rewriteAnchor(mutation.target);
          continue;
        }
        for (let j = 0; j < mutation.addedNodes.length; j++) {
          const node = mutation.addedNodes[j];
          if (node.nodeType === 1) scanLinks(node);
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href"],
    });
  }

  /* ------------------------------------------------------ workspace frame */

  function mountWorkspaceChrome() {
    const page = document.getElementById("page");
    if (!page || !page.parentNode) return;
    document.body.classList.add("ent-workspace");
    const shell = document.createElement("div");
    shell.className = "ent-shell ent-shell-workspace";
    page.parentNode.insertBefore(shell, page);
    shell.appendChild(page);
    observeLinks();
  }

  // The launcher replaces its root markup on every render, so the brand and
  // account blocks are re-injected into the rail whenever the rail changes.
  function decorateWorkspace() {
    const rail = document.querySelector(".wsl-rail");
    if (!rail) return;
    if (!rail.querySelector(".ent-rail-brand")) {
      const brand = document.createElement("a");
      brand.className = "ent-rail-brand";
      brand.href = "#/overview";
      brand.setAttribute("aria-label", "Skeler Enterprise workspace home");
      brand.innerHTML =
        '<span class="brand-mark"><img src="assets/img/plush-mark.png" width="128" height="128" alt="" decoding="async"></span>' +
        '<span class="brand-text"><strong>SKELER</strong><span>ENTERPRISE</span></span>';
      rail.insertBefore(brand, rail.firstChild);
    }
    rail.querySelectorAll(".wsl-space-dot").forEach(function (dot) {
      if (!dot.firstChild) dot.innerHTML = S.icon("layers");
    });
    if (!rail.querySelector(".ent-rail-account")) {
      const session = S.session();
      const user = session && session.user;
      if (!user) return;
      const name = user.handle || user.email || "Account";
      const email = user.email && user.handle && user.email !== user.handle ? user.email : "";
      const acct = document.createElement("div");
      acct.className = "ent-rail-account";
      acct.innerHTML =
        '<span class="ent-user">' + S.avatar(user) +
          '<span class="ent-user-copy">' +
            "<strong>" + S.escape(name) + "</strong>" +
            (email ? "<span>" + S.escape(email) + "</span>" : "") +
          "</span>" +
        "</span>" +
        '<div class="ent-rail-account-actions">' +
          '<button type="button" class="ent-rail-action" data-ent-signout>' +
            S.icon("arrowRight") + "<span>Sign out</span>" +
          "</button>" +
          '<a class="ent-rail-action" href="' + mainAppURL("/") + '">' +
            S.icon("external") + "<span>Skeler Labs</span>" +
          "</a>" +
        "</div>";
      rail.appendChild(acct);
    }
  }

  function observeWorkspace() {
    const root = document.querySelector("[data-wsl-root]");
    if (!root || root.__entObserved || typeof MutationObserver !== "function") return;
    root.__entObserved = true;
    const obs = new MutationObserver(function () {
      if (document.body.classList.contains("ent-workspace")) decorateWorkspace();
    });
    obs.observe(root, { childList: true });
  }

  /* ---------------------------------------------------------------- mount */

  function mountChrome(active) {
    const page = document.getElementById("page");
    if (!page || !page.parentNode) return;
    const shell = document.createElement("div");
    shell.className = "ent-shell";
    page.parentNode.insertBefore(shell, page);
    const bar = document.createElement("header");
    bar.className = "ent-bar";
    bar.innerHTML = barHTML(active);
    shell.appendChild(bar);
    shell.appendChild(page);
    S.icons(bar);
    hydrate();
    observeLinks();
  }

  document.addEventListener("click", function (event) {
    const button = event.target.closest ? event.target.closest("[data-ent-signout]") : null;
    if (!button) return;
    button.disabled = true;
    S.logout();
  });

  function mountEnterpriseChrome(active) {
    const session = S.requireAuth();
    if (!session) return null;
    const workspace = active !== "console";
    if (!chromeMounted) {
      if (workspace) mountWorkspaceChrome();
      else mountChrome(active);
      chromeMounted = true;
    }
    if (workspace) {
      decorateWorkspace();
      observeWorkspace();
    }
    hydrate();
    return session;
  }

  S.mainAppURL = mainAppURL;
  S.mountEnterpriseChrome = mountEnterpriseChrome;

  // The shared launcher boots through these two hooks; point them at the
  // enterprise workspace frame instead of the consumer sidebar.
  S.mountShell = function (active) {
    mountEnterpriseChrome(active || "workspace");
    return {
      refresh: hydrate,
      applyProfile: hydrate,
      applyStats: function () {},
    };
  };
  S.hydrateShell = hydrate;
})();
