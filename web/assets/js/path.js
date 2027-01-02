/* ==========================================================================
   Skeler Labs — path.js
   One page for both kinds of collection: tracks (modules) and learning paths.
   Reads ?kind=track|path&slug=..., renders the curriculum, progress ring,
   about panel and the like / enrollment controls backed by /api.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("tracks");

  // Rewritten routes (/module/<slug>, /path/<slug>) hide the query string, so
  // fall back to the pathname when ?kind/?slug are absent.
  const segments = window.location.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  const routeKind = segments[0] === "module" ? "track" : segments[0] === "path" ? "path" : "";
  const routeSlug = routeKind && segments[1] ? decodeURIComponent(segments[1]) : "";
  const kindParam = S.param("kind", routeKind || "path");
  const kind = kindParam === "track" ? "track" : "path";
  const isTrack = kind === "track";
  const noun = isTrack ? "module" : "path";
  const nounTitle = isTrack ? "Module" : "Learning path";
  const endpoint = isTrack ? "/api/tracks" : "/api/paths";
  const apiBase = isTrack ? "/api/tracks/" : "/api/paths/";
  const slug = S.param("slug", routeSlug);

  const crumbsEl = document.querySelector("[data-crumbs]");
  const rootEl = document.querySelector("[data-path-root]");
  const heroEl = document.querySelector("[data-hero]");
  const mainEl = document.querySelector("[data-main]");
  const asideEl = document.querySelector("[data-aside]");
  const errorEl = document.querySelector("[data-path-error]");
  const relatedWrap = document.querySelector("[data-related-wrap]");
  const relatedEl = document.querySelector("[data-related]");

  const TYPE_ICON = { download: "download", hosted: "globe", challenge: "flag" };
  let state = null;

  function totalPoints(item) {
    return (item.labs || []).reduce(function (sum, lab) {
      return sum + (Number(lab.points) || 0);
    }, 0);
  }

  function nextLab(item) {
    const labs = item.labs || [];
    return labs.filter(function (lab) { return !lab.solved; })[0] || labs[0] || null;
  }

  function percentSolved(item) {
    return S.percent(item.solvedCount, item.labCount);
  }

  function heroMark(item) {
    if (item.image) {
      return '<img src="' + S.escape(S.assetURL(item.image)) + '" alt="" loading="lazy" decoding="async">';
    }
    return '<span class="track-glyph">' + S.icon(item.icon || "route") + "</span>";
  }

  function renderHero(item) {
    const pct = percentSolved(item);
    const points = totalPoints(item);
    const diff = item.difficulty || "";
    heroEl.innerHTML =
      '<div class="path-hero-mark' + (item.image ? " is-img" : "") + '">' + heroMark(item) + "</div>" +
      '<div class="path-hero-copy">' +
        '<a class="path-back" href="/tracks">' + S.icon("arrowRight") + "All modules</a>" +
        '<div class="eyebrow">' + nounTitle + "</div>" +
        "<h1>" + S.escape(item.title) + "</h1>" +
        (item.tagline ? '<p class="path-tagline">' + S.escape(item.tagline) + "</p>" : "") +
        '<div class="path-meta">' +
          (diff ? '<span class="diff diff-' + S.escape(diff) + '">' +
            S.diffEmoji(diff) + S.escape(S.diffLabel(diff)) + "</span>" : "") +
          "<span>" + item.labCount + " " + S.plural(item.labCount, "lab") + "</span>" +
          "<span>" + S.formatCount(points) + " XP total</span>" +
          "<span>" + item.solvedCount + " solved · " + pct + "%</span>" +
        "</div>" +
      "</div>" +
      '<div class="path-actions">' +
        '<button class="path-like' + (item.liked ? " is-liked" : "") + '" type="button" data-like ' +
          'aria-pressed="' + (item.liked ? "true" : "false") + '" title="Like this ' + noun + '">' +
          S.emoji("heart") + '<span data-like-count>' + S.formatCount(item.likes || 0) + "</span>" +
        "</button>" +
        '<button class="btn' + (item.enrolled ? "" : " btn-primary") + '" type="button" data-enroll>' +
          (item.enrolled ? S.icon("check") + "Enrolled" : S.icon("userPlus") + "Enroll") +
        "</button>" +
      "</div>";

    const likeBtn = heroEl.querySelector("[data-like]");
    const enrollBtn = heroEl.querySelector("[data-enroll]");
    if (likeBtn) likeBtn.addEventListener("click", toggleLike);
    if (enrollBtn) enrollBtn.addEventListener("click", toggleEnroll);
    if (likeBtn) bindLike(likeBtn);
  }

  function renderCurriculum(item) {
    const labs = item.labs || [];
    if (!labs.length) {
      mainEl.innerHTML = S.emptyState("route", "No labs in this " + noun + " yet",
        "The curriculum is being rebuilt. Browse the catalog in the meantime.",
        '<a class="btn" href="/labs">Browse the catalog</a>');
      S.icons(mainEl);
      return;
    }
    const rows = labs.map(function (lab, index) {
      const type = S.typeMeta(lab.labType);
      const meta = [lab.category, S.diffLabel(lab.difficulty), type.label]
        .filter(Boolean)
        .map(function (part) { return S.escape(part); })
        .join(" · ");
      const xp = Number(lab.points) > 0
        ? S.emoji("xp") + "+" + S.formatCount(lab.points) + " XP"
        : "Practice";
      return (
        '<li class="path-step' + (lab.solved ? " is-solved" : "") + '">' +
          '<a href="' + S.labHref(lab) + '">' +
            '<span class="path-step-index">' + String(index + 1).padStart(2, "0") + "</span>" +
            '<span class="path-step-icon">' + S.icon(TYPE_ICON[lab.labType] || "box") + "</span>" +
            '<span class="path-step-body">' +
              "<strong>" + S.escape(S.labTitle(lab)) + "</strong>" +
              '<span class="path-step-meta">' + meta + "</span>" +
            "</span>" +
            '<span class="path-step-xp">' + xp + "</span>" +
            '<span class="path-step-state">' +
              (lab.solved ? S.icon("check") : S.icon("chevronRight")) +
            "</span>" +
          "</a>" +
        "</li>"
      );
    }).join("");

    mainEl.innerHTML =
      '<section class="card path-curriculum">' +
        '<div class="path-curriculum-head">' +
          "<div><h2>Curriculum</h2>" +
            "<p>Clear the labs in order, or jump to the step you need.</p></div>" +
          '<span class="path-curriculum-count">' + labs.length + " " + S.plural(labs.length, "step") + "</span>" +
        "</div>" +
        '<ol class="path-steps">' + rows + "</ol>" +
      "</section>";
    S.icons(mainEl);
  }

  function renderAside(item) {
    const pct = percentSolved(item);
    const total = item.labCount || 0;
    const solved = item.solvedCount || 0;
    const points = totalPoints(item);
    const earned = (item.labs || []).reduce(function (sum, lab) {
      return sum + (lab.solved ? Number(lab.points) || 0 : 0);
    }, 0);
    const radius = 46;
    const circumference = 2 * Math.PI * radius;
    const dash = (pct / 100) * circumference;
    const target = nextLab(item);
    const done = total > 0 && solved >= total;
    const label = done ? "Review the curriculum" : solved > 0 ? "Continue at step " + (solved + 1) : "Start the first step";
    const link = target
      ? '<a class="btn btn-primary btn-block" href="' + S.labHref(target) + '">' +
          (done ? S.emoji("hundred") : S.icon("arrowRight")) + label + "</a>"
      : "";

    const mix = { download: 0, hosted: 0, challenge: 0 };
    (item.labs || []).forEach(function (lab) {
      if (mix[lab.labType] !== undefined) mix[lab.labType] += 1;
    });
    const mixRows = [
      ["Download", mix.download, "download"],
      ["Hosted", mix.hosted, "globe"],
      ["Challenge", mix.challenge, "flag"],
    ].filter(function (row) { return row[1] > 0; })
      .map(function (row) {
        return '<span class="path-mix-row">' + S.icon(row[2]) + "<span>" + row[0] +
          "</span><strong>" + row[1] + "</strong></span>";
      }).join("");

    asideEl.innerHTML =
      '<section class="card path-progress-card">' +
        '<div class="path-ring" aria-label="' + pct + '% complete">' +
          '<svg viewBox="0 0 120 120" aria-hidden="true">' +
            '<circle class="path-ring-track" cx="60" cy="60" r="' + radius + '"></circle>' +
            '<circle class="path-ring-fill" cx="60" cy="60" r="' + radius + '" ' +
              'stroke-dasharray="' + dash.toFixed(1) + " " + circumference.toFixed(1) + '"></circle>' +
          "</svg>" +
          "<span><strong>" + pct + "%</strong><small>complete</small></span>" +
        "</div>" +
        '<div class="path-progress-rows">' +
          '<div><span>Solved</span><strong>' + solved + " / " + total + "</strong></div>" +
          '<div><span>XP secured</span><strong>' + S.formatCount(earned) + " / " + S.formatCount(points) + "</strong></div>" +
          '<div><span>Enrollment</span><strong data-enroll-state>' + (item.enrolled ? "Enrolled" : "Not enrolled") + "</strong></div>" +
        "</div>" +
        link +
        '<p class="path-progress-note">Progress comes from solving labs, so it follows your account across devices. ' +
          "Enrollment only pins this " + noun + " for later.</p>" +
      "</section>" +

      '<section class="card info-card path-about">' +
        "<h2>" + S.icon("info") + "About this " + noun + "</h2>" +
        '<p class="prose">' + S.escape(item.description || item.tagline || "") + "</p>" +
        (mixRows ? '<div class="path-mix">' + mixRows + "</div>" : "") +
        '<div class="path-owner">' +
          '<span class="path-owner-glyph">' + S.icon("skull") + "</span>" +
          "<div><strong>Skeler Labs</strong><span>Curriculum author</span></div>" +
        "</div>" +
      "</section>";
    S.icons(asideEl);
  }

  function renderRelated(item, items) {
    const others = items.filter(function (other) { return other.slug !== item.slug; });
    if (!others.length) return;
    relatedEl.innerHTML = others.slice(0, 3).map(function (other) {
      const otherKind = isTrack ? "/module/" : "/path/";
      return (
        '<a class="related-card" href="' + otherKind + encodeURIComponent(other.slug) + '">' +
          '<span class="path-owner-glyph">' + S.icon(other.icon || "route") + "</span>" +
          "<div><strong>" + S.escape(other.title) + "</strong>" +
            "<span>" + other.labCount + " " + S.plural(other.labCount, "lab") + " · " +
              S.diffEmoji(other.difficulty) + S.escape(S.diffLabel(other.difficulty)) + "</span></div>" +
        "</a>"
      );
    }).join("");
    relatedWrap.hidden = false;
    S.icons(relatedEl);
  }

  function renderCrumbs(item) {
    crumbsEl.innerHTML =
      '<a href="/tracks">Modules</a>' + S.icon("chevronRight") +
      "<span>" + S.escape(item.title) + "</span>";
  }

  function syncEnrollButton(item) {
    const btn = heroEl.querySelector("[data-enroll]");
    if (!btn) return;
    btn.className = "btn" + (item.enrolled ? "" : " btn-primary");
    btn.innerHTML = item.enrolled
      ? S.icon("check") + "Enrolled"
      : S.icon("userPlus") + "Enroll";
    const stateEl = asideEl.querySelector("[data-enroll-state]");
    if (stateEl) stateEl.textContent = item.enrolled ? "Enrolled" : "Not enrolled";
  }

  function bindLike(btn) {
    btn.setAttribute("aria-pressed", state.liked ? "true" : "false");
  }

  async function toggleLike() {
    const btn = heroEl.querySelector("[data-like]");
    if (!btn || !state) return;
    btn.disabled = true;
    try {
      const res = await S.api(apiBase + encodeURIComponent(state.slug) + "/like", { method: "POST" });
      state.likes = Number(res.likes) || 0;
      state.liked = Boolean(res.liked);
      btn.classList.toggle("is-liked", state.liked);
      bindLike(btn);
      const countEl = btn.querySelector("[data-like-count]");
      if (countEl) countEl.textContent = S.formatCount(state.likes);
    } catch (err) {
      S.toast(err.message || "Could not update the like.", "warn");
    } finally {
      btn.disabled = false;
    }
  }

  async function toggleEnroll() {
    const btn = heroEl.querySelector("[data-enroll]");
    if (!btn || !state) return;
    btn.disabled = true;
    try {
      const res = await S.api(apiBase + encodeURIComponent(state.slug) + "/enroll", { method: "POST" });
      state.enrolled = Boolean(res.enrolled);
      syncEnrollButton(state);
      S.toast(state.enrolled
        ? "Enrolled in " + state.title + "."
        : "Removed " + state.title + " from your enrollments.", "ok");
    } catch (err) {
      S.toast(err.message || "Could not update enrollment.", "warn");
    } finally {
      const fresh = heroEl.querySelector("[data-enroll]");
      if (fresh) fresh.disabled = false;
    }
  }

  function showError(title, message) {
    rootEl.hidden = true;
    errorEl.hidden = false;
    errorEl.innerHTML = S.emptyState("alert", title, message,
      '<a class="btn" href="/tracks">Back to modules</a>');
    S.icons(errorEl);
  }

  async function init() {
    if (!slug) {
      showError("No " + noun + " selected", "Open a module from the modules page to see its curriculum.");
      return;
    }
    try {
      const data = await S.api(endpoint);
      const items = data.items || [];
      const item = items.filter(function (entry) { return entry.slug === slug; })[0];
      if (!item) {
        showError("That " + noun + " is not in the catalog",
          "It may have been renamed or retired. The current modules are one click away.");
        return;
      }
      state = item;
      renderCrumbs(item);
      renderHero(item);
      renderCurriculum(item);
      renderAside(item);
      renderRelated(item, items);
    } catch (err) {
      showError(isTrack ? "Modules unavailable" : "Paths unavailable",
        err.message || "The API did not respond. Try again in a moment.");
    }
  }

  init();
})();
