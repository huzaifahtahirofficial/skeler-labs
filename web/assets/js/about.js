/* ==========================================================================
   Skeler Labs — about.js
   Fills live values into the static manual: plan prices and platform status.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("manual", { public: true });

  const copyBtn = document.querySelector("[data-copy-flag]");
  if (copyBtn) {
    copyBtn.addEventListener("click", function () {
      S.copyText("SKLER{b0ne_v4ult_0p3n}").then(function () {
        S.toast("Demo flag copied.", "ok");
      }).catch(function () {
        S.toast("Could not copy the flag.", "warn");
      });
    });
  }

  async function planPrices() {
    const targets = document.querySelectorAll("[data-plan-price]");
    if (!targets.length) return;
    try {
      const data = await S.api("/api/plans");
      const items = Array.isArray(data.items) ? data.items : [];
      const bySlug = {};
      items.forEach(function (item) { bySlug[item.slug] = item; });
      targets.forEach(function (el) {
        const plan = bySlug[el.getAttribute("data-plan-price")];
        if (!plan || !plan.pricePkr) return;
        el.textContent = S.dualMoney(S.planUsd(plan), plan.pricePkr);
      });
    } catch (err) {
      // Static prices stay in place when the API is unreachable.
    }
  }

  async function status() {
    const dot = document.querySelector("[data-api-dot]");
    const text = document.querySelector("[data-api-status]");
    const db = document.querySelector("[data-api-db]");
    const version = document.querySelector("[data-api-version]");
    const env = document.querySelector("[data-api-env]");

    try {
      const health = await S.api("/api/health");
      const ok = health.database === "up";
      if (dot) dot.classList.add(ok ? "ok" : "bad");
      if (text) text.textContent = ok ? "Operational" : "Degraded";
      if (db) db.textContent = health.database + (ok ? " · connected" : "");
      if (version) version.textContent = health.version || "—";
      if (env) env.textContent = health.environment || "—";
    } catch (err) {
      if (dot) dot.classList.add("bad");
      if (text) text.textContent = "Offline";
      if (db) db.textContent = "unreachable";
      if (version) version.textContent = "—";
      if (env) env.textContent = "—";
    }
  }

  async function rankIcons() {
    const targets = document.querySelectorAll("[data-rank-icon]");
    if (!targets.length) return;
    let byRank = {};
    try {
      const data = await S.api("/api/ranks");
      (data.items || []).forEach(function (item) {
        if (item.rank && item.iconUrl) byRank[item.rank] = item.iconUrl;
      });
    } catch (err) {
      return;
    }
    targets.forEach(function (el) {
      const url = byRank[el.getAttribute("data-rank-icon")];
      if (!url) return;
      const glyph = el.firstElementChild;
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", function () {
        if (glyph) el.replaceChildren(glyph);
      });
      el.classList.add("is-art");
      el.replaceChildren(img);
    });
  }

  planPrices();
  rankIcons();
  status();
})();
