/* ==========================================================================
   Skeler Labs — universities.js
   Public seat programs: separate university and corporate rankings, domain
   attribution copy and the inbound seat request form. Every row is
   privacy-safe and comes from the public /api/universities endpoint.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("universities", { public: true });

  const boards = {
    university: {
      body: document.querySelector('[data-uni-body="university"]'),
      count: document.querySelector("[data-uni-count-university]"),
      label: "University",
      empty: "No university seat programs yet",
      emptyHint: "Universities appear here once their email domain is activated.",
    },
    company: {
      body: document.querySelector('[data-uni-body="company"]'),
      count: document.querySelector("[data-uni-count-company]"),
      label: "Company",
      empty: "No corporate seat programs yet",
      emptyHint: "Companies appear here once their email domain is activated.",
    },
  };
  const searchEl = document.querySelector("[data-uni-search]");
  const totalEl = document.querySelector("[data-uni-count]");
  const formEl = document.querySelector("[data-uni-form]");
  const msgEl = document.querySelector("[data-uni-msg]");
  const submitEl = document.querySelector("[data-uni-submit]");

  const state = { universities: [], companies: [], q: "" };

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

  function visible(items) {
    const q = state.q.trim().toLowerCase();
    if (!q) return items;
    return items.filter(function (item) {
      return (item.name || "").toLowerCase().indexOf(q) !== -1 ||
        (item.country || "").toLowerCase().indexOf(q) !== -1;
    });
  }

  function emptyRow(icon, title, hint, action) {
    return (
      '<tr><td colspan="5"><div class="uni-inline-empty">' +
        S.icon(icon) +
        "<strong>" + title + "</strong>" +
        "<span>" + hint + "</span>" +
        (action || "") +
      "</div></td></tr>"
    );
  }

  function renderBoard(kind) {
    const meta = boards[kind];
    if (!meta.body) return;
    const all = kind === "company" ? state.companies : state.universities;
    const rows = visible(all);

    if (!rows.length) {
      meta.body.innerHTML = all.length
        ? emptyRow("search", "No match", "Try another name or country.")
        : emptyRow("cap", meta.empty, meta.emptyHint + ' <a href="#apply">Request seats</a> to open one.');
      if (meta.count) meta.count.textContent = "0";
      return;
    }

    meta.body.innerHTML = rows.map(function (item, index) {
      const country = item.country ? text(item.country) : '<span class="uni-muted">—</span>';
      return (
        "<tr>" +
          '<td class="uni-rank">' + (index + 1) + "</td>" +
          "<td>" + orgCell(item) + "</td>" +
          '<td class="uni-hide-sm">' + country + "</td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + S.formatCount(item.members) + "</span></td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + S.emoji("upvote") + S.formatCount(item.respects) + "</span></td>" +
        "</tr>"
      );
    }).join("");

    if (meta.count) meta.count.textContent = String(rows.length);
  }

  function render() {
    renderBoard("university");
    renderBoard("company");
  }

  function paintRail() {
    const all = state.universities.concat(state.companies);
    const members = all.reduce(function (sum, item) { return sum + (item.members || 0); }, 0);
    const respects = all.reduce(function (sum, item) { return sum + (item.respects || 0); }, 0);
    const set = function (selector, value) {
      const el = document.querySelector(selector);
      if (el) el.textContent = value;
    };
    set("[data-rail-orgs]", S.formatCount(all.length));
    set("[data-rail-members]", S.formatCount(members));
    set("[data-rail-respects]", S.formatCount(respects));
    if (totalEl) totalEl.textContent = String(all.length);
  }

  function showUnavailable(message) {
    const row = emptyRow(
      "server",
      "Boards unavailable",
      text(message),
      '<button class="btn btn-sm" type="button" data-uni-retry>Try again</button>'
    );
    Object.keys(boards).forEach(function (kind) {
      if (boards[kind].body) boards[kind].body.innerHTML = row;
      if (boards[kind].count) boards[kind].count.textContent = "—";
    });
    const retry = document.querySelector("[data-uni-retry]");
    if (retry) retry.addEventListener("click", load);
  }

  async function load() {
    if (!boards.university.body && !boards.company.body) return;
    try {
      const data = await S.api("/api/universities");
      state.universities = (data && data.universities) || [];
      state.companies = (data && data.companies) || [];
      paintRail();
      render();
    } catch (err) {
      showUnavailable(err.message || "The API did not respond.");
    }
  }

  if (searchEl) {
    searchEl.addEventListener("input", function () {
      state.q = searchEl.value || "";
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
