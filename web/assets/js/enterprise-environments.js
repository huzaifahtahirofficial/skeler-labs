/* ==========================================================================
   Skeler Labs — enterprise-environments.js
   Program page for Enterprise Environments: architecture blueprints plus the
   published Enterprise Environments roster and Advance Labs access strip.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("enterprise-environments", { public: true });

  const pageEl = document.getElementById("page");
  const category = (pageEl && pageEl.getAttribute("data-program-category")) || "Enterprise Environments";
  const resultsEl = document.querySelector("[data-enterprise-results]");
  const countEl = document.querySelector("[data-enterprise-count]");
  const metaEl = document.querySelector("[data-enterprise-meta]");

  function applyPlan(plan) {
    const target = plan || S.planBySlug("advance");
    if (!target) return;
    const money = S.planPrice(target);
    document.querySelectorAll("[data-advance-price]").forEach(function (el) {
      el.textContent = money.price;
    });
    document.querySelectorAll("[data-advance-period]").forEach(function (el) {
      el.textContent = "per " + money.period + " · " + money.pkr;
    });
    document.querySelectorAll("[data-advance-tagline]").forEach(function (el) {
      el.textContent =
        "The Advance Labs subscription opens both the Advance Labs and Enterprise Environments collections. Pro and Squad include neither.";
    });
    document.querySelectorAll("[data-advance-till]").forEach(function (el) {
      el.textContent = target.paymentTill || "860008826";
    });
    const featuresEl = document.querySelector("[data-advance-features]");
    if (featuresEl && target.features && target.features.length) {
      const features = target.features.slice();
      if (!features.some(function (feature) { return /enterprise environments/i.test(feature); })) {
        features.unshift("Every Enterprise Environments blueprint");
      }
      featuresEl.innerHTML = features.map(function (feature) {
        return "<li>" + S.icon("check") + S.escape(feature) + "</li>";
      }).join("");
    }

    const user = S.session() ? S.session().user : null;
    const active = Boolean(user) && (user.role === "admin" || S.currentTier(user) === "advance");
    document.querySelectorAll("[data-advance-cta-label]").forEach(function (el) {
      el.textContent = active ? "Advance Labs active" : "Get Advance Labs";
    });
    document.querySelectorAll("[data-advance-link]").forEach(function (el) {
      el.href = active ? "/account" : "/upgrade";
    });
  }

  function renderLabs(items, total) {
    if (countEl) countEl.textContent = total;
    if (metaEl) {
      metaEl.innerHTML = total
        ? "Showing <b>" + items.length + "</b> of <b>" + total + "</b> " + S.plural(total, "environment")
        : "Blueprints stage here until published";
    }
    if (!items.length) {
      resultsEl.innerHTML = S.emptyState(
        "building",
        "Environments are being staged",
        "Each big-tech architecture copy is built and validated before it goes live. Published environments appear here the moment they pass review.",
        '<a class="btn" href="/labs">Browse catalog</a>'
      );
      return;
    }
    resultsEl.innerHTML = '<div class="lab-grid">' + items.map(S.labCard).join("") + "</div>";
    S.icons(resultsEl);
  }

  async function loadLabs() {
    resultsEl.innerHTML = '<div class="lab-grid">' + S.skeletonCards(3) + "</div>";
    try {
      const data = await S.api("/api/labs" + S.qs({ category: category, limit: 60 }));
      renderLabs(data.items || [], Number(data.total) || 0);
    } catch (err) {
      if (metaEl) metaEl.textContent = "Environments unavailable";
      resultsEl.innerHTML = S.emptyState(
        "server",
        "Could not load Enterprise Environments",
        err.message || "The API did not respond.",
        '<button class="btn btn-primary" type="button" data-enterprise-retry>Try again</button>'
      );
      S.icons(resultsEl);
    }
  }

  async function bootstrap() {
    const results = await Promise.allSettled([
      S.api("/api/plans"),
      S.api("/api/labs" + S.qs({ category: category, limit: 60 })),
    ]);

    if (results[0].status === "fulfilled") {
      S.state.plans = (results[0].value && results[0].value.items) || [];
    }
    applyPlan(S.planBySlug("advance"));

    if (results[1].status === "fulfilled") {
      renderLabs(results[1].value.items || [], Number(results[1].value.total) || 0);
    } else {
      if (metaEl) metaEl.textContent = "Environments unavailable";
      resultsEl.innerHTML = S.emptyState(
        "server",
        "Could not load Enterprise Environments",
        (results[1].reason && results[1].reason.message) || "The API did not respond.",
        '<button class="btn btn-primary" type="button" data-enterprise-retry>Try again</button>'
      );
      S.icons(resultsEl);
    }
  }

  resultsEl.addEventListener("click", function (event) {
    if (event.target.closest("[data-enterprise-retry]")) loadLabs();
  });

  bootstrap();
})();
