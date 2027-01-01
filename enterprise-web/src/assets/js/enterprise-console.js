/* ==========================================================================
   Skeler Enterprise — enterprise-console.js
   Landing view of the organization app. Reads the allotted organizations and
   routes the account to the university or corporate console, asks which one
   when both apply, or explains the next step when nothing is allotted yet.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const root = document.querySelector("[data-ent-console]");
  if (!root) return;

  const session = S.mountEnterpriseChrome("console");
  if (!session) return;

  const SKELETON = '<div class="card"><div class="skel" style="height:220px"></div></div>';

  function isStaff(org) {
    const role = org && org.role;
    return role === "admin" || role === "teacher" || role === "platform";
  }

  function kindOf(org) {
    return org && org.kind === "company" ? "company" : "university";
  }

  function meta(kind) {
    if (kind === "company") {
      return {
        title: "Corporate console",
        blurb: "Employee batches, rosters, assigned labs and validated progress.",
        icon: "building",
        href: "/corporate",
        orgsLabel: "Companies",
        membersLabel: "Employees",
        open: "Open corporate console",
      };
    }
    return {
      title: "University console",
      blurb: "Student batches, rosters, assigned labs and validated progress.",
      icon: "cap",
      href: "/university",
      orgsLabel: "Universities",
      membersLabel: "Students",
      open: "Open university console",
    };
  }

  function summarize(orgs, kind) {
    const totals = { orgs: 0, batches: 0, members: 0 };
    orgs.forEach(function (org) {
      if (kindOf(org) !== kind) return;
      totals.orgs += 1;
      totals.batches += Number(org.batches) || 0;
      totals.members += Number(org.members) || 0;
    });
    return totals;
  }

  function kindsOf(orgs) {
    const kinds = [];
    orgs.forEach(function (org) {
      const kind = kindOf(org);
      if (kinds.indexOf(kind) === -1) kinds.push(kind);
    });
    return kinds;
  }

  function cardHTML(kind, orgs) {
    const info = meta(kind);
    const totals = summarize(orgs, kind);
    return (
      '<a class="ent-kind-card" href="' + info.href + '">' +
        '<div class="ent-kind-head">' +
          '<span class="ent-kind-icon">' + S.icon(info.icon) + "</span>" +
          '<span class="ent-kind-copy">' +
            "<h2>" + info.title + "</h2>" +
            "<p>" + info.blurb + "</p>" +
          "</span>" +
        "</div>" +
        '<dl class="ent-kind-stats">' +
          "<div><dt>" + info.orgsLabel + "</dt><dd>" + S.formatCount(totals.orgs) + "</dd></div>" +
          "<div><dt>Batches</dt><dd>" + S.formatCount(totals.batches) + "</dd></div>" +
          "<div><dt>" + info.membersLabel + "</dt><dd>" + S.formatCount(totals.members) + "</dd></div>" +
        "</dl>" +
        '<span class="ent-kind-go">' + info.open + " " + S.icon("arrowRight") + "</span>" +
      "</a>"
    );
  }

  function headHTML(title, copy) {
    return (
      '<div class="ent-console-head">' +
        '<span class="eyebrow">Organization console</span>' +
        "<h1>" + title + "</h1>" +
        "<p>" + copy + "</p>" +
      "</div>"
    );
  }

  function gateHTML() {
    return (
      '<div class="ent-gate">' +
        '<div class="ent-gate-card">' +
          '<span class="ent-gate-icon">' + S.icon("shield") + "</span>" +
          "<h2>No organization access yet</h2>" +
          "<p>This account isn't attached to a university or company. If an admin has already " +
          "added you, sign in with your organization email. If you have a batch join code, " +
          "redeem it in Skeler Labs and the workspace will appear here.</p>" +
          '<div class="ent-gate-actions">' +
            '<a class="btn btn-primary" href="' + S.mainAppURL("/") + '">Open Skeler Labs ' + S.icon("external") + "</a>" +
            '<button class="btn" type="button" data-ent-signout>Sign out</button>' +
          "</div>" +
        "</div>" +
      "</div>"
    );
  }

  function errorHTML(message) {
    return (
      '<div class="ent-gate">' +
        '<div class="ent-gate-card">' +
          '<span class="ent-gate-icon">' + S.icon("alert") + "</span>" +
          "<h2>Couldn't load your organizations</h2>" +
          "<p>" + S.escape(message || "The console could not reach Skeler Labs. Try again in a moment.") + "</p>" +
          '<div class="ent-gate-actions">' +
            '<button class="btn btn-primary" type="button" data-ent-retry>Try again</button>' +
            '<a class="btn" href="' + S.mainAppURL("/") + '">Open Skeler Labs ' + S.icon("external") + "</a>" +
          "</div>" +
        "</div>" +
      "</div>"
    );
  }

  function paint(html) {
    root.innerHTML = html;
    S.icons(root);
  }

  async function load() {
    paint(SKELETON);
    let data;
    try {
      data = await S.api("/api/classes/orgs", { skipAuthRedirect: false });
    } catch (err) {
      if (err.status === 401) return; // core.js is already redirecting to sign-in
      paint(errorHTML(err.status === 429
        ? "Too many requests. Wait a moment and try again."
        : err.message));
      return;
    }

    const orgs = Array.isArray(data && data.orgs) ? data.orgs : [];
    const staff = orgs.filter(isStaff);
    const pool = staff.length ? staff : orgs;
    const kinds = kindsOf(pool);

    if (kinds.length === 1) {
      window.location.replace(kinds[0] === "company" ? "/corporate" : "/university");
      return;
    }

    if (kinds.length > 1) {
      const managing = staff.length > 0;
      paint(
        headHTML(
          managing ? "Choose a program to manage" : "Choose your program",
          managing
            ? "This account manages organizations in both programs. Pick one to open its workspace."
            : "This account belongs to organizations in both programs. Pick one to open your workspace."
        ) +
        '<div class="ent-kind-grid">' +
          kinds.map(function (kind) { return cardHTML(kind, pool); }).join("") +
        "</div>"
      );
      return;
    }

    paint(gateHTML());
  }

  root.addEventListener("click", function (event) {
    const retry = event.target.closest ? event.target.closest("[data-ent-retry]") : null;
    if (retry) load();
  });

  load();
})();
