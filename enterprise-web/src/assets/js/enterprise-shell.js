/* ==========================================================================
   Skeler Enterprise — enterprise-shell.js
   Chrome for the organization console: a single product bar instead of the
   consumer sidebar, plus link rewriting so anything that belongs to the
   consumer app (labs, global leaderboard, legal pages) opens on the main
   domain instead of dead-ending on this deployment.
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
    if (!slot) return;
    const session = S.session();
    slot.innerHTML = accountHTML(session && session.user);
    S.icons(slot);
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
    if (!chromeMounted) {
      mountChrome(active);
      chromeMounted = true;
    }
    hydrate();
    return session;
  }

  S.mainAppURL = mainAppURL;
  S.mountEnterpriseChrome = mountEnterpriseChrome;

  // The shared launcher boots through these two hooks; point them at the
  // enterprise chrome so the page gets the console bar instead of the sidebar.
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
