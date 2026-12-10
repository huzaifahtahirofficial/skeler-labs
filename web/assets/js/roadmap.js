/* ==========================================================================
   Skeler Labs — roadmap.js
   Public machine roadmap: one chapter per calendar month, every machine
   chained in drop order with viewer-specific access and solve state.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("roadmap", { public: true });

  const rootEl = document.querySelector("[data-roadmap]");
  const totalEl = document.querySelector("[data-roadmap-total]");
  const chaptersEl = document.querySelector("[data-roadmap-chapters]");
  const xpEl = document.querySelector("[data-roadmap-xp]");
  const progressEl = document.querySelector("[data-roadmap-progress]");
  const progressWrapEl = document.querySelector("[data-roadmap-progress-wrap]");
  const stripEl = document.querySelector("[data-pro-strip]");

  function monthStamp(key) {
    const match = String(key || "").match(/^(\d{4})-(\d{2})$/);
    return { year: match ? match[1] : "----", number: match ? match[2] : "--" };
  }

  function dropDate(value) {
    if (!value) return "";
    const date = new Date(value);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
    });
  }

  function groupByMonth(items) {
    const order = [];
    const buckets = {};
    items.forEach(function (lab) {
      const key = lab.month || "unscheduled";
      if (!buckets[key]) {
        buckets[key] = {
          key: key,
          label: lab.monthLabel || key,
          items: [],
          points: 0,
          solved: 0,
        };
        order.push(key);
      }
      const bucket = buckets[key];
      bucket.items.push(lab);
      bucket.points += Number(lab.points) || 0;
      if (lab.solved) bucket.solved += 1;
    });
    order.sort(function (a, b) { return a < b ? 1 : a > b ? -1 : 0; });
    return order.map(function (key) {
      buckets[key].items.sort(function (a, b) {
        const left = new Date(a.releaseAt || 0).getTime() || 0;
        const right = new Date(b.releaseAt || 0).getTime() || 0;
        return left - right;
      });
      return buckets[key];
    });
  }

  function monthState(bucket) {
    const now = new Date();
    const currentKey = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
    if (bucket.key === currentKey) return { key: "live", label: "Live chapter" };
    if (bucket.key > currentKey) return { key: "scheduled", label: "Scheduled" };
    return { key: "archived", label: "Archived" };
  }

  function nodeState(lab) {
    const access = S.accessMeta(lab);
    if (lab.solved) return { state: "solved", icon: "check", label: "Solved" };
    if (access.state === "locked") return { state: "locked", icon: "lock", label: "Premium" };
    if (access.state === "scheduled") return { state: "scheduled", icon: "calendar", label: "Scheduled" };
    if (access.state === "early") return { state: "early", icon: "clock", label: "Monday unlock" };
    return { state: "open", icon: "target", label: "Open" };
  }

  function nodeMarkup(lab, index) {
    const type = S.typeMeta(lab.labType);
    const access = S.accessMeta(lab);
    const state = nodeState(lab);
    const points = Number(lab.points) || 0;
    const week = Number(lab.dropWeek) || 0;
    const pillClass = state.state === "solved" || state.state === "open"
      ? "is-open" + (state.state === "solved" ? " is-solved" : "")
      : state.state === "scheduled" ? "access-scheduled" : "access-" + state.state;
    const marker = lab.solved
      ? S.icon("check")
      : '<span>' + String(index + 1).padStart(2, "0") + "</span>";
    const accessCopy = state.state === "early" && access.opensAt
      ? "Opens " + dropDate(access.opensAt)
      : state.state === "open"
        ? "Open now"
        : state.state === "solved"
          ? "Cleared"
          : state.state === "scheduled"
            ? "Drop " + (week ? "W" + week : "pending")
            : "Pro only";

    return (
      '<li class="roadmap-node is-' + state.state + '">' +
        '<span class="roadmap-node-rail" aria-hidden="true">' +
          '<span class="roadmap-node-marker">' + marker + "</span>" +
        "</span>" +
        '<a class="roadmap-node-card" href="' + S.labHref(lab) + '">' +
          '<span class="roadmap-node-main">' +
            '<span class="roadmap-node-kicker">' +
              '<span class="roadmap-node-week">W' + (week || "—") + "</span>" +
              '<span class="roadmap-node-type type-' + S.escape(lab.labType) + '">' +
                S.icon(type.icon) + S.escape(type.label) +
              "</span>" +
              '<span class="diff diff-' + S.escape(lab.difficulty) + '">' +
                S.escape(S.diffLabel(lab.difficulty)) + "</span>" +
              '<span class="roadmap-node-xp' + (points ? "" : " zero") + '">' +
                (points ? "+" + S.formatCount(points) + " XP" : "PRACTICE") +
              "</span>" +
            "</span>" +
            "<strong>" + S.escape(S.labTitle(lab)) + "</strong>" +
            '<span class="roadmap-node-tagline">' + S.escape(lab.tagline) + "</span>" +
          "</span>" +
          '<span class="roadmap-node-side">' +
            '<span class="access-pill ' + pillClass + '">' +
              S.icon(state.icon) + S.escape(accessCopy) +
            "</span>" +
            '<span class="roadmap-node-date">' + S.escape(dropDate(lab.releaseAt)) + "</span>" +
            '<span class="roadmap-node-go" aria-hidden="true">' + S.icon("chevronRight") + "</span>" +
          "</span>" +
        "</a>" +
      "</li>"
    );
  }

  function chapterMarkup(bucket) {
    const status = monthState(bucket);
    const stamp = monthStamp(bucket.key);
    const count = bucket.items.length;
    const solved = S.session() && bucket.solved
      ? '<span class="roadmap-month-solved">' + bucket.solved + " cleared</span>"
      : "";
    return (
      '<section class="roadmap-month is-' + status.key + '" id="month-' + S.escape(bucket.key) + '">' +
        '<header class="roadmap-month-head">' +
          '<div class="roadmap-month-id">' +
            '<span class="roadmap-month-stamp"><b>' + S.escape(stamp.year) + "</b>" +
              '<span>' + S.escape(stamp.number) + "</span></span>" +
            "<div>" +
              "<h2>" + S.escape(bucket.label) + "</h2>" +
              '<span class="roadmap-month-meta">' +
                count + " " + S.plural(count, "machine") +
                " · " + S.formatCount(bucket.points) + " XP" + solved +
              "</span>" +
            "</div>" +
          "</div>" +
          '<span class="roadmap-month-state is-' + status.key + '">' +
            (status.key === "live" ? '<span class="dot"></span>' : "") +
            S.escape(status.label) +
          "</span>" +
        "</header>" +
        '<ol class="roadmap-chain">' + bucket.items.map(nodeMarkup).join("") + "</ol>" +
      "</section>"
    );
  }

  function render(items) {
    if (!rootEl) return;
    if (!items.length) {
      rootEl.innerHTML = S.emptyState(
        "route",
        "The chain is empty",
        "No machine has been published yet. The first Monday drop starts the chain.",
        '<a class="btn btn-sm" href="labs.html">Open the catalog</a>'
      );
      return;
    }

    const buckets = groupByMonth(items);
    rootEl.innerHTML = buckets.map(chapterMarkup).join("");
    S.icons(rootEl);

    const points = items.reduce(function (sum, lab) { return sum + (Number(lab.points) || 0); }, 0);
    if (totalEl) totalEl.textContent = items.length;
    if (chaptersEl) chaptersEl.textContent = buckets.length;
    if (xpEl) xpEl.textContent = S.formatCount(points);

    if (progressWrapEl && progressEl && S.session()) {
      const solved = items.filter(function (lab) { return lab.solved; }).length;
      progressWrapEl.hidden = false;
      progressEl.textContent = solved + " of " + items.length +
        " · " + Math.round((solved / items.length) * 100) + "%";
    }

    if (window.location.hash) {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target) target.scrollIntoView({ block: "start" });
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
    const premium = S.premiumActive(user);

    document.querySelectorAll("[data-upgrade-label]").forEach(function (el) {
      el.textContent = premium ? "Pro active" : "Upgrade — " + money.price + "/mo";
    });
    document.querySelectorAll("[data-upgrade]").forEach(function (el) {
      el.disabled = !!premium;
    });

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
      if (numberEl) numberEl.textContent = "Voucher · QR · Till " + (plan.paymentTill || "860008826");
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
        if (el.disabled) return;
        window.location.href = "upgrade";
      });
    });
  }

  async function boot() {
    const [roadmap, plans] = await Promise.allSettled([
      S.api("/api/roadmap"),
      S.api("/api/plans"),
    ]);

    if (roadmap.status === "fulfilled") {
      render((roadmap.value && roadmap.value.items) || []);
    } else if (rootEl) {
      rootEl.innerHTML = S.emptyState(
        "alert",
        "Roadmap unavailable",
        "The chain could not be reached. Check the uplink and try again.",
        '<button class="btn btn-sm" type="button" data-retry>Retry</button>'
      );
      const retry = rootEl.querySelector("[data-retry]");
      if (retry) retry.addEventListener("click", boot);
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
