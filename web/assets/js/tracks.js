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

  function renderTrack(track) {
    const iconName = TRACK_ICONS[track.icon] || "route";
    const tone = "tone-" + (track.accent === "amber" || track.accent === "bone" ? track.accent : "blood");
    const pct = S.percent(track.solvedCount, track.labCount);
    const labs = track.labs || [];
    return (
      '<article class="track-card ' + tone + '">' +
        '<div class="track-top">' +
          '<span class="track-icon">' + S.icon(iconName) + "</span>" +
          "<div><h3>" + S.escape(track.title) + "</h3>" +
            '<p class="track-tagline">' + S.escape(track.tagline) + "</p></div>" +
        "</div>" +
        '<div class="track-body">' +
          '<p class="track-desc">' + S.escape(track.description) + "</p>" +
          "<div>" +
            '<div class="track-progress-label"><span>Progress</span>' +
              "<span>" + track.solvedCount + " / " + track.labCount + " · " + pct + "%</span></div>" +
            '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
          "</div>" +
          '<div class="track-lab-list">' +
            (labs.length ? labs.map(function (lab) {
              return '<a class="track-lab' + (lab.solved ? " done" : "") + '" href="' + S.labHref(lab) + '">' +
                '<span class="t-dot" aria-hidden="true"></span>' +
                '<span class="t-name">' + S.escape(lab.title) + "</span>" +
                '<span class="t-pts">' + (Number(lab.points) ? lab.points + " XP" : "PRACTICE") + "</span>" +
              "</a>";
            }).join("") : '<p class="muted" style="font-size:11px">No operations assigned yet.</p>') +
          "</div>" +
          '<div class="track-foot">' +
            "<span>" + S.escape(S.diffLabel(track.difficulty)) + " path</span>" +
            '<a class="btn btn-sm" href="labs.html?track=' + encodeURIComponent(track.slug) + '">Open track</a>' +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function summarize(tracks) {
    const unique = {};
    tracks.forEach(function (track) {
      (track.labs || []).forEach(function (lab) { unique[lab.slug] = true; });
    });
    const total = Object.keys(unique).length;
    return tracks.length + " " + S.plural(tracks.length, "track") + " · " + total + " " + S.plural(total, "operation");
  }

  async function init() {
    gridEl.innerHTML = '<div class="skel" style="height:400px"></div><div class="skel" style="height:400px"></div><div class="skel" style="height:400px"></div>';
    try {
      const data = await S.api("/api/tracks");
      const tracks = data.items || [];
      if (!tracks.length) {
        gridEl.innerHTML = S.emptyState("route", "No tracks yet",
          "Tracks group operations into guided paths. Create one through the API to see it here.",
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
