/* ==========================================================================
   Skeler Labs — universities.js
   Public seat programs: organization board, domain attribution copy and the
   inbound seat request form. Every row is privacy-safe and comes from the
   public /api/universities endpoint.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("universities", { public: true });

  const bodyEl = document.querySelector("[data-uni-body]");
  const searchEl = document.querySelector("[data-uni-search]");
  const filterEl = document.querySelector("[data-uni-filters]");
  const countEl = document.querySelector("[data-uni-count]");
  const formEl = document.querySelector("[data-uni-form]");
  const msgEl = document.querySelector("[data-uni-msg]");
  const submitEl = document.querySelector("[data-uni-submit]");

  const state = { items: [], kind: "", q: "" };

  function text(value) {
    return S.escape(value || "");
  }

  function clip(value, max) {
    const str = String(value || "");
    return str.length > max ? str.slice(0, max - 1).trimEnd() + "…" : str;
  }

  function glyph(item) {
    if (item.logoUrl) {
      return '<img class="uni-logo" src="' + text(item.logoUrl) + '" alt="" loading="lazy" decoding="async">';
    }
    const name = item.kind === "company" ? "building" : "cap";
    return '<span class="uni-glyph" aria-hidden="true">' + S.icon(name) + "</span>";
  }

  function orgCell(item) {
    const kindLabel = item.kind === "company" ? "Company" : "University";
    const sub = item.about ? clip(item.about, 72) : kindLabel;
    const name = item.websiteUrl
      ? '<a href="' + text(item.websiteUrl) + '" target="_blank" rel="noopener noreferrer">' +
          text(item.name) + "</a>"
      : text(item.name);
    return (
      '<div class="uni-org">' + glyph(item) +
        '<div class="uni-org-name"><strong>' + name + "</strong><span>" + text(sub) + "</span></div>" +
      "</div>"
    );
  }

  function visibleItems() {
    const q = state.q.trim().toLowerCase();
    return state.items.filter(function (item) {
      if (state.kind && item.kind !== state.kind) return false;
      if (!q) return true;
      return (item.name || "").toLowerCase().indexOf(q) !== -1 ||
        (item.country || "").toLowerCase().indexOf(q) !== -1;
    });
  }

  function render() {
    if (!bodyEl) return;
    const rows = visibleItems();

    if (!state.items.length) {
      bodyEl.innerHTML =
        '<tr><td colspan="5"><div class="uni-inline-empty">' +
          S.icon("cap") +
          "<strong>No seat programs on the board yet</strong>" +
          '<span>Organizations appear here once a domain is activated. ' +
            '<a href="#apply">Request seats</a> to open one.</span>' +
        "</div></td></tr>";
      if (countEl) countEl.textContent = "0";
      return;
    }

    if (!rows.length) {
      bodyEl.innerHTML =
        '<tr><td colspan="5"><div class="uni-inline-empty">' +
          S.icon("search") +
          "<strong>No match</strong>" +
          "<span>Try another name, country or organization type.</span>" +
        "</div></td></tr>";
      if (countEl) countEl.textContent = "0";
      return;
    }

    bodyEl.innerHTML = rows.map(function (item, index) {
      const country = item.country ? text(item.country) : '<span class="uni-muted">—</span>';
      return (
        "<tr>" +
          '<td class="uni-rank">' + (index + 1) + "</td>" +
          "<td>" + orgCell(item) + "</td>" +
          '<td class="uni-hide-sm">' + country + "</td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + S.formatCount(item.members) + "</span></td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + S.formatCount(item.respects) + "</span></td>" +
        "</tr>"
      );
    }).join("");

    if (countEl) countEl.textContent = String(rows.length);
  }

  function paintRail() {
    const members = state.items.reduce(function (sum, item) { return sum + (item.members || 0); }, 0);
    const respects = state.items.reduce(function (sum, item) { return sum + (item.respects || 0); }, 0);
    const set = function (selector, value) {
      const el = document.querySelector(selector);
      if (el) el.textContent = value;
    };
    set("[data-rail-orgs]", S.formatCount(state.items.length));
    set("[data-rail-members]", S.formatCount(members));
    set("[data-rail-respects]", S.formatCount(respects));

    const university = state.items.filter(function (item) { return item.kind === "university"; }).length;
    const company = state.items.filter(function (item) { return item.kind === "company"; }).length;
    set("[data-uni-n-all]", state.items.length);
    set("[data-uni-n-university]", university);
    set("[data-uni-n-company]", company);
  }

  async function load() {
    if (!bodyEl) return;
    try {
      const data = await S.api("/api/universities");
      state.items = (data && data.items) || [];
      paintRail();
      render();
    } catch (err) {
      bodyEl.innerHTML =
        '<tr><td colspan="5"><div class="uni-inline-empty">' +
          S.icon("server") +
          "<strong>Board unavailable</strong>" +
          "<span>" + text(err.message || "The API did not respond.") + "</span>" +
          '<button class="btn btn-sm" type="button" data-uni-retry>Try again</button>' +
        "</div></td></tr>";
      const retry = document.querySelector("[data-uni-retry]");
      if (retry) retry.addEventListener("click", load);
    }
  }

  if (searchEl) {
    searchEl.addEventListener("input", function () {
      state.q = searchEl.value || "";
      render();
    });
  }

  if (filterEl) {
    filterEl.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-uni-kind]");
      if (!btn) return;
      state.kind = btn.getAttribute("data-uni-kind") || "";
      filterEl.querySelectorAll("[data-uni-kind]").forEach(function (chip) {
        chip.classList.toggle("is-on", chip === btn);
      });
      render();
    });
  }

  function payloadFrom(form) {
    const data = new FormData(form);
    return {
      name: String(data.get("name") || "").trim(),
      kind: String(data.get("kind") || "university"),
      country: String(data.get("country") || "").trim(),
      domain: String(data.get("domain") || "").trim(),
      contactName: String(data.get("contactName") || "").trim(),
      contactEmail: String(data.get("contactEmail") || "").trim(),
      seats: Number(data.get("seats") || 0),
      message: String(data.get("message") || "").trim(),
    };
  }

  function showMsg(kind, message) {
    if (!msgEl) return;
    msgEl.className = "form-msg span-2 " + kind + " show";
    msgEl.textContent = message;
  }

  if (formEl) {
    formEl.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (submitEl) {
        submitEl.disabled = true;
        submitEl.innerHTML = "Sending…";
      }
      if (msgEl) msgEl.className = "form-msg span-2";

      try {
        const result = await S.api("/api/universities/apply", {
          method: "POST",
          body: JSON.stringify(payloadFrom(formEl)),
        });
        formEl.reset();
        showMsg("ok", (result && result.message) ||
          "Your seat request is in. Our team replies from the billing address you shared.");
        S.toast("Seat request sent", "ok");
        if (msgEl) msgEl.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (err) {
        showMsg("bad", err.message || "The request could not be sent. Try again in a moment.");
      } finally {
        if (submitEl) {
          submitEl.disabled = false;
          submitEl.innerHTML = "Send seat request" + S.icon("arrowRight");
        }
      }
    });
  }

  load();
})();
