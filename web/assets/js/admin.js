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
  const seasonsEl = document.querySelector("[data-admin-seasons]");
  const seasonsCountEl = document.querySelector("[data-admin-seasons-count]");
  const seasonNewBtn = document.querySelector("[data-season-new]");
  const avatarsEl = document.querySelector("[data-admin-avatars]");
  const avatarsCountEl = document.querySelector("[data-admin-avatars-count]");
  const avatarNewBtn = document.querySelector("[data-avatar-new]");

  if (lockEl) lockEl.innerHTML = S.icon("lock");
  if (searchIconEl) searchIconEl.innerHTML = S.icon("search");

  const state = {
    token: "",
    labs: [],
    tracks: [],
    seasons: [],
    avatars: [],
    users: [],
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
      await loadSeasons();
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

  /* ---------------------------------------------------------------- seasons */

  function seasonDate(value) {
    return value ? S.shortDate(value) : "—";
  }

  function renderSeasons() {
    if (!seasonsEl) return;
    const seasons = state.seasons;
    if (seasonsCountEl) {
      seasonsCountEl.textContent = seasons.length + " " + S.plural(seasons.length, "season");
    }
    if (!seasons.length) {
      seasonsEl.innerHTML = '<p class="muted">No seasons yet. Create one before the next drop.</p>';
      return;
    }
    seasonsEl.innerHTML = seasons
      .map(function (season) {
        return (
          '<article class="season-item' + (season.isActive ? " is-active" : "") + '">' +
            '<div class="season-main">' +
              '<div class="season-title">' +
                '<span class="season-dot" aria-hidden="true"></span>' +
                "<strong>" + S.escape(season.name) + "</strong>" +
                (season.isActive ? '<span class="admin-status is-live">Active</span>' : "") +
              "</div>" +
              (season.tagline ? "<p>" + S.escape(season.tagline) + "</p>" : "") +
              '<div class="season-meta">' +
                "<span>" + S.escape(season.slug) + "</span>" +
                "<span>" + season.labCount + " " + S.plural(season.labCount, "lab") + "</span>" +
                "<span>" + season.earlyAccessDays + "-day early window</span>" +
                "<span>Starts " + S.escape(seasonDate(season.startsAt)) + "</span>" +
                "<span>Ends " + S.escape(seasonDate(season.endsAt)) + "</span>" +
              "</div>" +
            "</div>" +
            '<div class="admin-row-actions">' +
              (season.isActive
                ? ""
                : '<button class="btn btn-sm" type="button" data-season-activate data-id="' +
                  S.escape(season.id) + '">Make active</button>') +
              '<button class="btn btn-sm" type="button" data-season-edit data-id="' +
                S.escape(season.id) + '">Edit</button>' +
              '<button class="btn btn-sm btn-danger" type="button" data-season-delete data-id="' +
                S.escape(season.id) + '">Delete</button>' +
            "</div>" +
          "</article>"
        );
      })
      .join("");
  }

  async function loadSeasons() {
    if (!seasonsEl) return;
    try {
      const data = await adminApi("/api/admin/seasons");
      state.seasons = data.items || [];
      renderSeasons();
    } catch (err) {
      if (authExpired(err)) return;
      seasonsEl.innerHTML = '<p class="muted">Seasons unavailable. ' + S.escape(err.message || "") + "</p>";
    }
  }

  function seasonById(id) {
    return state.seasons.filter(function (season) {
      return season.id === id;
    })[0];
  }

  function seasonPayload(season, changes) {
    const base = {
      slug: season.slug || "",
      name: season.name || "",
      tagline: season.tagline || "",
      startsAt: season.startsAt || "",
      endsAt: season.endsAt || "",
      earlyAccessDays: Number(season.earlyAccessDays) || 0,
      isActive: !!season.isActive,
    };
    return Object.assign(base, changes || {});
  }

  async function activateSeason(season) {
    try {
      await adminApi("/api/admin/seasons/" + season.id, {
        method: "PUT",
        body: JSON.stringify(seasonPayload(season, { isActive: true })),
      });
      S.toast(season.name + " is now the active season.", "ok");
      await loadSeasons();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function deleteSeason(season) {
    const ok = await confirmDialog({
      title: "Delete this season?",
      body:
        "<strong>" + S.escape(season.name) + "</strong> will be removed. Its " +
        season.labCount + " " + S.plural(season.labCount, "lab") +
        " stay published but become unassigned.",
      confirm: "Delete season",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/seasons/" + season.id, { method: "DELETE" });
      S.toast("Season deleted.", "ok");
      await loadSeasons();
      await load();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  function openSeasonDialog(season) {
    const editing = !!season;
    const draft = season || {
      slug: "",
      name: "",
      tagline: "",
      startsAt: "",
      endsAt: "",
      earlyAccessDays: 7,
      isActive: !state.seasons.some(function (s) { return s.isActive; }),
    };
    const asDate = function (value) {
      return value ? String(value).slice(0, 10) : "";
    };

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide" role="dialog" aria-modal="true" aria-labelledby="season-dialog-title" novalidate>' +
        '<span class="eyebrow">' + (editing ? "Edit season" : "New season") + "</span>" +
        '<h3 id="season-dialog-title">' + (editing ? S.escape(draft.name) : "Stage a season") + "</h3>" +
        '<div class="modal-form">' +
          '<div class="field-row">' +
            inputField("slug", "Slug", draft.slug, 'placeholder="season-02" spellcheck="false"') +
            inputField("name", "Name", draft.name, 'placeholder="Season 02" maxlength="80"') +
          "</div>" +
          inputField("tagline", "Tagline", draft.tagline, 'placeholder="Short line shown on the season chip" maxlength="240"') +
          '<div class="field-row three">' +
            inputField("startsAt", "Starts", asDate(draft.startsAt), 'type="date"') +
            inputField("endsAt", "Ends", asDate(draft.endsAt), 'type="date"') +
            inputField("earlyAccessDays", "Early access (days)", draft.earlyAccessDays, 'type="number" min="0" max="60" step="1"') +
          "</div>" +
          checkField("isActive", "Active season", draft.isActive) +
        "</div>" +
        '<div class="form-msg" data-season-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-season-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-season-save>' +
            (editing ? "Save season" : "Create season") + "</button>" +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = form.querySelector("[data-season-msg]");
    const saveBtn = form.querySelector("[data-season-save]");

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-season-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        slug: fieldValue(form, "slug").trim().toLowerCase(),
        name: fieldValue(form, "name").trim(),
        tagline: fieldValue(form, "tagline").trim(),
        startsAt: fieldValue(form, "startsAt"),
        endsAt: fieldValue(form, "endsAt"),
        earlyAccessDays: parseInt(fieldValue(form, "earlyAccessDays"), 10) || 0,
        isActive: isChecked(form, "isActive"),
      };
      if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(payload.slug)) {
        setMsg(msg, "Slug needs 2–81 lowercase letters, digits or hyphens.", "bad");
        return;
      }
      if (!payload.name) {
        setMsg(msg, "Give the season a name.", "bad");
        return;
      }

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        if (editing) {
          await adminApi("/api/admin/seasons/" + season.id, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await adminApi("/api/admin/seasons", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        close();
        S.toast(editing ? "Season updated." : "Season created.", "ok");
        await loadSeasons();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message, "bad");
      }
    });

    const slugInput = form.querySelector('input[name="slug"]');
    if (slugInput) slugInput.focus();
  }

  if (seasonsEl) {
    seasonsEl.addEventListener("click", function (event) {
      const activate = event.target.closest("[data-season-activate]");
      if (activate) {
        const season = seasonById(activate.getAttribute("data-id"));
        if (season) activateSeason(season);
        return;
      }
      const edit = event.target.closest("[data-season-edit]");
      if (edit) {
        const season = seasonById(edit.getAttribute("data-id"));
        if (season) openSeasonDialog(season);
        return;
      }
      const remove = event.target.closest("[data-season-delete]");
      if (remove) {
        const season = seasonById(remove.getAttribute("data-id"));
        if (season) deleteSeason(season);
      }
    });
  }
  if (seasonNewBtn) {
    seasonNewBtn.addEventListener("click", function () {
      openSeasonDialog(null);
    });
  }

  /* ---------------------------------------------------------------- avatars */

  function renderAvatars() {
    if (!avatarsEl) return;
    const options = state.avatars;
    if (avatarsCountEl) {
      avatarsCountEl.textContent = options.length + " " + S.plural(options.length, "avatar");
    }
    if (!options.length) {
      avatarsEl.innerHTML = '<p class="muted">No portraits yet. Add the first one for operators to pick.</p>';
      return;
    }
    avatarsEl.innerHTML = options
      .map(function (option) {
        return (
          '<article class="avatar-admin-item' + (option.isActive ? "" : " is-retired") + '">' +
            '<span class="avatar has-img"><img src="' + S.escape(option.imageUrl) +
              '" alt="" loading="lazy" decoding="async"></span>' +
            '<div class="avatar-admin-copy">' +
              "<strong>" + S.escape(option.name) + "</strong>" +
              '<span class="mono">' + S.escape(option.slug) + " · order " + option.sortOrder + "</span>" +
              "<span>" + option.usage + " " + S.plural(option.usage, "account") + "</span>" +
            "</div>" +
            '<div class="avatar-admin-actions">' +
              '<span class="admin-status' + (option.isActive ? " is-live" : "") + '">' +
                (option.isActive ? "Live" : "Retired") + "</span>" +
              '<button class="btn btn-sm" type="button" data-avatar-edit data-id="' +
                S.escape(option.id) + '">Edit</button>' +
              '<button class="btn btn-sm btn-danger" type="button" data-avatar-delete data-id="' +
                S.escape(option.id) + '">Delete</button>' +
            "</div>" +
          "</article>"
        );
      })
      .join("");
  }

  async function loadAvatars() {
    if (!avatarsEl) return;
    try {
      const data = await adminApi("/api/admin/avatars");
      state.avatars = data.items || [];
      renderAvatars();
    } catch (err) {
      if (authExpired(err)) return;
      avatarsEl.innerHTML = '<p class="muted">Avatars unavailable. ' + S.escape(err.message || "") + "</p>";
    }
  }

  function avatarById(id) {
    return state.avatars.filter(function (option) {
      return option.id === id;
    })[0];
  }

  async function deleteAvatar(option) {
    const ok = await confirmDialog({
      title: "Delete this avatar?",
      body:
        "<strong>" + S.escape(option.name) + "</strong> will leave the library. " +
        (option.usage
          ? option.usage + " " + S.plural(option.usage, "account") + " using it fall back to initials."
          : "No accounts use it yet.") +
        " Retire it instead to keep existing selections visible.",
      confirm: "Delete avatar",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/avatars/" + option.id, { method: "DELETE" });
      S.toast("Avatar deleted.", "ok");
      await loadAvatars();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  function openAvatarDialog(option) {
    const editing = !!option;
    const draft = option || {
      slug: "",
      name: "",
      imageUrl: "",
      sortOrder: 100,
      isActive: true,
    };

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide" role="dialog" aria-modal="true" aria-labelledby="avatar-dialog-title" novalidate>' +
        '<span class="eyebrow">' + (editing ? "Edit avatar" : "New avatar") + "</span>" +
        '<h3 id="avatar-dialog-title">' + (editing ? S.escape(draft.name) : "Add a portrait") + "</h3>" +
        '<div class="modal-form">' +
          '<div class="field-row">' +
            inputField("slug", "Slug", draft.slug, 'placeholder="skull-bandana" spellcheck="false"') +
            inputField("name", "Name", draft.name, 'placeholder="Bandana Skull" maxlength="60"') +
          "</div>" +
          inputField("imageUrl", "Image URL", draft.imageUrl,
            'placeholder="/assets/img/avatars/skull-bandana.webp or https://…" spellcheck="false"') +
          '<div class="field-row">' +
            inputField("sortOrder", "Sort order", draft.sortOrder, 'type="number" min="0" max="1000" step="1"') +
            checkField("isActive", "Show in the library", draft.isActive) +
          "</div>" +
          '<div class="avatar-preview">' +
            '<span class="avatar has-img"><img data-avatar-preview-img' +
              (draft.imageUrl ? ' src="' + S.escape(draft.imageUrl) + '"' : "") + ' alt=""></span>' +
            "<span>Preview updates as you edit the URL.</span>" +
          "</div>" +
        "</div>" +
        '<div class="form-msg" data-avatar-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-avatar-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-avatar-save>' +
            (editing ? "Save avatar" : "Create avatar") + "</button>" +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = form.querySelector("[data-avatar-msg]");
    const saveBtn = form.querySelector("[data-avatar-save]");
    const previewImg = form.querySelector("[data-avatar-preview-img]");
    const urlInput = form.querySelector('input[name="imageUrl"]');

    if (urlInput) {
      urlInput.addEventListener("input", function () {
        const value = urlInput.value.trim();
        if (value) {
          previewImg.setAttribute("src", value);
        } else {
          previewImg.removeAttribute("src");
        }
      });
    }

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-avatar-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        slug: fieldValue(form, "slug").trim().toLowerCase(),
        name: fieldValue(form, "name").trim(),
        imageUrl: fieldValue(form, "imageUrl").trim(),
        sortOrder: parseInt(fieldValue(form, "sortOrder"), 10) || 0,
        isActive: isChecked(form, "isActive"),
      };
      if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(payload.slug)) {
        setMsg(msg, "Slug needs 2–81 lowercase letters, digits or hyphens.", "bad");
        return;
      }
      if (!payload.name) {
        setMsg(msg, "Give the avatar a display name.", "bad");
        return;
      }
      if (!/^(https?:\/\/|\/)/.test(payload.imageUrl)) {
        setMsg(msg, "Use an http(s) URL or a site-relative path starting with /.", "bad");
        return;
      }

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        if (editing) {
          await adminApi("/api/admin/avatars/" + option.id, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await adminApi("/api/admin/avatars", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        close();
        S.toast(editing ? "Avatar updated." : "Avatar created.", "ok");
        await loadAvatars();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message, "bad");
      }
    });

    const slugInput = form.querySelector('input[name="slug"]');
    if (slugInput) slugInput.focus();
  }

  if (avatarsEl) {
    avatarsEl.addEventListener("click", function (event) {
      const edit = event.target.closest("[data-avatar-edit]");
      if (edit) {
        const option = avatarById(edit.getAttribute("data-id"));
        if (option) openAvatarDialog(option);
        return;
      }
      const remove = event.target.closest("[data-avatar-delete]");
      if (remove) {
        const option = avatarById(remove.getAttribute("data-id"));
        if (option) deleteAvatar(option);
      }
    });
  }
  if (avatarNewBtn) {
    avatarNewBtn.addEventListener("click", function () {
      openAvatarDialog(null);
    });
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
            (lab.seasonName ? " · " + S.escape(lab.seasonName) : "") +
            (lab.isDemo ? " · demo" : "") + "</span>" +
        "</td>" +
        '<td><span class="admin-type">' + S.icon(meta.icon) + S.escape(meta.label) + "</span>" +
          (lab.accessTier === "premium"
            ? '<span class="access-pill" style="margin-left:6px">Premium</span>'
            : "") + "</td>" +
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
    loadSeasons();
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
      releaseAt: lab.releaseAt || "",
      seasonId: lab.seasonId || "",
      accessTier: lab.accessTier || "free",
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
      releaseAt: "",
      seasonId: "",
      accessTier: "free",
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
      releaseAt: lab.releaseAt ? String(lab.releaseAt).slice(0, 16) : "",
      seasonId: lab.seasonId || "",
      accessTier: lab.accessTier || "free",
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

  function seasonOptions(selected) {
    const options = [["", "Unassigned"]];
    state.seasons.forEach(function (season) {
      options.push([season.id, season.name + (season.isActive ? " · active" : "")]);
    });
    return options;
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
          '<div class="field-row three">' +
            selectField("seasonId", "Season", d.seasonId, seasonOptions()) +
            selectField("accessTier", "Access", d.accessTier, [
              ["free", "Free · early window"],
              ["premium", "Premium · subscribers"],
            ]) +
            inputField("releaseAt", "Release time", d.releaseAt, 'type="datetime-local"') +
          "</div>" +
          '<p class="form-hint">Subscribers open this lab at the release time. Free accounts wait out the season early-access window. Premium labs never open to free accounts.</p>' +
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
    if (el.name) {
      state.drawer[el.name] = el.type === "checkbox" ? el.checked : el.value;
    }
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
      releaseAt: fieldValue(form, "releaseAt"),
      seasonId: fieldValue(form, "seasonId"),
      accessTier: fieldValue(form, "accessTier") || "free",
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
    const planActive = user.plan === "premium" &&
      (!user.planExpiresAt || new Date(user.planExpiresAt).getTime() > Date.now());
    const plan = planActive
      ? '<span class="access-pill">Premium</span>' +
        (user.planExpiresAt
          ? '<span class="admin-sub">until ' + S.escape(S.shortDate(user.planExpiresAt)) + "</span>"
          : '<span class="admin-sub">no expiry</span>')
      : user.plan === "premium"
        ? '<span class="admin-status is-draft">Expired</span>'
        : '<span class="admin-sub">Free</span>';
    return (
      "<tr>" +
        '<td><div class="admin-user-cell">' + S.avatar(user, "sm") +
          '<div><span class="admin-name">' + S.escape(user.email) + "</span>" +
          '<span class="admin-sub">' + S.escape(user.handle) + " · joined " + S.escape(S.shortDate(user.createdAt)) + "</span></div></div></td>" +
        "<td>" + userRoleChip(user.role) + "</td>" +
        "<td>" + status + "</td>" +
        "<td>" + plan + "</td>" +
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
          '<button class="btn btn-sm" type="button" data-user-plan data-id="' + S.escape(user.id) + '">Plan</button>' +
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
      state.users = users;
      usersRowsEl.innerHTML = users.map(userRow).join("");
      if (usersCountEl) usersCountEl.textContent = users.length + " " + S.plural(users.length, "account");
    } catch (err) {
      if (authExpired(err)) return;
      usersRowsEl.innerHTML = '<tr><td colspan="9" class="muted">Accounts unavailable.</td></tr>';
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

  function openPlanDialog(user) {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    const plan = user.plan === "premium" ? "premium" : "free";
    const expiry = user.planExpiresAt ? String(user.planExpiresAt).slice(0, 10) : "";
    scrim.innerHTML =
      '<form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="plan-dialog-title" novalidate>' +
        '<span class="eyebrow">Membership</span>' +
        '<h3 id="plan-dialog-title">' + S.escape(user.handle) + "</h3>" +
        '<p>' + S.escape(user.email) + "</p>" +
        '<div class="modal-form">' +
          '<label class="field"><span class="field-label">Plan</span>' +
            '<select name="plan">' +
              '<option value="free"' + (plan === "free" ? " selected" : "") + ">Free</option>" +
              '<option value="premium"' + (plan === "premium" ? " selected" : "") + ">Premium</option>" +
            "</select></label>" +
          '<label class="field"><span class="field-label">Expires <span class="field-opt">optional</span></span>' +
            '<input type="date" name="expiresAt" value="' + S.escape(expiry) + '">' +
          "</label>" +
          '<p class="form-hint">Leave the date blank for a membership with no expiry. A plain date covers the whole day (UTC).</p>' +
        "</div>" +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-plan-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-plan-save>Save plan</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-plan-cancel]")) close();
    });

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      const nextPlan = fieldValue(form, "plan");
      const expires = fieldValue(form, "expiresAt");
      close();
      updateUser(user.id, {
        role: user.role,
        status: user.status,
        plan: nextPlan,
        planExpiresAt: nextPlan === "premium" ? expires : "",
      });
    });
  }

  if (usersRowsEl) {
    usersRowsEl.addEventListener("change", function (event) {
      const select = event.target.closest("[data-user-role]");
      if (!select) return;
      const row = select.closest("tr");
      const statusBtn = row && row.querySelector("[data-user-toggle]");
      const id = select.getAttribute("data-id");
      const target = (state.users || []).filter(function (u) { return u.id === id; })[0];
      updateUser(id, {
        role: select.value,
        status: statusBtn ? statusBtn.getAttribute("data-status") : "active",
        plan: target ? target.plan : "free",
        planExpiresAt: target && target.planExpiresAt ? target.planExpiresAt : "",
      });
    });

    usersRowsEl.addEventListener("click", function (event) {
      const planBtn = event.target.closest("[data-user-plan]");
      if (planBtn) {
        const target = (state.users || []).filter(function (u) {
          return u.id === planBtn.getAttribute("data-id");
        })[0];
        if (target) openPlanDialog(target);
        return;
      }
      const btn = event.target.closest("[data-user-toggle]");
      if (!btn) return;
      const row = btn.closest("tr");
      const roleSelect = row && row.querySelector("[data-user-role]");
      const nextStatus = btn.getAttribute("data-status");
      if (nextStatus === "suspended" &&
          !window.confirm("Suspend this account? Its active sessions are revoked immediately.")) {
        return;
      }
      const id = btn.getAttribute("data-id");
      const target = (state.users || []).filter(function (u) { return u.id === id; })[0];
      updateUser(id, {
        role: roleSelect ? roleSelect.value : "member",
        status: nextStatus,
        plan: target ? target.plan : "free",
        planExpiresAt: target && target.planExpiresAt ? target.planExpiresAt : "",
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
      await loadSeasons();
      await loadAvatars();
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
      await loadSeasons();
      await loadAvatars();
    } catch (err) {
      state.token = "";
      if (err.status === 401) clearToken();
      showGate(err.message);
    }
  }

  boot();
})();
