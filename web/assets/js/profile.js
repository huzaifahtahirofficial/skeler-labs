/* ==========================================================================
   Skeler Labs — profile.js
   Public, shareable operator dossier at /u/{handle}: rank, XP, streak,
   cleared machines and a share card with the studio artwork.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("profile", { public: true });

  const EMOJI = {
    verified: "RedCheckMark.gif",
    streak: "Fire.gif",
    xp: "sparkles_red.png",
    clear: "100_white.png",
  };

  function emoji(name, cls) {
    const file = EMOJI[name];
    if (!file) return "";
    return (
      '<img class="emoji' + (cls ? " " + cls : "") + '" src="/assets/img/emojis/' + file +
      '" width="16" height="16" alt="" aria-hidden="true" loading="lazy" decoding="async">'
    );
  }

  const rootEl = document.querySelector("[data-profile]");

  // /u/{handle} is rewritten server-side; the browser URL keeps the path and
  // never sees ?u=, so fall back to the pathname.
  function handleFromLocation() {
    const fromQuery = String(S.param("u", "") || "").trim();
    if (fromQuery) return fromQuery;
    const match = window.location.pathname.match(/^\/u\/([^/]+)\/?$/i);
    if (!match) return "";
    try {
      return decodeURIComponent(match[1]);
    } catch (err) {
      return match[1];
    }
  }

  const handle = handleFromLocation();
  let profile = null;

  function monthStamp(value) {
    if (!value) return "—";
    const date = new Date(value);
    if (isNaN(date.getTime())) return "—";
    return date.toLocaleDateString("en-GB", { month: "short", year: "numeric" });
  }

  function selfProfile() {
    const me = S.currentUser();
    return me && handle && me.handle && me.handle.toLowerCase() === handle.toLowerCase();
  }

  function orgChip(org) {
    if (!org) return "";
    return (
      '<a class="org-chip" href="/universities">' +
        S.icon(org.kind === "company" ? "building" : "cap") +
        "<span>" + S.escape(org.name) + "</span>" +
      "</a>"
    );
  }

  function headMarkup(p) {
    const self = selfProfile();
    return (
      '<header class="pf-head">' +
        '<div class="pf-id">' +
          '<div class="pf-id-copy">' +
            '<span class="eyebrow">Operator dossier <span class="slash">/</span> ' +
              S.escape(S.rankLabel(p)) + "</span>" +
            "<h1>@" + S.escape(p.handle) + "</h1>" +
            '<div class="pf-tags">' +
              (orgChip(p.organization) || "") +
              '<span class="pf-tag">' + S.icon("calendar") +
                "Member since " + S.escape(monthStamp(p.memberSince)) + "</span>" +
              (self
                ? '<a class="pf-tag is-self" href="/account">' + S.icon("fingerprint") + "This is you · edit profile</a>"
                : "") +
            "</div>" +
          "</div>" +
        "</div>" +
        '<div class="pf-actions">' +
          '<button class="btn btn-primary btn-sm" type="button" data-pf-share>' +
            S.icon("share") + "Share profile</button>" +
          '<button class="btn btn-sm" type="button" data-pf-copy>' +
            S.icon("copy") + "Copy link</button>" +
        "</div>" +
      "</header>"
    );
  }

  function rankMarkup(p) {
    const into = Number(p.xpIntoLevel) || 0;
    const next = Number(p.xpForNext) || 0;
    const pct = next ? Math.min(100, Math.round((into / next) * 100)) : 0;
    const position = Number(p.rankPosition) || 0;
    return (
      '<section class="pf-rank" aria-label="Rank and XP">' +
        '<span class="pf-crest" aria-hidden="true">' + S.rankInsignia(p, "skull") + "</span>" +
        '<div class="pf-rank-main">' +
          '<div class="pf-rank-line">' +
            "<strong>" + S.escape(S.rankLabel(p)) + "</strong>" +
            (p.rankGrade ? '<span class="pf-grade">' + S.escape(p.rankGrade) + "</span>" : "") +
            '<span class="pf-level">Level ' + (Number(p.level) || 1) + "</span>" +
          "</div>" +
          '<div class="pf-meter" role="presentation"><i style="width:' + pct + '%"></i></div>' +
          '<span class="pf-rank-meta">' +
            S.formatCount(into) + " / " + S.formatCount(next) + " XP toward level " +
            ((Number(p.level) || 1) + 1) +
          "</span>" +
        "</div>" +
        '<div class="pf-xp">' +
          "<span>" + emoji("xp") + "Total XP</span>" +
          "<strong>" + S.formatCount(p.xp) + "</strong>" +
        "</div>" +
      "</section>"
    );
  }

  function statsMarkup(p) {
    const cells = [
      [S.formatCount(p.solves), "Machines cleared", "clear"],
      [S.formatCount(p.streakWeeks), "Week streak", "streak"],
      [Number(p.rankPosition) ? "#" + p.rankPosition : "—", "Global rank", "xp"],
      [S.formatCount(p.downloads), "Download labs", ""],
      [S.formatCount(p.hosted), "Hosted labs", ""],
      [S.formatCount(p.challenge), "Challenges", ""],
    ];
    return (
      '<section class="pf-stats" aria-label="Operator totals">' +
        cells.map(function (cell) {
          return (
            '<div class="pf-stat">' +
              "<strong>" + cell[0] + "</strong>" +
              "<span>" + (cell[2] ? emoji(cell[2]) : "") + cell[1] + "</span>" +
            "</div>"
          );
        }).join("") +
      "</section>"
    );
  }

  function solvesMarkup(p) {
    const solved = p.solvedLabs || [];
    if (!solved.length) {
      return S.emptyState(
        "flag",
        "No machines cleared yet",
        "@" + (p.handle || "operator") + " has not popped a machine on record. The chain is waiting.",
        '<a class="btn btn-sm" href="/roadmap">Open the roadmap</a>'
      );
    }
    return (
      '<div class="pf-solves-head">' +
        '<div class="eyebrow pf-solves-eyebrow">' + emoji("verified") +
          'Cleared <span class="slash">/</span> Machines</div>' +
        '<span class="admin-count">' + solved.length + " " + S.plural(solved.length, "machine") + "</span>" +
      "</div>" +
      '<div class="table-wrap"><table class="lab-table">' +
        "<thead><tr><th>Machine</th><th>Delivery</th><th>XP</th><th>Cleared</th><th></th></tr></thead>" +
        "<tbody>" + solved.map(function (item) {
          const type = S.typeMeta(item.labType);
          return (
            "<tr>" +
              '<td><a class="pf-row-lab" href="' + S.labHref(item) + '">' +
                '<span class="chip">' + S.icon(type.icon) + S.escape(type.label) + "</span>" +
                "<span><strong>" + S.escape(S.labTitle(item)) + "</strong>" +
                  '<span class="mono">' + S.escape(item.slug) + "</span></span>" +
              "</a></td>" +
              '<td><span class="chip">' + S.icon(type.icon) + S.escape(type.label) + "</span></td>" +
              '<td><span class="pts' + (item.points ? "" : " zero") + '">' +
                (item.points ? S.formatCount(item.points) + " XP" : "—") + "</span></td>" +
              '<td class="mono">' + S.escape(S.shortDate(item.solvedAt)) + "</td>" +
              '<td><a class="table-action" href="' + S.labHref(item) + '">Open' +
                S.icon("chevronRight") + "</a></td>" +
            "</tr>"
          );
        }).join("") + "</tbody>" +
      "</table></div>"
    );
  }

  function render(p) {
    document.title = "@" + p.handle + " · Skeler Labs";
    const description = document.querySelector('meta[name="description"]');
    if (description) {
      description.setAttribute(
        "content",
        "@" + p.handle + " — " + (p.rankLabel || "Operator") + ", level " + (p.level || 1) +
          ", " + S.formatCount(p.xp) + " XP and " + p.solves + " machines cleared on Skeler Labs."
      );
    }
    rootEl.innerHTML =
      headMarkup(p) +
      rankMarkup(p) +
      statsMarkup(p) +
      '<section class="pf-solves">' + solvesMarkup(p) + "</section>";
    S.icons(rootEl);
  }

  function notFound() {
    document.title = "Operator not found · Skeler Labs";
    rootEl.innerHTML = S.emptyState(
      "fingerprint",
      "No operator goes by that handle",
      "The profile link may be outdated or the handle changed. The leaderboard lists every active operator.",
      '<div class="pf-actions-inline">' +
        '<a class="btn btn-sm" href="/leaderboard">Open leaderboard</a>' +
        '<a class="btn btn-sm btn-primary" href="/login?mode=register">Claim a handle</a>' +
      "</div>"
    );
    S.icons(rootEl);
  }

  function wire() {
    rootEl.addEventListener("click", function (event) {
      if (event.target.closest("[data-pf-share]") && profile) {
        S.shareProfile(profile);
      }
      if (event.target.closest("[data-pf-copy]") && profile) {
        S.copyText(S.profileShareURL(profile.handle)).then(function () {
          S.toast("Profile link copied.", "ok");
        }).catch(function () {
          S.toast("Could not copy the link.", "warn");
        });
      }
    });
  }

  async function boot() {
    if (!handle) {
      notFound();
      return;
    }
    try {
      const data = await S.api("/api/u/" + encodeURIComponent(handle));
      if (!data || !data.handle) {
        notFound();
        return;
      }
      profile = data;
      render(data);
    } catch (err) {
      if (err && (err.status === 404 || /not_found|not found/i.test(err.message || ""))) {
        notFound();
        return;
      }
      rootEl.innerHTML = S.emptyState(
        "alert",
        "Dossier unavailable",
        err && err.message ? err.message : "The API did not respond. Check the uplink and try again.",
        '<button class="btn btn-sm" type="button" data-pf-retry>Retry</button>'
      );
      S.icons(rootEl);
      const retry = rootEl.querySelector("[data-pf-retry]");
      if (retry) retry.addEventListener("click", boot);
    }
  }

  wire();
  boot();
})();
