/* ==========================================================================
   Skeler Labs — advance-labs.js
   Program page for the Advance Labs collection: live plan strip, membership
   state and the published Advance Labs roster filtered by category.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("advance-labs", { public: true });

  const pageEl = document.getElementById("page");
  const category = (pageEl && pageEl.getAttribute("data-program-category")) || "Advance Labs";
  const resultsEl = document.querySelector("[data-advance-results]");
  const countEl = document.querySelector("[data-advance-count]");
  const metaEl = document.querySelector("[data-advance-meta]");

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
      if (target.tagline) el.textContent = target.tagline;
    });
    document.querySelectorAll("[data-advance-till]").forEach(function (el) {
      el.textContent = target.paymentTill || "860008826";
    });
    const featuresEl = document.querySelector("[data-advance-features]");
    if (featuresEl && target.features && target.features.length) {
      featuresEl.innerHTML = target.features.map(function (feature) {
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
        ? "Showing <b>" + items.length + "</b> of <b>" + total + "</b> " + S.plural(total, "machine")
        : "Roster opens when the first machine ships";
    }
    if (!items.length) {
      resultsEl.innerHTML = S.emptyState(
        "terminal",
        "Advance Labs is being armed",
        "Advance entries are staged by the operator and appear here the moment they go live. Until then, the standard catalog stays open.",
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
      if (metaEl) metaEl.textContent = "Roster unavailable";
      resultsEl.innerHTML = S.emptyState(
        "server",
        "Could not load the Advance Labs roster",
        err.message || "The API did not respond.",
        '<button class="btn btn-primary" type="button" data-advance-retry>Try again</button>'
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
      if (metaEl) metaEl.textContent = "Roster unavailable";
      resultsEl.innerHTML = S.emptyState(
        "server",
        "Could not load the Advance Labs roster",
        (results[1].reason && results[1].reason.message) || "The API did not respond.",
        '<button class="btn btn-primary" type="button" data-advance-retry>Try again</button>'
      );
      S.icons(resultsEl);
    }
  }

  resultsEl.addEventListener("click", function (event) {
    if (event.target.closest("[data-advance-retry]")) loadLabs();
  });

  bootstrap();
})();
