/* ==========================================================================
   Skeler Labs — about.js
   Fills live values into the static manual: API base, status and examples.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("manual");

  document.querySelectorAll("[data-api-base]").forEach(function (el) {
    el.textContent = S.apiBase;
  });

  const exampleEl = document.querySelector("[data-api-example]");
  if (exampleEl) {
    exampleEl.textContent =
      "# catalog\n" +
      "curl -s " + S.apiBase + "/api/labs?type=challenge\n\n" +
      "# submit a flag\n" +
      "curl -s -X POST " + S.apiBase + "/api/labs/bone-vault/submit \\\n" +
      "  -H 'Content-Type: application/json' \\\n" +
      "  -H 'X-Client-Id: sk_yourclientid123' \\\n" +
      "  -d '{\"flag\":\"SKLER{...}\"}'";
  }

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

  status();
})();
