/* ==========================================================================
   Skeler Labs — labs.js
   Catalog with delivery tabs, filters, sorting, grid/table views and URL sync.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("labs");

  const VALID_TYPES = ["download", "hosted", "challenge"];
  const typeParam = S.param("type", "");

  const state = {
    type: VALID_TYPES.indexOf(typeParam) !== -1 ? typeParam : "",
    q: S.param("q", ""),
    difficulty: S.param("difficulty", ""),
    os: S.param("os", ""),
    sort: S.param("sort", "newest"),
    view: S.param("view", "") === "table" ? "table" : "grid",
    track: S.param("track", ""),
    month: S.param("month", ""),
  };

  const tabsEl = document.querySelector("[data-tabs]");
  const toolbarEl = document.querySelector("[data-toolbar]");
  const metaEl = document.querySelector("[data-results-meta]");
  const bannerEl = document.querySelector("[data-track-banner]");
  const resultsEl = document.querySelector("[data-results]");
  const randomBtn = document.querySelector("[data-random]");
  const uniBanner = document.querySelector("[data-uni-banner]");

  let stats = { total: 0, downloads: 0, hosted: 0, challenges: 0 };
  let tracks = [];
  let months = [];
  let lastItems = [];
  let lastTotal = 0;
  let requestSeq = 0;

  const DIFFS = [
    ["", "Any difficulty"],
    ["easy", "Easy"],
    ["medium", "Medium"],
    ["hard", "Hard"],
  ];

  const OSES = [
    ["", "Any platform"],
    ["web", "Web"],
    ["linux", "Linux"],
    ["windows", "Windows"],
    ["android", "Android"],
    ["network", "Network"],
    ["multi", "Multi"],
  ];

  const SORTS = [
    ["newest", "Newest first"],
    ["points", "Highest XP"],
    ["rating", "Top rated"],
    ["az", "A → Z"],
  ];

  function optionTag(value, label, current) {
    return '<option value="' + S.escape(value) + '"' + (value === current ? " selected" : "") + ">" +
      S.escape(label) + "</option>";
  }

  function hasActiveFilters() {
    return Boolean(state.q || state.difficulty || state.os || state.track || state.type || state.month);
  }

  function syncResetButton() {
    const button = toolbarEl.querySelector("[data-reset]");
    if (button) button.hidden = !hasActiveFilters();
  }

  function renderTabs() {
    const tabs = [
      { key: "", label: "All operations", count: stats.total },
      { key: "download", label: "Download", count: stats.downloads },
      { key: "hosted", label: "Hosted", count: stats.hosted },
      { key: "challenge", label: "Challenges", count: stats.challenges },
    ];
    tabsEl.innerHTML = tabs.map(function (tab) {
      return (
        '<button class="tab' + (state.type === tab.key ? " active" : "") + '" type="button" ' +
          'data-type="' + tab.key + '" role="tab" aria-selected="' + (state.type === tab.key) + '">' +
          S.escape(tab.label) + '<span class="count">' + (tab.count || 0) + "</span>" +
        "</button>"
      );
    }).join("");
  }

  function renderToolbar() {
    const monthOptions = [["", "All months"]].concat(
      months.map(function (month) {
        return [month.key, month.label + " · " + S.formatCount(month.labCount)];
      })
    );
    toolbarEl.innerHTML =
      '<label class="search-input">' + S.icon("search") +
        '<input type="search" data-q value="' + S.escape(state.q) + '" ' +
          'placeholder="Filter by title, OS or category" autocomplete="off" aria-label="Filter the catalog">' +
      "</label>" +
      '<select class="select" data-difficulty aria-label="Filter by difficulty">' +
        DIFFS.map(function (d) { return optionTag(d[0], d[1], state.difficulty); }).join("") +
      "</select>" +
      '<select class="select" data-os aria-label="Filter by platform">' +
        OSES.map(function (o) { return optionTag(o[0], o[1], state.os); }).join("") +
      "</select>" +
      (months.length
        ? '<select class="select" data-month aria-label="Filter by month">' +
            monthOptions.map(function (o) { return optionTag(o[0], o[1], state.month); }).join("") +
          "</select>"
        : "") +
      '<select class="select" data-sort aria-label="Sort results">' +
        SORTS.map(function (s) { return optionTag(s[0], s[1], state.sort); }).join("") +
      "</select>" +
      '<button class="btn btn-sm btn-ghost" type="button" data-reset' +
        (hasActiveFilters() ? "" : " hidden") + ">" + S.icon("x") + "Clear</button>" +
      '<div class="view-toggle" role="group" aria-label="View style">' +
        '<button type="button" data-view="grid" class="' + (state.view === "grid" ? "active" : "") +
          '" aria-label="Grid view" aria-pressed="' + (state.view === "grid") + '">' + S.icon("grid") + "</button>" +
        '<button type="button" data-view="table" class="' + (state.view === "table" ? "active" : "") +
          '" aria-label="Table view" aria-pressed="' + (state.view === "table") + '">' + S.icon("layers") + "</button>" +
      "</div>";
  }

  function renderTrackBanner() {
    if (!state.track) {
      bannerEl.innerHTML = "";
      return;
    }
    const match = tracks.filter(function (t) { return t.slug === state.track; })[0];
    const label = match ? match.title : state.track;
    bannerEl.innerHTML =
      '<span class="chip hot">' + S.icon("route") + "Track: " + S.escape(label) + "</span>" +
      '<a class="link-arrow" href="labs.html">' + S.icon("x") + "Clear track filter</a>";
    S.icons(bannerEl);
  }

  function syncUrl() {
    const url = new URL(window.location.href);
    ["q", "difficulty", "os", "sort", "track", "type", "month"].forEach(function (key) {
      if (state[key]) url.searchParams.set(key, state[key]);
      else url.searchParams.delete(key);
    });
    if (state.view === "table") url.searchParams.set("view", "table");
    else url.searchParams.delete("view");
    window.history.replaceState(null, "", url.toString());
  }

  function syncToolbar() {
    const q = toolbarEl.querySelector("[data-q]");
    if (q) q.value = state.q;
    const fields = [
      ["[data-difficulty]", state.difficulty],
      ["[data-os]", state.os],
      ["[data-month]", state.month],
      ["[data-sort]", state.sort],
    ];
    fields.forEach(function (pair) {
      const el = toolbarEl.querySelector(pair[0]);
      if (el) el.value = pair[1];
    });
  }

  function tableRow(lab) {
    const type = S.typeMeta(lab.labType);
    const points = Number(lab.points) || 0;
    const href = S.labHref(lab);
    const access = S.accessMeta(lab);
    const art = lab.thumbnail
      ? '<span class="thumb is-img" style="' + S.thumbStyle(lab.thumbnail) + '"></span>'
      : '<span class="thumb ' + type.tone + '">' + S.icon(type.glyph) + "</span>";
    const status = access.state !== "open"
      ? '<span class="access-pill access-' + access.state + '">' + S.icon(access.icon) + S.escape(access.label) + "</span>"
      : lab.solved
        ? '<span class="table-action" style="color:var(--sage)">' + S.icon("check") + "Solved</span>"
        : '<span class="muted">Unseen</span>';
    return (
      "<tr>" +
        '<td><a class="row-lab" href="' + href + '">' +
          art +
          "<span><strong>" + S.escape(S.labTitle(lab)) + "</strong>" +
            "<span>" + S.escape(lab.category) + " · " + S.formatCount(lab.solves) + " solves</span></span>" +
        "</a></td>" +
        '<td><span class="chip">' + S.icon(type.icon) + S.escape(type.label) + "</span></td>" +
        '<td><span class="diff diff-' + S.escape(lab.difficulty) + '">' +
          S.diffEmoji(lab.difficulty) + S.escape(S.diffLabel(lab.difficulty)) + "</span></td>" +
        '<td class="mono">' + S.escape(S.osMeta(lab.os).label) + "</td>" +
        '<td><span class="pts' + (points ? "" : " zero") + '">' +
          (points ? S.emoji("xp") + S.formatCount(points) + " XP" : "—") + "</span></td>" +
        "<td>" + status + "</td>" +
        '<td><a class="table-action" href="' + href + '">Open' + S.icon("chevronRight") + "</a></td>" +
      "</tr>"
    );
  }

  function renderResults(items, total) {
    lastItems = items;
    lastTotal = total;

    const shown = items.length;
    const sortLabel = (SORTS.filter(function (s) { return s[0] === state.sort; })[0] || ["", "Newest first"])[1];
    metaEl.innerHTML =
      "Showing <b>" + shown + "</b> of <b>" + total + "</b> " + S.plural(total, "operation") +
      " · " + S.escape(sortLabel);

    if (!items.length) {
      const filtered = Boolean(state.q || state.difficulty || state.os || state.track || state.type);
      resultsEl.innerHTML = S.emptyState(
        filtered ? "emoji:searching" : "emoji:vibe",
        filtered ? "No operations match" : "The catalog is empty",
        filtered
          ? "Loosen a filter or clear the search to see the full catalog."
          : "Publish a lab through the API and it will appear here immediately.",
        '<button class="btn" type="button" data-reset>Clear filters</button>'
      );
      return;
    }

    if (state.view === "table") {
      resultsEl.innerHTML =
        '<div class="table-wrap"><table class="lab-table">' +
          "<thead><tr><th>Operation</th><th>Delivery</th><th>Difficulty</th><th>Platform</th>" +
            "<th>XP</th><th>Status</th><th></th></tr></thead>" +
          "<tbody>" + items.map(tableRow).join("") + "</tbody>" +
        "</table></div>";
    } else {
      resultsEl.innerHTML = '<div class="lab-grid">' + items.map(S.labCard).join("") + "</div>";
    }
    S.icons(resultsEl);
  }

  function wireToolbar() {
    const q = toolbarEl.querySelector("[data-q]");
    const debounced = S.debounce(function () {
      state.q = q.value.trim();
      syncUrl();
      load();
    }, 260);

    if (q) q.addEventListener("input", debounced);

    const reset = toolbarEl.querySelector("[data-reset]");
    if (reset) reset.addEventListener("click", resetFilters);

    toolbarEl.querySelectorAll("select").forEach(function (select) {
      select.addEventListener("change", function () {
        if (select.hasAttribute("data-difficulty")) state.difficulty = select.value;
        if (select.hasAttribute("data-os")) state.os = select.value;
        if (select.hasAttribute("data-month")) state.month = select.value;
        if (select.hasAttribute("data-sort")) state.sort = select.value;
        syncUrl();
        load();
      });
    });

    toolbarEl.querySelectorAll("[data-view]").forEach(function (button) {
      button.addEventListener("click", function () {
        state.view = button.getAttribute("data-view");
        toolbarEl.querySelectorAll("[data-view]").forEach(function (other) {
          const active = other === button;
          other.classList.toggle("active", active);
          other.setAttribute("aria-pressed", String(active));
        });
        syncUrl();
        renderResults(lastItems, lastTotal);
      });
    });
  }

  function resetFilters() {
    state.type = "";
    state.q = "";
    state.difficulty = "";
    state.os = "";
    state.sort = "newest";
    state.track = "";
    state.month = "";
    renderTabs();
    renderToolbar();
    wireToolbar();
    renderTrackBanner();
    syncUrl();
    load();
  }

  async function load() {
    const seq = ++requestSeq;
    syncResetButton();
    resultsEl.innerHTML = '<div class="lab-grid">' + S.skeletonCards(6) + "</div>";
    try {
      const data = await S.api("/api/labs" + S.qs({
        type: state.type,
        q: state.q,
        difficulty: state.difficulty,
        os: state.os,
        sort: state.sort,
        track: state.track,
        month: state.month,
        limit: 60,
      }));
      if (seq !== requestSeq) return;
      renderResults(data.items || [], data.total || 0);
    } catch (err) {
      if (seq !== requestSeq) return;
      metaEl.textContent = "Catalog unavailable";
      resultsEl.innerHTML = S.emptyState(
        "server",
        "Could not load the catalog",
        err.message || "The API did not respond.",
        '<button class="btn btn-primary" type="button" data-retry>Try again</button>'
      );
      S.icons(resultsEl);
    }
  }

  tabsEl.addEventListener("click", function (event) {
    const button = event.target.closest("[data-type]");
    if (!button) return;
    const value = button.getAttribute("data-type");
    if (value === state.type) return;
    state.type = value;
    renderTabs();
    syncResetButton();
    syncUrl();
    load();
  });

  resultsEl.addEventListener("click", function (event) {
    if (event.target.closest("[data-reset]")) resetFilters();
    if (event.target.closest("[data-retry]")) load();
  });

  if (randomBtn) {
    randomBtn.addEventListener("click", async function () {
      randomBtn.disabled = true;
      try {
        const data = await S.api("/api/labs" + S.qs({ type: state.type, difficulty: state.difficulty, os: state.os, limit: 100 }));
        const items = data.items || [];
        if (!items.length) {
          S.toast("No operations match the current filters.", "warn");
          return;
        }
        const pick = items[Math.floor(Math.random() * items.length)];
        window.location.href = S.labHref(pick);
      } catch (err) {
        S.toast(err.message || "Could not pick an operation.", "warn");
      } finally {
        randomBtn.disabled = false;
      }
    });
  }

  function wireUniBanner() {
    if (!uniBanner) return;
    let dismissed = false;
    try {
      dismissed = window.localStorage.getItem("skeler:uni-banner") === "1";
    } catch (err) {
      /* storage can be unavailable; the banner simply stays visible */
    }
    if (dismissed) return;

    uniBanner.hidden = false;
    S.icons(uniBanner);
    const close = uniBanner.querySelector("[data-uni-banner-close]");
    if (!close) return;
    close.addEventListener("click", function () {
      uniBanner.remove();
      try {
        window.localStorage.setItem("skeler:uni-banner", "1");
      } catch (err) {
        /* dismissal lasts for this page view */
      }
    });
  }

  async function bootstrap() {
    const results = await Promise.allSettled([
      S.api("/api/stats"),
      S.api("/api/tracks"),
      S.api("/api/months"),
    ]);
    if (results[0].status === "fulfilled") stats = results[0].value;
    if (results[1].status === "fulfilled") tracks = results[1].value.items || [];
    if (results[2].status === "fulfilled") months = results[2].value.items || [];

    renderToolbar();
    wireToolbar();
    renderTabs();
    renderTrackBanner();
    wireUniBanner();
    load();
  }

  bootstrap();
})();
