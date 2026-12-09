/* ==========================================================================
   Skeler Labs — leaderboard.js
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("leaderboard");

  const boardEl = document.querySelector("[data-board]");
  const dossierEl = document.querySelector("[data-dossier]");
  const solvesEl = document.querySelector("[data-solves]");
  const solvedCountEl = document.querySelector("[data-solved-count]");
  let lastProfile = null;

  function profileHref(handle) {
    return "/u/" + encodeURIComponent(handle || "");
  }

  function rowHTML(row) {
    return (
      '<div class="lb-row' + (row.you ? " you" : "") + '">' +
        '<span class="lb-rank">' + String(row.rank).padStart(2, "0") + "</span>" +
        '<span class="lb-handle">' + S.avatar(row.handle, "xs") +
          '<strong><a class="lb-handle-link" href="' + S.escape(profileHref(row.handle)) + '">' +
            S.escape(row.handle) + "</a></strong>" +
          (row.country ? '<span class="country">' + S.escape(row.country) + "</span>" : "") +
          (row.you ? '<span class="lb-you-label">YOU</span>' : "") +
        "</span>" +
        '<span class="lb-xp">' +
          (row.rankLabel
            ? '<span class="lb-tier">' +
                (row.rankIcon
                  ? '<img class="lb-tier-icon" src="' + S.escape(row.rankIcon) +
                    '" alt="" loading="lazy" decoding="async">'
                  : "") +
                S.escape(row.rankLabel) + "</span>"
            : "") +
          S.formatCount(row.xp) + " XP</span>" +
      "</div>"
    );
  }

  function renderBoard(lb) {
    if (!lb || !lb.leaders || !lb.leaders.length) {
      boardEl.innerHTML = '<p class="muted" style="font-size:12px">No ranked operators yet.</p>';
      return;
    }
    let rows = lb.leaders.map(rowHTML).join("");
    if (lb.you && !lb.leaders.some(function (row) { return row.you; })) {
      rows += rowHTML({
        rank: lb.you.rank, handle: lb.you.handle, xp: lb.you.xp,
        rankLabel: lb.you.rankLabel, rankIcon: lb.you.rankIcon, you: true,
      });
    }
    boardEl.innerHTML = rows;
    S.icons(boardEl);
  }

  function renderDossier(p) {
    lastProfile = p;
    const clearance = S.percent(p.solves, S.state.stats ? S.state.stats.total : 0);
    dossierEl.innerHTML =
      S.rankInsignia(p, "skull", "sigil") +
      '<div class="rank-level">Level <strong>' + p.level + "</strong></div>" +
      '<div class="cycle-rank" style="margin-top:0">' + S.escape(S.rankLabel(p).toUpperCase()) + "</div>" +
      '<div class="progress-block">' +
        '<div class="progress-label"><span>Next level</span>' +
          '<span class="tag">' + S.formatCount(p.xpIntoLevel) + " / " + S.formatCount(p.xpForNext) + " XP</span></div>" +
        '<div class="bar"><i style="width:' + S.percent(p.xpIntoLevel, p.xpForNext) + '%"></i></div>' +
      "</div>" +
      '<div class="mini-grid">' +
        '<div class="mini-stat"><strong>' + S.formatCount(p.xp) + "</strong><span>Total XP</span></div>" +
        '<div class="mini-stat"><strong>' + p.solves + "</strong><span>Solves</span></div>" +
        '<div class="mini-stat"><strong>' + clearance + "%</strong><span>Clearance</span></div>" +
        '<div class="mini-stat"><strong>' + p.streakWeeks + "</strong><span>Week streak</span></div>" +
      "</div>" +
      '<div class="access-rows" style="margin-top:4px;width:100%">' +
        '<div class="access-row"><span>Handle</span><strong><a class="mono" href="' +
          S.escape(profileHref(p.handle)) + '">@' + S.escape(p.handle) + "</a></strong></div>" +
        '<div class="access-row"><span>Email</span><strong>' + S.escape(S.currentUser() ? S.currentUser().email : "—") + "</strong></div>" +
      "</div>" +
      '<div class="head-actions" style="width:100%;margin-top:2px">' +
        '<a class="btn btn-sm" href="account.html">Account settings</a>' +
        '<button class="btn btn-sm btn-primary" type="button" data-share-profile>' +
          S.icon("share") + "Share profile</button>" +
      "</div>" +
      '<p class="form-hint" style="text-align:left;margin-top:2px">' +
        "XP, solves and streaks belong to this account and follow you to any device. Sessions last 30 days and can be revoked from account settings." +
      "</p>";

    S.icons(dossierEl);
  }

  function renderSolves(p) {
    const solved = p.solvedLabs || [];
    if (solvedCountEl) solvedCountEl.textContent = String(p.solves);
    if (!solved.length) {
      solvesEl.innerHTML = S.emptyState("flag", "No solves recorded",
        "Clear a hosted or download lab, or crack the demo challenge flag to start your dossier.",
        '<a class="btn btn-primary" href="labs.html">Open the catalog</a>');
      S.icons(solvesEl);
      return;
    }

    solvesEl.innerHTML =
      '<div class="table-wrap"><table class="lab-table">' +
        "<thead><tr><th>Operation</th><th>Delivery</th><th>XP</th><th>Solved</th><th></th></tr></thead>" +
        "<tbody>" + solved.map(function (item) {
          const type = S.typeMeta(item.labType);
          const art = item.thumbnail
            ? '<span class="thumb is-img" style="' + S.thumbStyle(item.thumbnail) + '"></span>'
            : '<span class="thumb ' + type.tone + '">' + S.icon(type.glyph) + "</span>";
          return (
            "<tr>" +
              '<td><a class="row-lab" href="' + S.labHref(item) + '">' +
                art +
                "<span><strong>" + S.escape(item.title) + "</strong>" +
                  "<span>" + S.escape(item.slug) + "</span></span>" +
              "</a></td>" +
              '<td><span class="chip">' + S.icon(type.icon) + S.escape(type.label) + "</span></td>" +
              '<td><span class="pts' + (item.points ? "" : " zero") + '">' + (item.points ? item.points + " XP" : "—") + "</span></td>" +
              '<td class="mono">' + S.escape(S.shortDate(item.solvedAt)) + ' · <span class="muted">' + S.escape(S.timeAgo(item.solvedAt)) + "</span></td>" +
              '<td><a class="table-action" href="' + S.labHref(item) + '">Open' + S.icon("chevronRight") + "</a></td>" +
            "</tr>"
          );
        }).join("") + "</tbody>" +
      "</table></div>";
    S.icons(solvesEl);
  }

  dossierEl.addEventListener("click", function (event) {
    if (event.target.closest("[data-share-profile]") && lastProfile) {
      S.shareProfile(lastProfile);
    }
  });

  async function init() {
    boardEl.innerHTML = '<div class="skel" style="height:300px;border:0;background:transparent"></div>';
    dossierEl.innerHTML = '<div class="skel" style="height:340px"></div>';
    solvesEl.innerHTML = '<div class="skel" style="height:160px"></div>';

    const results = await Promise.allSettled([
      S.api("/api/leaderboard"),
      S.api("/api/profile"),
      S.api("/api/stats"),
    ]);

    if (results[2].status === "fulfilled") S.state.stats = results[2].value;

    if (results[0].status === "fulfilled") {
      renderBoard(results[0].value);
    } else {
      boardEl.innerHTML = '<p class="muted" style="font-size:12px">Leaderboard unavailable. Check the uplink.</p>';
    }

    if (results[1].status === "fulfilled") {
      renderDossier(results[1].value);
      renderSolves(results[1].value);
    } else {
      dossierEl.innerHTML = S.emptyState("server", "Dossier unavailable",
        results[1].reason && results[1].reason.message ? results[1].reason.message : "The API did not respond.", "");
      solvesEl.innerHTML = "";
    }
  }

  init();
})();
