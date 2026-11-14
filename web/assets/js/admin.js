/* ==========================================================================
   Skeler Labs — admin.js
   Token-gated catalog control: overview stats, lab table, drawer editor for
   identity, delivery payload, tracks and hints. All privileged calls carry an
   Authorization: Bearer header; the token lives in sessionStorage only.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("admin");

  const TOKEN_KEY = "skeler.admin.token";
  const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,80}$/;

  const TYPES = [
    ["download", "Download"],
    ["hosted", "Hosted"],
    ["challenge", "Challenge"],
  ];
  const DIFFS = [
    ["very-easy", "Very easy"],
    ["easy", "Easy"],
    ["medium", "Medium"],
    ["hard", "Hard"],
    ["insane", "Insane"],
  ];
  const SYSTEMS = [
    ["web", "Web"],
    ["linux", "Linux"],
    ["windows", "Windows"],
    ["android", "Android"],
    ["network", "Network"],
    ["multi", "Multi"],
  ];

  const gateEl = document.querySelector("[data-admin-gate]");
  const gateForm = document.querySelector("[data-admin-login]");
  const gateMsg = document.querySelector("[data-admin-msg]");
  const gateInput = document.querySelector("#admin-token");
  const gateBtn = document.querySelector("[data-admin-submit]");
  const lockEl = document.querySelector("[data-admin-lock]");
  const searchIconEl = document.querySelector("[data-admin-search-icon]");
  const appEl = document.querySelector("[data-admin-app]");
  const statsEl = document.querySelector("[data-admin-stats]");
  const rowsEl = document.querySelector("[data-admin-rows]");
  const emptyEl = document.querySelector("[data-admin-empty]");
  const countEl = document.querySelector("[data-admin-count]");
  const searchForm = document.querySelector("[data-admin-search]");
  const searchInput = document.querySelector("[data-admin-search-input]");
  const filterEl = document.querySelector("[data-admin-filter]");
  const refreshBtn = document.querySelector("[data-admin-refresh]");
  const newBtn = document.querySelector("[data-admin-new]");

  if (lockEl) lockEl.innerHTML = S.icon("lock");
  if (searchIconEl) searchIconEl.innerHTML = S.icon("search");

  const state = {
    token: "",
    labs: [],
    tracks: [],
    overview: null,
    filter: "all",
    q: "",
    original: null,
    drawer: null,
    escHandler: null,
  };

  /* ------------------------------------------------------------------ token */

  function readToken() {
    try {
      return sessionStorage.getItem(TOKEN_KEY) || "";
    } catch (err) {
      return "";
    }
  }

  function writeToken(token) {
    try {
      sessionStorage.setItem(TOKEN_KEY, token);
    } catch (err) {
      /* storage can be blocked; the token still lives in memory */
    }
  }

  function clearToken() {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch (err) {
      /* ignore */
    }
  }

  function adminApi(path, options) {
    // Admin calls authenticate with the shared token or an admin session. A
    // 401 here means "unlock again", not "sign out", so never let the shared
    // API client bounce the whole page to the login screen.
    const opts = Object.assign({ skipAuthRedirect: true }, options || {});
    // A signed-in admin already carries a session token through S.api. The
    // shared ADMIN_TOKEN remains as a fallback for automation and older tabs.
    if (state.token) {
      opts.headers = Object.assign({}, opts.headers || {}, {
        Authorization: "Bearer " + state.token,
      });
    }
    return S.api(path, opts);
  }

  /* ------------------------------------------------------------- messaging */

  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "form-msg" + (text ? " show" : "") + (kind ? " " + kind : "");
  }

  function authExpired(err) {
    if (!err || err.status !== 401) return false;
    state.token = "";
    clearToken();
    closeDrawer();
    showGate("Your admin session expired. Unlock again.");
    return true;
  }

  /* ------------------------------------------------------------ gate / app */

  function showGate(message) {
    appEl.hidden = true;
    gateEl.hidden = false;
    refreshBtn.hidden = true;
    newBtn.hidden = true;
    if (message) setMsg(gateMsg, message, "bad");
    if (gateInput) {
      gateInput.value = "";
      window.setTimeout(function () {
        gateInput.focus();
      }, 30);
    }
  }
  function showApp() {
    gateEl.hidden = true;
    appEl.hidden = false;
    refreshBtn.hidden = false;
    newBtn.hidden = false;
    setMsg(gateMsg, "", "");
  }

  gateForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    const token = (gateInput.value || "").trim();
    if (!token) {
      setMsg(gateMsg, "Enter the admin token to continue.", "bad");
      return;
    }
    state.token = token;
    gateBtn.disabled = true;
    setMsg(gateMsg, "Checking token…", "");
    try {
      await adminApi("/api/admin/session");
      writeToken(token);
      gateInput.value = "";
      showApp();
      await load();
      await loadUsers();
    } catch (err) {
      state.token = "";
      setMsg(gateMsg, err.status === 401 ? "That token was rejected." : err.message, "bad");
    } finally {
      gateBtn.disabled = false;
    }
  });

  /* ------------------------------------------------------------------- load */

  async function load() {
    try {
      const data = await adminApi("/api/admin/labs");
      state.labs = data.items || [];
      state.tracks = data.tracks || [];
      state.overview = data.overview || {};
      renderStats();
      renderTable();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  function renderStats() {
    const o = state.overview || {};
    const cards = [
      ["Total labs", o.total || 0],
      ["Published", o.active || 0],
      ["Drafts", o.drafts || 0],
      ["Challenges", o.challenges || 0],
      ["Solves", o.solves || 0],
      ["XP available", o.pointsAvailable || 0],
    ];
    statsEl.innerHTML = cards
      .map(function (card) {
        return (
          '<div class="admin-stat"><strong>' +
          S.formatCount(card[1]) +
          "</strong><span>" +
          S.escape(card[0]) +
          "</span></div>"
        );
      })
      .join("");
  }

  /* -------------------------------------------------------------------- rows */

  function visibleLabs() {
    const q = state.q.trim().toLowerCase();
    const rows = state.labs.filter(function (lab) {
      if (state.filter === "live" && !lab.isActive) return false;
      if (state.filter === "draft" && lab.isActive) return false;
      if (state.filter === "challenge" && lab.labType !== "challenge") return false;
      if (!q) return true;
      return (
        [lab.title, lab.slug, lab.category, lab.os, lab.labType, lab.difficulty]
          .join(" ")
          .toLowerCase()
          .indexOf(q) !== -1
      );
    });
    return rows.sort(function (a, b) {
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }

  function rowHTML(lab) {
    const meta = S.typeMeta(lab.labType);
    const diff = lab.difficulty || "medium";
    const diffCls = "diff diff-" + diff.replace(/[^a-z-]/g, "");
    const status = lab.isActive
      ? '<span class="admin-status is-live">Live</span>'
      : '<span class="admin-status is-draft">Draft</span>';
    const toggle = lab.isActive ? "Unpublish" : "Publish";
    const thumb = lab.thumbnail
      ? '<span class="admin-thumb" style="' + S.thumbStyle(lab.thumbnail) + '" aria-hidden="true"></span>'
      : "";
    return (
      "<tr>" +
        "<td>" +
          '<a class="admin-name" href="lab.html?slug=' + encodeURIComponent(lab.slug) + '" target="_blank" rel="noopener">' +
            thumb + S.escape(lab.title) +
          "</a>" +
          '<span class="admin-sub">' + S.escape(lab.slug) + " · " + S.escape(lab.category || "General") +
            (lab.isDemo ? " · demo" : "") + "</span>" +
        "</td>" +
        '<td><span class="admin-type">' + S.icon(meta.icon) + S.escape(meta.label) + "</span></td>" +
        '<td class="hide-sm"><span class="' + diffCls + '">' + S.escape(S.diffLabel(diff)) + "</span></td>" +
        "<td>" + status + "</td>" +
        '<td class="mono hide-sm">' + S.formatCount(lab.points) + "</td>" +
        '<td class="mono hide-sm">' + S.formatCount(lab.solves) + "</td>" +
        '<td class="mono hide-sm">' + (lab.tracks || []).length + "</td>" +
        '<td class="admin-sub hide-sm">' + S.escape(S.timeAgo(lab.updatedAt)) + "</td>" +
        '<td><div class="admin-row-actions">' +
          '<button class="btn" type="button" data-action="edit" data-id="' + S.escape(lab.id) + '">Edit</button>' +
          '<button class="btn" type="button" data-action="toggle" data-id="' + S.escape(lab.id) + '">' + toggle + "</button>" +
          '<button class="btn btn-danger" type="button" data-action="delete" data-id="' + S.escape(lab.id) + '">Delete</button>' +
        "</div></td>" +
      "</tr>"
    );
  }

  function renderTable() {
    const labs = visibleLabs();
    rowsEl.innerHTML = labs.map(rowHTML).join("");
    countEl.textContent = labs.length + " of " + state.labs.length + " labs";
    emptyEl.hidden = labs.length !== 0;
    if (!labs.length) {
      emptyEl.textContent = state.labs.length
        ? "No labs match this filter. Clear the search or pick another view."
        : "No labs yet. Use New lab to stage the first entry.";
    }
  }

  function labById(id) {
    return state.labs.filter(function (lab) {
      return lab.id === id;
    })[0];
  }

  rowsEl.addEventListener("click", function (event) {
    const btn = event.target.closest("[data-action]");
    if (!btn) return;
    const lab = labById(btn.getAttribute("data-id"));
    if (!lab) return;
    const action = btn.getAttribute("data-action");
    if (action === "edit") openDrawer(lab);
    else if (action === "toggle") toggleLab(lab);
    else if (action === "delete") deleteLab(lab);
  });

  filterEl.addEventListener("click", function (event) {
    const btn = event.target.closest("[data-filter]");
    if (!btn) return;
    state.filter = btn.getAttribute("data-filter");
    filterEl.querySelectorAll("[data-filter]").forEach(function (b) {
      b.classList.toggle("active", b === btn);
    });
    renderTable();
  });

  searchForm.addEventListener("submit", function (event) {
    event.preventDefault();
  });
  searchInput.addEventListener(
    "input",
    S.debounce(function () {
      state.q = searchInput.value || "";
      renderTable();
    }, 160)
  );

  refreshBtn.addEventListener("click", function () {
    load();
    loadUsers();
    S.toast("Catalog reloaded.", "ok");
  });
  newBtn.addEventListener("click", function () {
    openDrawer(null);
  });

  /* --------------------------------------------------------------- mutations */

  function toPayload(lab, overrides) {
    const base = {
      slug: lab.slug || "",
      title: lab.title || "",
      tagline: lab.tagline || "",
      description: lab.description || "",
      thumbnail: lab.thumbnail || "",
      labType: lab.labType || "challenge",
      difficulty: lab.difficulty || "medium",
      os: lab.os || "web",
      category: lab.category || "General",
      points: Number(lab.points) || 0,
      rating: Number(lab.rating) || 0,
      badge: lab.badge || "",
      releaseDate: lab.releaseDate || "",
      featured: !!lab.featured,
      isActive: !!lab.isActive,
      isDemo: !!lab.isDemo,
      downloadUrl: lab.downloadUrl || "",
      downloadFormat: lab.downloadFormat || "",
      downloadSizeMb: Number(lab.downloadSizeMb) || 0,
      downloadSha256: lab.downloadSha256 || "",
      hostedUrl: lab.hostedUrl || "",
      hostedProvider: lab.hostedProvider || "",
      flag: "",
      hints: (lab.hints || []).slice(),
      tracks: (lab.tracks || []).slice(),
    };
    return Object.assign(base, overrides || {});
  }

  async function toggleLab(lab) {
    const payload = toPayload(lab, { isActive: !lab.isActive });
    try {
      await adminApi("/api/admin/labs/" + lab.id, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      S.toast(lab.isActive ? "Lab unpublished." : "Lab published.", "ok");
      await load();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function deleteLab(lab) {
    const ok = await confirmDialog({
      title: "Delete this lab?",
      body:
        "<strong>" + S.escape(lab.title) + "</strong> and its solves, hints and track membership " +
        "will be removed. This cannot be undone.",
      confirm: "Delete lab",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/labs/" + lab.id, { method: "DELETE" });
      S.toast("Lab deleted.", "ok");
      await load();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  function confirmDialog(opts) {
    return new Promise(function (resolve) {
      const scrim = document.createElement("div");
      scrim.className = "modal-scrim";
      scrim.innerHTML =
        '<div class="modal-card" role="dialog" aria-modal="true">' +
          "<h3>" + S.escape(opts.title) + "</h3>" +
          "<p>" + opts.body + "</p>" +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-ghost" data-confirm-no>Cancel</button>' +
            '<button type="button" class="btn btn-danger" data-confirm-yes>' + S.escape(opts.confirm) + "</button>" +
          "</div>" +
        "</div>";
      document.body.appendChild(scrim);

      function done(value) {
        scrim.remove();
        document.removeEventListener("keydown", onKey);
        resolve(value);
      }
      function onKey(event) {
        if (event.key === "Escape") done(false);
      }
      scrim.addEventListener("click", function (event) {
        if (event.target === scrim || event.target.closest("[data-confirm-no]")) done(false);
        else if (event.target.closest("[data-confirm-yes]")) done(true);
      });
      document.addEventListener("keydown", onKey);
      scrim.querySelector("[data-confirm-yes]").focus();
    });
  }

  /* ----------------------------------------------------------------- drawer */

  function todayISO() {
    return new Date().toISOString().slice(0, 10);
  }

  function blankDraft() {
    return {
      slug: "",
      title: "",
      tagline: "",
      description: "",
      thumbnail: "",
      labType: "challenge",
      difficulty: "medium",
      os: "web",
      category: "General",
      points: 100,
      rating: 0,
      badge: "",
      releaseDate: todayISO(),
      featured: false,
      isActive: true,
      isDemo: false,
      downloadUrl: "",
      downloadFormat: "",
      downloadSizeMb: 0,
      downloadSha256: "",
      hostedUrl: "",
      hostedProvider: "",
      flag: "",
      flagSet: false,
      hints: [""],
      tracks: [],
    };
  }

  function draftFromLab(lab) {
    return Object.assign(blankDraft(), {
      slug: lab.slug || "",
      title: lab.title || "",
      tagline: lab.tagline || "",
      description: lab.description || "",
      thumbnail: lab.thumbnail || "",
      labType: lab.labType || "challenge",
      difficulty: lab.difficulty || "medium",
      os: lab.os || "web",
      category: lab.category || "General",
      points: Number(lab.points) || 0,
      rating: Number(lab.rating) || 0,
      badge: lab.badge || "",
      releaseDate: lab.releaseDate || todayISO(),
      featured: !!lab.featured,
      isActive: !!lab.isActive,
      isDemo: !!lab.isDemo,
      downloadUrl: lab.downloadUrl || "",
      downloadFormat: lab.downloadFormat || "",
      downloadSizeMb: Number(lab.downloadSizeMb) || 0,
      downloadSha256: lab.downloadSha256 || "",
      hostedUrl: lab.hostedUrl || "",
      hostedProvider: lab.hostedProvider || "",
      flagSet: !!lab.flagSet,
      hints: lab.hints && lab.hints.length ? lab.hints.slice() : [""],
      tracks: (lab.tracks || []).slice(),
    });
  }

  function inputField(name, label, value, attrs) {
    return (
      '<label class="field"><span class="field-label">' + label + "</span>" +
      '<input name="' + name + '" value="' + S.escape(value == null ? "" : value) + '" ' + (attrs || "") + ">" +
      "</label>"
    );
  }

  function selectField(name, label, value, options) {
    const opts = options
      .map(function (opt) {
        return (
          '<option value="' + opt[0] + '"' + (opt[0] === value ? " selected" : "") + ">" +
          S.escape(opt[1]) + "</option>"
        );
      })
      .join("");
    return (
      '<label class="field"><span class="field-label">' + label + "</span>" +
      '<select name="' + name + '">' + opts + "</select></label>"
    );
  }

  function checkField(name, label, checked) {
    return (
      '<label class="check"><input type="checkbox" name="' + name + '"' +
      (checked ? " checked" : "") + "><span>" + label + "</span></label>"
    );
  }

  function deliveryHTML(type, d) {
    if (type === "download") {
      return (
        '<div class="field-row">' +
          inputField("downloadFormat", "Format", d.downloadFormat, 'placeholder="OVA, Docker Compose, ISO"') +
          inputField("downloadSizeMb", "Size (MB)", d.downloadSizeMb, 'type="number" min="0" max="1048576" step="1"') +
        "</div>" +
        inputField("downloadUrl", "Download URL", d.downloadUrl, 'placeholder="https://… or demo:appliance" spellcheck="false"') +
        inputField("downloadSha256", "SHA-256 checksum", d.downloadSha256, 'placeholder="optional" spellcheck="false"')
      );
    }
    if (type === "hosted") {
      return (
        inputField("hostedUrl", "Launch URL", d.hostedUrl, 'placeholder="https://target.example.com" spellcheck="false"') +
        inputField("hostedProvider", "Provider", d.hostedProvider, 'placeholder="Self-hosted, cloud range, …"')
      );
    }
    const flagState = d.flagSet
      ? '<span class="admin-flag-state is-set">Flag stored</span>'
      : '<span class="admin-flag-state">No flag yet</span>';
    return (
      '<div class="field-row">' +
        '<label class="field"><span class="field-label">Flag ' + flagState + "</span>" +
          '<input name="flag" type="text" autocomplete="off" spellcheck="false" value="" placeholder="' +
          (d.flagSet ? "Leave blank to keep the stored flag" : "SKLER{...}") + '">' +
        "</label>" +
      "</div>" +
      '<p class="form-hint">The flag is hashed before storage and never returned by the API. ' +
        "Submitting a blank flag on an existing challenge keeps the current hash.</p>"
    );
  }

  function hintRowHTML(value) {
    return (
      '<div class="hint-row">' +
        '<textarea maxlength="600" placeholder="Progressive clue…">' + S.escape(value || "") + "</textarea>" +
        '<button type="button" class="icon-btn" data-remove-hint aria-label="Remove hint">' + S.icon("x") + "</button>" +
      "</div>"
    );
  }

  function trackChecksHTML(selected) {
    if (!state.tracks.length) {
      return '<p class="form-hint">No tracks exist yet. Create tracks through the seed or future track admin.</p>';
    }
    return state.tracks
      .map(function (track) {
        return (
          '<label class="check"><input type="checkbox" name="track" value="' + S.escape(track.slug) + '"' +
          (selected.indexOf(track.slug) !== -1 ? " checked" : "") + "><span>" +
          S.escape(track.title) + " · " + track.labCount + "</span></label>"
        );
      })
      .join("");
  }

  function openDrawer(lab) {
    closeDrawer();
    state.original = lab || null;
    state.drawer = draftFromLab(lab || blankDraft());

    const d = state.drawer;
    const editing = !!lab;

    const scrim = document.createElement("div");
    scrim.className = "drawer-scrim";
    scrim.setAttribute("data-drawer-scrim", "");

    const form = document.createElement("form");
    form.className = "drawer";
    form.setAttribute("data-drawer", "");
    form.setAttribute("role", "dialog");
    form.setAttribute("aria-modal", "true");
    form.setAttribute("aria-labelledby", "drawer-title");
    form.noValidate = true;
    form.innerHTML =
      '<div class="drawer-head">' +
        "<div>" +
          '<span class="drawer-kicker">' + (editing ? "Edit lab" : "New lab") + "</span>" +
          '<h2 id="drawer-title">' + (editing ? S.escape(lab.title) : "Stage a new lab") + "</h2>" +
        "</div>" +
        '<button type="button" class="icon-btn" data-drawer-close aria-label="Close editor">' + S.icon("x") + "</button>" +
      "</div>" +
      '<div class="drawer-body">' +
        '<div class="field-group">' +
          '<div class="field-group-title">Identity</div>' +
          '<div class="field-row">' +
            inputField("slug", "Slug", d.slug, 'placeholder="bone-vault" spellcheck="false"') +
            inputField("title", "Title", d.title, 'placeholder="Bone Vault"') +
          "</div>" +
          inputField("tagline", "Tagline", d.tagline, 'placeholder="One line shown on the card" maxlength="240"') +
          '<label class="field"><span class="field-label">Description</span>' +
            '<textarea name="description" placeholder="Briefing, scope, credentials and rules of engagement.">' +
            S.escape(d.description) + "</textarea></label>" +
        "</div>" +
        '<div class="field-group">' +
          '<div class="field-group-title">Presentation</div>' +
          inputField("thumbnail", "Thumbnail image URL", d.thumbnail,
            'placeholder="https://… or /assets/img/machine.webp" spellcheck="false" maxlength="2048"') +
          '<div class="thumb-preview" data-thumb-preview></div>' +
          '<p class="form-hint">Wide (16:9) or square artwork works best. Cards crop to fit and the lab page shows it full width.</p>' +
        "</div>" +
        '<div class="field-group">' +
          '<div class="field-group-title">Classification</div>' +
          '<div class="field-row three">' +
            selectField("labType", "Delivery", d.labType, TYPES) +
            selectField("difficulty", "Difficulty", d.difficulty, DIFFS) +
            selectField("os", "Platform", d.os, SYSTEMS) +
          "</div>" +
          '<div class="field-row">' +
            inputField("category", "Category", d.category, 'placeholder="General" maxlength="80"') +
            inputField("badge", "Badge", d.badge, 'placeholder="optional" maxlength="40"') +
          "</div>" +
          '<div class="field-row three">' +
            inputField("points", "Points", d.points, 'type="number" min="0" max="100000" step="1"') +
            inputField("rating", "Rating", d.rating, 'type="number" min="0" max="5" step="0.1"') +
            inputField("releaseDate", "Release date", d.releaseDate, 'type="date"') +
          "</div>" +
          '<div class="check-grid">' +
            checkField("featured", "Featured", d.featured) +
            checkField("isActive", "Published", d.isActive) +
            checkField("isDemo", "Demo entry", d.isDemo) +
          "</div>" +
        "</div>" +
        '<div class="field-group">' +
          '<div class="field-group-title">Delivery payload</div>' +
          '<div data-delivery></div>' +
        "</div>" +
        '<div class="field-group">' +
          '<div class="field-group-title">Tracks</div>' +
          '<div class="check-grid" data-tracks>' + trackChecksHTML(d.tracks) + "</div>" +
        "</div>" +
        '<div class="field-group">' +
          '<div class="field-group-title">Hints</div>' +
          '<div class="hint-editor" data-hints>' + d.hints.map(hintRowHTML).join("") + "</div>" +
          '<div class="drawer-actions-row">' +
            '<button type="button" class="btn btn-sm btn-ghost" data-add-hint>' + S.icon("spark") + "Add hint</button>" +
            '<span class="form-hint">Max 12 · shown progressively on the lab page.</span>' +
          "</div>" +
        "</div>" +
      "</div>" +
      '<div class="drawer-foot">' +
        '<span class="drawer-status">' +
          (editing ? "Editing " + S.escape(lab.slug) : "Unsaved draft") +
        "</span>" +
        '<div class="drawer-actions">' +
          '<button type="button" class="btn btn-ghost" data-drawer-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-drawer-save>' +
            (editing ? "Save changes" : "Create lab") + "</button>" +
        "</div>" +
        '<div class="form-msg" data-drawer-msg role="alert"></div>' +
      "</div>";

    document.body.appendChild(scrim);
    document.body.appendChild(form);

    renderDelivery();
    renderThumbPreview();
    document.body.style.overflow = "hidden";

    const closeBtn = form.querySelector("[data-drawer-close]");
    const cancelBtn = form.querySelector("[data-drawer-cancel]");
    const saveBtn = form.querySelector("[data-drawer-save]");

    scrim.addEventListener("click", closeDrawer);
    closeBtn.addEventListener("click", closeDrawer);
    cancelBtn.addEventListener("click", closeDrawer);
    form.addEventListener("submit", function (event) {
      saveDrawer(event, saveBtn, form);
    });
    form.addEventListener("input", onDraftInput);
    form.addEventListener("change", onDraftChange);
    form.querySelector("[data-add-hint]").addEventListener("click", function () {
      const wrap = form.querySelector("[data-hints]");
      wrap.insertAdjacentHTML("beforeend", hintRowHTML(""));
      const rows = wrap.querySelectorAll("textarea");
      rows[rows.length - 1].focus();
    });
    form.querySelector("[data-hints]").addEventListener("click", function (event) {
      const btn = event.target.closest("[data-remove-hint]");
      if (btn) btn.closest(".hint-row").remove();
    });

    state.escHandler = function (event) {
      if (event.key === "Escape") closeDrawer();
    };
    document.addEventListener("keydown", state.escHandler);

    const slugInput = form.querySelector('input[name="slug"]');
    if (slugInput) slugInput.focus();
  }

  function renderDelivery() {
    const form = document.querySelector("[data-drawer]");
    if (!form || !state.drawer) return;
    const host = form.querySelector("[data-delivery]");
    if (host) host.innerHTML = deliveryHTML(state.drawer.labType, state.drawer);
  }

  function renderThumbPreview() {
    const form = document.querySelector("[data-drawer]");
    if (!form) return;
    const host = form.querySelector("[data-thumb-preview]");
    const input = form.querySelector('input[name="thumbnail"]');
    if (!host || !input) return;

    const url = input.value.trim();
    host.classList.remove("has-img", "is-broken");
    if (!url) {
      host.textContent = "No thumbnail. Cards fall back to the delivery glyph.";
      return;
    }

    host.textContent = "Loading thumbnail…";
    const probe = new Image();
    probe.onload = function () {
      host.innerHTML = '<span class="thumb-preview-img" style="' + S.thumbStyle(url) + '"></span>';
      host.classList.add("has-img");
    };
    probe.onerror = function () {
      host.classList.add("is-broken");
      host.textContent = "That image could not be loaded. Check the link.";
    };
    probe.src = url;
  }

  const previewThumb = S.debounce(renderThumbPreview, 320);

  function onDraftInput(event) {
    const el = event.target;
    if (!el.name || !state.drawer) return;
    state.drawer[el.name] = el.type === "checkbox" ? el.checked : el.value;
    if (el.name === "thumbnail") previewThumb();
  }

  function onDraftChange(event) {
    const el = event.target;
    if (!state.drawer) return;
    if (el.name === "labType") {
      state.drawer.labType = el.value;
      renderDelivery();
    }
  }

  function closeDrawer() {
    const scrim = document.querySelector("[data-drawer-scrim]");
    const form = document.querySelector("[data-drawer]");
    if (scrim) scrim.remove();
    if (form) form.remove();
    if (state.escHandler) {
      document.removeEventListener("keydown", state.escHandler);
      state.escHandler = null;
    }
    document.body.style.overflow = "";
    state.original = null;
    state.drawer = null;
  }

  function fieldValue(form, name) {
    const el = form.querySelector('[name="' + name + '"]');
    return el ? el.value : "";
  }

  function isChecked(form, name) {
    const el = form.querySelector('[name="' + name + '"]');
    return !!(el && el.checked);
  }

  async function saveDrawer(event, saveBtn, form) {
    event.preventDefault();
    const msg = form.querySelector("[data-drawer-msg]");
    const editing = state.original;

    const labType = fieldValue(form, "labType");
    const flagValue = fieldValue(form, "flag").trim();
    const payload = {
      slug: fieldValue(form, "slug").trim().toLowerCase(),
      title: fieldValue(form, "title").trim(),
      tagline: fieldValue(form, "tagline").trim(),
      description: fieldValue(form, "description").trim(),
      thumbnail: fieldValue(form, "thumbnail").trim(),
      labType: labType,
      difficulty: fieldValue(form, "difficulty"),
      os: fieldValue(form, "os"),
      category: fieldValue(form, "category").trim() || "General",
      points: parseInt(fieldValue(form, "points"), 10) || 0,
      rating: parseFloat(fieldValue(form, "rating")) || 0,
      badge: fieldValue(form, "badge").trim(),
      releaseDate: fieldValue(form, "releaseDate"),
      featured: isChecked(form, "featured"),
      isActive: isChecked(form, "isActive"),
      isDemo: isChecked(form, "isDemo"),
      downloadUrl: fieldValue(form, "downloadUrl").trim(),
      downloadFormat: fieldValue(form, "downloadFormat").trim(),
      downloadSizeMb: parseInt(fieldValue(form, "downloadSizeMb"), 10) || 0,
      downloadSha256: fieldValue(form, "downloadSha256").trim(),
      hostedUrl: fieldValue(form, "hostedUrl").trim(),
      hostedProvider: fieldValue(form, "hostedProvider").trim(),
      flag: labType === "challenge" ? flagValue : "",
      hints: Array.prototype.map
        .call(form.querySelectorAll("[data-hints] textarea"), function (el) {
          return el.value.trim();
        })
        .filter(Boolean),
      tracks: Array.prototype.map.call(
        form.querySelectorAll('input[name="track"]:checked'),
        function (el) {
          return el.value;
        }
      ),
    };

    const problem = validatePayload(payload, !!editing);
    if (problem) {
      setMsg(msg, problem, "bad");
      return;
    }

    const originalText = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
    setMsg(msg, "", "");

    try {
      if (editing) {
        await adminApi("/api/admin/labs/" + editing.id, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
      } else {
        await adminApi("/api/admin/labs", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      closeDrawer();
      S.toast(editing ? "Lab updated." : "Lab created.", "ok");
      await load();
    } catch (err) {
      saveBtn.disabled = false;
      saveBtn.textContent = originalText;
      if (authExpired(err)) return;
      setMsg(msg, err.message, "bad");
    }
  }

  function validatePayload(p, editing) {
    if (!SLUG_RE.test(p.slug)) {
      return "Slug must be 2–81 lowercase letters, digits or hyphens and start with a letter or digit.";
    }
    if (!p.title) return "Title is required.";
    if (p.thumbnail && !/^(https?:\/\/|\/[^\/])/.test(p.thumbnail)) {
      return "Thumbnail must be an http(s) URL or a site path starting with /.";
    }
    if (p.labType === "download" && !p.downloadFormat) {
      return "Download labs need a format (for example OVA or Docker Compose).";
    }
    if (p.labType === "hosted" && !/^https?:\/\//.test(p.hostedUrl)) {
      return "Hosted labs need an http(s) launch URL.";
    }
    if (p.labType === "challenge" && !editing && !p.flag) {
      return "A challenge needs a flag on creation.";
    }
    return "";
  }

  /* ------------------------------------------------------------- user directory */

  const usersRowsEl = document.querySelector("[data-admin-users]");
  const usersCountEl = document.querySelector("[data-admin-users-count]");
  const currentUser = S.currentUser();

  function userRoleChip(role) {
    return role === "admin"
      ? '<span class="chip hot">' + S.icon("shield") + "Admin</span>"
      : '<span class="chip">' + S.icon("users") + "Operator</span>";
  }

  function userRow(user) {
    const self = currentUser && currentUser.id === user.id;
    const status = user.status === "active"
      ? '<span class="admin-status is-live">Active</span>'
      : '<span class="admin-status is-draft">Suspended</span>';
    return (
      "<tr>" +
        '<td><span class="admin-name">' + S.escape(user.email) + "</span>" +
          '<span class="admin-sub">' + S.escape(user.handle) + " · joined " + S.escape(S.shortDate(user.createdAt)) + "</span></td>" +
        "<td>" + userRoleChip(user.role) + "</td>" +
        "<td>" + status + "</td>" +
        '<td class="mono">' + S.formatCount(user.xp) + "</td>" +
        '<td class="mono">' + S.formatCount(user.solves) + "</td>" +
        '<td class="mono hide-sm">' + S.formatCount(user.sessions) + "</td>" +
        '<td class="admin-sub hide-sm">' + (user.lastLoginAt ? S.escape(S.timeAgo(user.lastLoginAt)) : "never") + "</td>" +
        '<td><div class="admin-row-actions">' +
          '<select class="select select-sm" data-user-role data-id="' + S.escape(user.id) + '" aria-label="Role for ' +
            S.escape(user.email) + '"' + (self ? " disabled" : "") + ">" +
            '<option value="member"' + (user.role === "member" ? " selected" : "") + ">Member</option>" +
            '<option value="admin"' + (user.role === "admin" ? " selected" : "") + ">Admin</option>" +
          "</select>" +
          '<button class="btn btn-sm' + (user.status === "active" ? " btn-danger" : "") + '" type="button" ' +
            'data-user-toggle data-id="' + S.escape(user.id) + '" data-status="' +
            (user.status === "active" ? "suspended" : "active") + '"' + (self ? " disabled" : "") + ">" +
            (user.status === "active" ? "Suspend" : "Activate") +
          "</button>" +
        "</div></td>" +
      "</tr>"
    );
  }

  async function loadUsers() {
    if (!usersRowsEl) return;
    try {
      const data = await adminApi("/api/admin/users");
      const users = data.items || [];
      usersRowsEl.innerHTML = users.map(userRow).join("");
      if (usersCountEl) usersCountEl.textContent = users.length + " " + S.plural(users.length, "account");
    } catch (err) {
      if (authExpired(err)) return;
      usersRowsEl.innerHTML = '<tr><td colspan="8" class="muted">Accounts unavailable.</td></tr>';
    }
  }

  async function updateUser(id, body) {
    try {
      await adminApi("/api/admin/users/" + encodeURIComponent(id), {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      S.toast("Account updated.", "ok");
      await loadUsers();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not update the account.", "warn");
      await loadUsers();
    }
  }

  if (usersRowsEl) {
    usersRowsEl.addEventListener("change", function (event) {
      const select = event.target.closest("[data-user-role]");
      if (!select) return;
      const row = select.closest("tr");
      const statusBtn = row && row.querySelector("[data-user-toggle]");
      updateUser(select.getAttribute("data-id"), {
        role: select.value,
        status: statusBtn ? statusBtn.getAttribute("data-status") : "active",
      });
    });

    usersRowsEl.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-user-toggle]");
      if (!btn) return;
      const row = btn.closest("tr");
      const roleSelect = row && row.querySelector("[data-user-role]");
      const nextStatus = btn.getAttribute("data-status");
      if (nextStatus === "suspended" &&
          !window.confirm("Suspend this account? Its active sessions are revoked immediately.")) {
        return;
      }
      updateUser(btn.getAttribute("data-id"), {
        role: roleSelect ? roleSelect.value : "member",
        status: nextStatus,
      });
    });
  }

  /* ---------------------------------------------------------------- startup */

  async function boot() {
    if (S.isAdmin()) {
      state.token = "";
      showApp();
      await load();
      await loadUsers();
      return;
    }

    const token = readToken();
    if (!token) {
      showGate("Sign in with an administrator account, or unlock with the shared admin token.");
      return;
    }
    state.token = token;
    try {
      await adminApi("/api/admin/session");
      showApp();
      await load();
      await loadUsers();
    } catch (err) {
      state.token = "";
      if (err.status === 401) clearToken();
      showGate(err.message);
    }
  }

  boot();
})();
