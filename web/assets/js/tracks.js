/* ==========================================================================
   Skeler Labs — tracks.js
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("tracks");

  const gridEl = document.querySelector("[data-tracks]");
  const summaryEl = document.querySelector("[data-track-summary]");
  const countEl = document.querySelector("[data-track-count]");
  const pathsEl = document.querySelector("[data-paths]");
  const pathCountEl = document.querySelector("[data-path-count]");

  const TRACK_ICONS = {
    radar: "radar",
    globe: "globe",
    terminal: "terminal",
    box: "box",
    fingerprint: "fingerprint",
    skull: "skull",
    server: "server",
    code: "code",
  };

  function renderCard(item, kind) {
    const iconName = TRACK_ICONS[item.icon] || "route";
    const tone = "tone-" + (item.accent === "amber" || item.accent === "bone" ? item.accent : "blood");
    const pct = S.percent(item.solvedCount, item.labCount);
    const isPath = kind === "path";
    const href = (isPath ? "path/" : "module/") + encodeURIComponent(item.slug);
    const action = isPath ? "Open path" : "Open module";
    const art = item.image
      ? '<img src="' + S.escape(item.image) + '" alt="" loading="lazy" decoding="async">'
      : '<span class="track-glyph" aria-hidden="true">' + S.icon(iconName) + "</span>";
    return (
      '<article class="track-card ' + tone + '">' +
        '<a class="track-cover" href="' + href + '" aria-label="' + S.escape("Open " + item.title) + '">' +
          art +
        "</a>" +
        '<div class="track-body">' +
          '<div class="track-heading">' +
            "<h3>" + S.escape(item.title) + "</h3>" +
            '<span class="track-count">' + item.labCount + " " + S.plural(item.labCount, "lab") + "</span>" +
          "</div>" +
          '<p class="track-tagline">' + S.escape(item.tagline) + "</p>" +
          '<p class="track-desc">' + S.escape(item.description) + "</p>" +
          '<div class="track-progress">' +
            '<div class="track-progress-label"><span>' + (isPath ? "Curriculum" : "Progress") + "</span>" +
              "<span>" + (pct >= 100 ? S.emoji("hundred") : "") +
              item.solvedCount + " / " + item.labCount + " · " + pct + "%</span></div>" +
            '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
          "</div>" +
          '<div class="track-foot">' +
            "<span>" + S.diffEmoji(item.difficulty) + S.escape(S.diffLabel(item.difficulty)) + " " +
              (isPath ? "path" : "track") + "</span>" +
            '<a class="btn btn-sm" href="' + href + '">' + action + "</a>" +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function renderPath(path) {
    return renderCard(path, "path");
  }

  function renderTrack(track) {
    return renderCard(track, "track");
  }

  function summarize(tracks) {
    const unique = {};
    tracks.forEach(function (track) {
      (track.labs || []).forEach(function (lab) { unique[lab.slug] = true; });
    });
    const total = Object.keys(unique).length;
    return tracks.length + " " + S.plural(tracks.length, "track") + " · " + total + " " + S.plural(total, "operation");
  }

  async function loadPaths() {
    if (!pathsEl) return;
    try {
      const data = await S.api("/api/paths");
      const paths = data.items || [];
      if (!paths.length) {
        pathsEl.innerHTML = S.emptyState("emoji:butterfly", "No learning paths yet",
          "Paths turn the catalog into an ordered curriculum. Create one in the admin portal to see it here.",
          '<a class="btn" href="labs.html">Browse the catalog</a>');
        S.icons(pathsEl);
        return;
      }
      pathsEl.innerHTML = paths.map(renderPath).join("");
      S.icons(pathsEl);
      if (pathCountEl) pathCountEl.textContent = String(paths.length);
    } catch (err) {
      pathsEl.innerHTML = S.emptyState("server", "Paths unavailable",
        err.message || "The API did not respond.",
        '<button class="btn" type="button" data-path-retry>Try again</button>');
      S.icons(pathsEl);
      const retry = pathsEl.querySelector("[data-path-retry]");
      if (retry) retry.addEventListener("click", loadPaths);
    }
  }

  async function init() {
    loadPaths();
    gridEl.innerHTML = '<div class="skel" style="height:400px"></div><div class="skel" style="height:400px"></div><div class="skel" style="height:400px"></div>';
    try {
      const data = await S.api("/api/tracks");
      const tracks = data.items || [];
      if (!tracks.length) {
        gridEl.innerHTML = S.emptyState("route", "No tracks yet",
          "Tracks group operations into guided paths. Create one in the admin portal to see it here.",
          '<a class="btn" href="labs.html">Browse the catalog</a>');
        return;
      }
      gridEl.innerHTML = tracks.map(renderTrack).join("") +
        (tracks.length % 2
          ? '<a class="catalog-cta track-cta" href="labs.html">' +
              '<span class="catalog-cta-icon">' + S.icon("layers") + "</span>" +
              "<strong>Not sure where to start?</strong>" +
              '<span class="catalog-cta-copy">Browse the full catalog and pick a delivery type that fits your setup.</span>' +
              '<span class="catalog-cta-go">Browse catalog' + S.icon("arrowRight") + "</span>" +
            "</a>"
          : "");
      S.icons(gridEl);
      if (summaryEl) summaryEl.textContent = summarize(tracks);
      if (countEl) countEl.textContent = String(tracks.length);
      const ctaEl = document.querySelector("[data-track-cta]");
      if (ctaEl) {
        const nextTrack = tracks.filter(function (track) { return track.solvedCount < track.labCount; })[0];
        if (nextTrack) {
          ctaEl.href = "labs.html?track=" + encodeURIComponent(nextTrack.slug);
          ctaEl.innerHTML = "Continue " + S.escape(nextTrack.title) + S.icon("arrowRight");
          S.icons(ctaEl);
        }
      }
    } catch (err) {
      gridEl.innerHTML = S.emptyState("server", "Tracks unavailable",
        err.message || "The API did not respond.",
        '<button class="btn btn-primary" type="button" data-retry>Try again</button>');
      S.icons(gridEl);
      gridEl.querySelector("[data-retry]").addEventListener("click", init);
    }
  }

  init();
})();
