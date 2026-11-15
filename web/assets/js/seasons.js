/* ==========================================================================
   Skeler Labs — seasons.js
   Public archive of every season: themed artwork, status, lab counts and the
   live Pro price pulled from the plan catalogue.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("seasons", { public: true });

  const archiveEl = document.querySelector("[data-season-archive]");
  const countEl = document.querySelector("[data-season-count]");
  const stripEl = document.querySelector("[data-pro-strip]");

  function seasonIndex(season, position) {
    const match = String(season.slug || "").match(/(\d+)/);
    if (match) return match[1].padStart(2, "0");
    return String(position + 1).padStart(2, "0");
  }

  function dateRange(season) {
    const start = season.startsAt ? S.shortDate(season.startsAt) : "";
    const end = season.endsAt ? S.shortDate(season.endsAt) : "";
    if (start && end) return start + " — " + end;
    if (start) return "From " + start;
    if (end) return "Until " + end;
    return "Dates to be announced";
  }

  function statusOf(season) {
    const now = Date.now();
    const start = season.startsAt ? new Date(season.startsAt).getTime() : 0;
    const end = season.endsAt ? new Date(season.endsAt).getTime() : 0;
    if (season.isActive) return { key: "live", label: "Live now" };
    if (start && start > now) return { key: "scheduled", label: "Scheduled" };
    if (end && end < now) return { key: "archived", label: "Archived" };
    return { key: "archive", label: "Archive" };
  }

  function seasonCard(season, position) {
    const status = statusOf(season);
    const thumb = S.thumbStyle(season.thumbnail);
    const labs = Number(season.labCount) || 0;
    const href = "labs.html" + S.qs({ season: season.slug });
    const labLabel = labs === 0
      ? "No released labs yet"
      : labs + " " + S.plural(labs, "lab");
    return (
      '<article class="season-card is-' + status.key + '">' +
        '<a class="season-art' + (thumb ? " has-thumb" : "") + '" href="' + href +
          '" aria-label="Browse ' + S.escape(season.name) + '">' +
          (thumb ? '<span class="season-art-img" style="' + thumb + '" aria-hidden="true"></span>' : "") +
          '<span class="season-index">S' + S.escape(seasonIndex(season, position)) + "</span>" +
          '<span class="season-badge">' + S.escape(status.label) + "</span>" +
          (thumb ? "" : '<span class="season-glyph">' + S.icon("skull") + "</span>") +
          '<span class="season-art-shade" aria-hidden="true"></span>' +
        "</a>" +
        '<div class="season-body">' +
          '<div class="season-kicker">' +
            '<span>' + S.escape(dateRange(season)) + "</span>" +
            (season.earlyAccessDays
              ? "<span>" + season.earlyAccessDays + "-day early access</span>"
              : "<span>Open season</span>") +
          "</div>" +
          '<h3><a href="' + href + '">' + S.escape(season.name) + "</a></h3>" +
          '<p class="season-tagline">' +
            S.escape(season.tagline || "A themed drop of labs from the Skeler range.") +
          "</p>" +
          '<div class="season-foot">' +
            '<span class="meta-item">' + S.icon("layers") + S.escape(labLabel) + "</span>" +
            '<a class="go" href="' + href + '" aria-label="Browse ' + S.escape(season.name) + '">' +
              S.icon("arrowRight") +
            "</a>" +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function render(items) {
    if (!archiveEl) return;
    if (!items.length) {
      archiveEl.innerHTML = S.emptyState(
        "calendar",
        "No seasons published",
        "The first themed drop has not been scheduled yet. Browse the full catalog in the meantime.",
        '<a class="btn btn-sm" href="labs.html">Open the catalog</a>'
      );
      if (countEl) countEl.textContent = "0 seasons";
      return;
    }
    archiveEl.innerHTML = items.map(seasonCard).join("");
    if (countEl) {
      const live = items.filter(function (s) { return s.isActive; }).length;
      countEl.textContent = items.length + " " + S.plural(items.length, "season") +
        (live ? " · 1 live" : "");
    }
  }

  function planPrice(plan) {
    const price = Number(plan.pricePkr) || 0;
    const days = Number(plan.periodDays) || 30;
    const period = days === 7 ? "week" : days === 365 ? "year" : days === 30 ? "month" : days + " days";
    return { price: "PKR " + price, period: "per " + period };
  }

  function applyPlan(plan) {
    if (!plan) return;
    S.state.proPlan = plan;
    const money = planPrice(plan);
    const user = S.session() ? S.session().user : null;
    const premium = user && (user.role === "admin" ||
      (user.plan === "premium" && (!user.planExpiresAt || new Date(user.planExpiresAt) > new Date())));

    document.querySelectorAll("[data-upgrade-label]").forEach(function (el) {
      el.textContent = premium ? "Pro active" : "Upgrade — " + money.price + "/mo";
    });
    document.querySelectorAll("[data-upgrade]").forEach(function (el) {
      el.disabled = !!premium;
    });

    const message = "Hi Skeler Labs — I would like the " + plan.name + " (" +
      money.price + " / " + plan.periodDays + " days) for my Skeler Labs account.";
    const link = document.querySelector("[data-upgrade-link]");
    if (link) link.href = S.whatsappUrl(message);

    if (stripEl) {
      stripEl.hidden = false;
      const priceEl = stripEl.querySelector("[data-pro-price]");
      const periodEl = stripEl.querySelector("[data-pro-period]");
      const taglineEl = stripEl.querySelector("[data-pro-tagline]");
      const featuresEl = stripEl.querySelector("[data-pro-features]");
      const numberEl = stripEl.querySelector("[data-whatsapp-display]");
      if (priceEl) priceEl.textContent = money.price;
      if (periodEl) periodEl.textContent = money.period;
      if (taglineEl && plan.tagline) taglineEl.textContent = plan.tagline;
      if (numberEl) numberEl.textContent = S.config.whatsappDisplay || "+92 329 2244004";
      if (featuresEl) {
        featuresEl.innerHTML = (plan.features || []).map(function (feature) {
          return "<li>" + S.icon("check") + S.escape(feature) + "</li>";
        }).join("");
      }
    }
  }

  function wireUpgrade() {
    document.querySelectorAll("[data-upgrade]").forEach(function (el) {
      el.addEventListener("click", function () {
        const plan = S.state.proPlan;
        if (!plan) return;
        const money = planPrice(plan);
        const message = "Hi Skeler Labs — I would like the " + plan.name + " (" +
          money.price + " / " + plan.periodDays + " days).";
        window.open(S.whatsappUrl(message), "_blank", "noopener");
      });
    });
  }

  async function boot() {
    const request = S.api("/api/seasons");
    const plansRequest = S.api("/api/plans");
    const [seasons, plans] = await Promise.allSettled([request, plansRequest]);

    if (seasons.status === "fulfilled") {
      const items = (seasons.value && seasons.value.items) || [];
      S.state.seasons = items;
      render(items);
    } else {
      if (archiveEl) {
        archiveEl.innerHTML = S.emptyState(
          "alert",
          "Archive unavailable",
          "The season index could not be reached. Check the uplink and try again.",
          '<button class="btn btn-sm" type="button" data-retry>Retry</button>'
        );
        const retry = archiveEl.querySelector("[data-retry]");
        if (retry) retry.addEventListener("click", boot);
      }
      if (countEl) countEl.textContent = "Offline";
    }

    if (plans.status === "fulfilled") {
      const list = (plans.value && plans.value.items) || [];
      S.state.plans = list;
      applyPlan(list.filter(function (p) { return p.slug === "pro"; })[0] || list[0]);
    }
  }

  wireUpgrade();
  boot();
})();
