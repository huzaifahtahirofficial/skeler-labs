/* ==========================================================================
   Skeler Labs — university-launcher.js
   Workspace launcher shared by the University and Corporate tabs: batches,
   content library, workspace leaderboard, lab catalog, staff and reporting.
   Without a matching workspace it shows that program's public rankings and
   the seat request form. Every number is validated solves.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const pageEl = document.getElementById("page");
  const LAUNCHER_KIND = pageEl && pageEl.getAttribute("data-wsl-kind") === "company" ? "company" : "university";
  const LAUNCHER_NAV = LAUNCHER_KIND === "company" ? "corporate-launcher" : "university-launcher";
  const LAUNCHER_LABEL = LAUNCHER_KIND === "company" ? "Corporate" : "University";
  const ORG_WORD = LAUNCHER_KIND === "company" ? "company" : "university";
  const ORG_WORD_CAP = LAUNCHER_KIND === "company" ? "Company" : "University";
  S.mountShell(LAUNCHER_NAV, { public: true });

  const root = document.querySelector("[data-wsl-root]");
  if (!root) return;

  const CATEGORIES = ["Web", "Network", "Linux", "Windows", "Advance Labs", "Enterprise Environments"];
  const DIFFS = [
    ["", "All difficulties"],
    ["easy", "Easy"],
    ["medium", "Medium"],
    ["hard", "Hard"],
  ];
  const STAFF_VIEWS = ["overview", "spaces", "library", "leaderboard", "explore", "rankings", "manage", "reporting"];
  const BASE_VIEWS = ["overview", "spaces", "library", "leaderboard", "explore", "rankings"];
  const SPACE_TABS = ["overview", "students", "labs", "leaderboard", "activity", "settings"];

  const state = {
    dash: null,
    dashLoading: true,
    dashError: "",
    boards: null,
    boardsLoading: false,
    boardsError: "",
    rankQuery: "",
    board: null,
    boardLoading: false,
    boardError: "",
    view: "overview",
    spaceId: "",
    viewTab: "",
    detail: null,
    detailLoading: false,
    detailError: "",
    detailTab: "overview",
    details: {},
    detailTried: {},
    detailsLoading: false,
    detailsError: "",
    catalog: null,
    catalogLoading: false,
    catalogError: "",
    exploreQuery: "",
    exploreDifficulty: "",
    exploreCategory: "",
    accounts: [],
    accountsFor: "",
    accountsQuery: "",
    accountsLoading: false,
    accountError: "",
    focusAccounts: false,
    labFilter: "",
    lastRouteKey: "",
  };

  /* ---------------------------------------------------------------- helpers */

  function parseHash() {
    const raw = String(window.location.hash || "").replace(/^#\/?/, "").split("?")[0];
    const parts = raw.split("/").filter(Boolean);
    const view = parts[0] || "overview";
    if (view === "space") {
      const id = String(parts[1] || "").toLowerCase();
      const tab = parts[2] || "";
      return {
        view: "space",
        id: /^[0-9a-f-]{36}$/.test(id) ? id : "",
        tab: SPACE_TABS.indexOf(tab) !== -1 ? tab : "overview",
      };
    }
    if (STAFF_VIEWS.indexOf(view) !== -1 || BASE_VIEWS.indexOf(view) !== -1) {
      return { view: view, id: "", tab: "" };
    }
    return { view: "overview", id: "", tab: "" };
  }

  function text(value) {
    return S.escape(value === undefined || value === null ? "" : value);
  }

  function num(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function clampPercent(value) {
    const parsed = Math.round(num(value));
    return Math.max(0, Math.min(100, parsed));
  }

  function ordinal(value) {
    const n = Math.max(1, Math.round(num(value)));
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return n + "th";
    const mod10 = n % 10;
    if (mod10 === 1) return n + "st";
    if (mod10 === 2) return n + "nd";
    if (mod10 === 3) return n + "rd";
    return n + "th";
  }

  function roleLabel(role) {
    if (role === "admin") return LAUNCHER_KIND === "company" ? "Company admin" : "University admin";
    if (role === "platform") return "Platform admin";
    if (role === "teacher") return "Teacher";
    return "Student";
  }

  function viaLabel(via) {
    if (via === "domain") return "Auto-rostered";
    return via === "code" ? "Join code" : "Roster";
  }

  function showMsg(el, kind, message) {
    if (!el) return;
    el.className = "form-msg " + kind + " show";
    el.textContent = message;
  }

  function clearMsg(el) {
    if (!el) return;
    el.className = "form-msg";
    el.textContent = "";
  }

  function setBusy(btn, busy, label) {
    if (!btn) return;
    btn.disabled = Boolean(busy);
    if (label) btn.textContent = label;
  }

  function guard(btn, fn) {
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    Promise.resolve()
      .then(fn)
      .catch(function (err) {
        S.toast((err && err.message) || "The action could not be completed.", "bad");
      })
      .then(function () {
        if (btn && btn.isConnected) btn.disabled = false;
      });
  }

  function progressBar(value) {
    return '<span class="bar slim"><i style="width:' + clampPercent(value) + '%"></i></span>';
  }

  function stateBadge(active) {
    return (
      '<span class="cls-state' + (active ? " is-on" : " is-off") + '">' +
        '<span class="dot' + (active ? " ok" : " bad") + '"></span>' +
        (active ? "Active" : "Paused") +
      "</span>"
    );
  }

  function statsStrip(items) {
    return (
      '<div class="cls-stats">' +
      items.map(function (item) {
        return (
          '<div class="cls-stat">' +
            "<span>" + text(item.label) + "</span>" +
            "<strong>" + text(item.value) + "</strong>" +
            (item.hint ? "<em>" + text(item.hint) + "</em>" : "") +
          "</div>"
        );
      }).join("") +
      "</div>"
    );
  }

  function emptyBlock(iconName, title, body, action) {
    return (
      '<div class="cls-empty">' +
        S.icon(iconName) +
        "<strong>" + text(title) + "</strong>" +
        "<span>" + text(body) + "</span>" +
        (action || "") +
      "</div>"
    );
  }

  function secHead(eyebrow, title, count, sub, actions) {
    return (
      '<div class="wsl-sec-head">' +
        "<div>" +
          '<div class="eyebrow">' + text(eyebrow) + "</div>" +
          "<h2>" + text(title) +
            (count === "" || count === null || count === undefined
              ? ""
              : ' <span class="count">' + text(count) + "</span>") +
          "</h2>" +
          (sub ? '<p class="cls-sub">' + text(sub) + "</p>" : "") +
        "</div>" +
        (actions ? '<div class="cls-panel-actions">' + actions + "</div>" : "") +
      "</div>"
    );
  }

  function errorCard(title, body, retryAct, retryLabel) {
    return (
      '<div class="card cls-error">' +
        S.icon("alert") +
        "<strong>" + text(title) + "</strong>" +
        "<span>" + text(body) + "</span>" +
        '<button class="btn btn-sm btn-primary" type="button" data-act="' + text(retryAct || "retry-dash") + '">' +
          text(retryLabel || "Try again") +
        "</button>" +
      "</div>"
    );
  }

  function skeletonCard(height) {
    return '<div class="card"><div class="skel" style="height:' + (height || 240) + 'px"></div></div>';
  }

  /* ------------------------------------------------------------------ model */

  function mode() {
    const dash = state.dash || {};
    if (dash.staff) return "staff";
    if (dash.platformAdmin) return "platform";
    return "student";
  }

  function isStaff() {
    return mode() !== "student";
  }

  function canCreateSpace() {
    return Boolean(state.dash && state.dash.staff);
  }

  function workspaceKind() {
    const dash = state.dash || {};
    return (dash.organization && dash.organization.kind) || (dash.staff && dash.staff.orgKind) || "";
  }

  function hasWorkspace() {
    const dash = state.dash || {};
    const kind = workspaceKind();
    if (!kind) return Boolean(dash.platformAdmin) || (dash.enrolled || []).length > 0;
    return kind === LAUNCHER_KIND;
  }

  function orgName() {
    const dash = state.dash || {};
    if (dash.organization && dash.organization.name) return dash.organization.name;
    if (dash.staff && dash.staff.orgName) return dash.staff.orgName;
    const enrolled = dash.enrolled || [];
    if (enrolled.length && enrolled[0].orgName) return enrolled[0].orgName;
    return "No " + ORG_WORD + " workspace yet";
  }

  function orgKindLabel() {
    const dash = state.dash || {};
    const kind = (dash.organization && dash.organization.kind) || (dash.staff && dash.staff.orgKind) || "";
    return kind === "company" ? "Company workspace" : "University workspace";
  }

  function myRoleLabel() {
    const dash = state.dash || {};
    if (dash.staff) return roleLabel(dash.staff.role);
    if (dash.platformAdmin) return "Platform admin";
    return "Student";
  }

  function spaces() {
    const dash = state.dash || {};
    return isStaff() ? (dash.teaching || []) : (dash.enrolled || []);
  }

  function studentSpace() {
    const list = (state.dash && state.dash.enrolled) || [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === state.spaceId) return list[i];
    }
    return null;
  }

  function staffTotals(list) {
    let members = 0;
    let labs = 0;
    let solved = 0;
    let possible = 0;
    list.forEach(function (c) {
      members += num(c.memberCount);
      labs += num(c.labCount);
      solved += num(c.solvedCount);
      possible += num(c.possibleCount);
    });
    return {
      members: members,
      labs: labs,
      solved: solved,
      possible: possible,
      overall: possible > 0 ? Math.round((solved * 100) / possible) : 0,
    };
  }

  function studentTotals(list) {
    let labs = 0;
    let solved = 0;
    list.forEach(function (c) {
      labs += num(c.labCount);
      solved += num(c.solvedCount);
    });
    return {
      labs: labs,
      solved: solved,
      overall: labs > 0 ? Math.round((solved * 100) / labs) : 0,
    };
  }

  /* -------------------------------------------------------------- board bits */

  function meRow() {
    const board = state.board;
    if (!board || !board.rows) return null;
    for (let i = 0; i < board.rows.length; i++) {
      if (board.rows[i].isMe) return board.rows[i];
    }
    return null;
  }

  function boardScopeShort(board) {
    const scope = (board && board.scope) || "";
    if (scope === "org") return "All batches";
    if (scope === "classes") return "Your batches";
    if (scope === "platform") return "Platform-wide";
    if (scope === "enrolled") return "Enrolled batches";
    return "No batches";
  }

  function boardScopeText(board) {
    const scope = (board && board.scope) || "";
    if (scope === "org") return "All batches in " + (board.orgName || orgName());
    if (scope === "classes") return "Your batches";
    if (scope === "platform") return "All platform batches";
    if (scope === "enrolled") return "Your enrolled batches";
    return "No batches joined";
  }

  function rankChipHTML() {
    if (state.boardLoading && !state.board) {
      return '<span class="wsl-rank-chip is-pending">Loading rank…</span>';
    }
    if (state.boardError && !state.board) {
      return '<button class="wsl-rank-chip is-muted" type="button" data-act="retry-board"><strong>Rank unavailable</strong></button>';
    }
    const row = meRow();
    if (!row) {
      return (
        '<a class="wsl-rank-chip is-muted" href="#/leaderboard">' +
          '<span class="wsl-rank-pos">—</span><strong>Not ranked yet</strong>' +
        "</a>"
      );
    }
    return (
      '<a class="wsl-rank-chip" href="#/leaderboard" title="Your workspace rank">' +
        '<span class="wsl-rank-pos">' + text(ordinal(row.rank)) + "</span>" +
        "<strong>@" + text(row.handle) + "</strong>" +
        '<span class="wsl-rank-pts">' + S.formatCount(row.points) + " pts</span>" +
      "</a>"
    );
  }

  /* ------------------------------------------------------------- shell parts */

  function viewTitle() {
    switch (state.view) {
      case "spaces":
        return "Batches";
      case "space":
        if (isStaff()) {
          return (state.detail && state.detail.class && state.detail.class.name) || "Batch";
        }
        return (studentSpace() && studentSpace().name) || "Batch";
      case "library":
        return "Content library";
      case "leaderboard":
        return "Leaderboard";
      case "explore":
        return "Explore";
      case "rankings":
        return LAUNCHER_LABEL + " rankings";
      case "manage":
        return "Manage";
      case "reporting":
        return "Reporting";
      default:
        return "Overview";
    }
  }

  function railHTML() {
    const workspace = hasWorkspace();
    const list = workspace ? spaces() : [];
    const staffMode = workspace && isStaff();
    const signedIn = Boolean(S.session());
    const currentView = workspace ? state.view : "rankings";
    const activeKey = currentView === "space" ? "spaces" : currentView;
    let navDefs;
    if (workspace) {
      navDefs = [
        { key: "overview", icon: "grid", label: "Overview" },
        { key: "spaces", icon: "layers", label: "Batches", tag: "new" },
        { key: "library", icon: "book", label: "Content library", tag: "new" },
        { key: "leaderboard", icon: "trophy", label: "Leaderboard" },
        { key: "explore", icon: "target", label: "Explore" },
        { key: "rankings", icon: "globe", label: LAUNCHER_LABEL + " rankings" },
      ];
      if (staffMode) {
        navDefs.push({ key: "manage", icon: "shield", label: "Manage" });
        navDefs.push({ key: "reporting", icon: "activity", label: "Reporting" });
      }
    } else {
      navDefs = [{ key: "rankings", icon: "globe", label: LAUNCHER_LABEL + " rankings" }];
    }
    const nav = navDefs.map(function (item) {
      const on = activeKey === item.key;
      return (
        '<a class="wsl-nav-item' + (on ? " is-on" : "") + '" data-wsl-nav="' + text(item.key) +
          '" href="#/' + text(item.key) + '"' + (on ? ' aria-current="page"' : "") + ">" +
          S.icon(item.icon) +
          "<span>" + text(item.label) + "</span>" +
          (item.tag ? '<em class="wsl-new">' + text(item.tag) + "</em>" : "") +
        "</a>"
      );
    }).join("");

    let spaceItems = "";
    if (list.length) {
      spaceItems = list.map(function (c) {
        const on = state.view === "space" && state.spaceId === c.id;
        const badge = staffMode
          ? S.formatCount(c.memberCount)
          : clampPercent(c.completion) + "%";
        return (
          '<a class="wsl-space-item' + (on ? " is-on" : "") + '" data-wsl-space="' + text(c.id) +
            '" href="#/space/' + text(c.id) + '"' + (on ? ' aria-current="page"' : "") + ' title="' + text(c.name) + '">' +
            '<span class="wsl-space-dot"></span>' +
            '<span class="wsl-space-name">' + text(c.name) + "</span>" +
            '<span class="wsl-space-n">' + text(badge) + "</span>" +
          "</a>"
        );
      }).join("");
    } else if (workspace) {
      spaceItems = '<span class="wsl-rail-empty">' + (staffMode ? "No batches yet" : "No batches joined") + "</span>";
    }

    let railAction = "";
    if (workspace && staffMode && canCreateSpace()) {
      railAction =
        '<button class="wsl-rail-btn" type="button" data-act="new-space">' +
          '<span aria-hidden="true">+</span> New batch' +
        "</button>";
    } else if (!staffMode && signedIn) {
      railAction =
        '<button class="wsl-rail-btn" type="button" data-act="join-space">' +
          '<span aria-hidden="true">+</span> Join with code' +
        "</button>";
    }

    const spaceGroup = workspace
      ? '<div class="wsl-group">' +
          '<span class="wsl-nav-label">Batches <b>' + list.length + "</b></span>" +
          '<div class="wsl-spaces">' + spaceItems + "</div>" +
          railAction +
        "</div>"
      : "";

    const foot = workspace
      ? '<a class="wsl-rail-link" href="/classes">' + S.icon("layers") + "<span>All batches</span></a>" +
        '<a class="wsl-rail-link" href="/leaderboard">' + S.icon("trophy") + "<span>Global leaderboard</span></a>" +
        '<a class="wsl-rail-link" href="/universities">' + S.icon("globe") + "<span>Public rankings</span></a>"
      : '<a class="wsl-rail-link" href="/leaderboard">' + S.icon("trophy") + "<span>Global leaderboard</span></a>" +
        '<a class="wsl-rail-link" href="/labs">' + S.icon("layers") + "<span>Browse labs</span></a>";

    return (
      '<aside class="wsl-rail" aria-label="' + text(LAUNCHER_LABEL) + '">' +
        '<div class="wsl-org">' +
          '<span class="wsl-org-mark">' + S.icon(LAUNCHER_KIND === "company" ? "building" : "cap") + "</span>" +
          '<span class="wsl-org-text">' +
            "<strong>" + text(LAUNCHER_LABEL) + "</strong>" +
            "<span>" + text(workspace ? orgName() + " · " + myRoleLabel() : "Seat program") + "</span>" +
          "</span>" +
        "</div>" +
        '<nav class="wsl-nav" aria-label="' + text(LAUNCHER_LABEL) + ' views">' +
          '<span class="wsl-nav-label">' + (workspace ? "Workspace" : "Public") + "</span>" +
          nav +
        "</nav>" +
        spaceGroup +
        '<div class="wsl-rail-foot">' + foot + "</div>" +
      "</aside>"
    );
  }

  function topBarHTML() {
    const workspace = hasWorkspace();
    return (
      '<header class="wsl-top">' +
        '<div class="wsl-top-title">' +
          '<div class="eyebrow">' + text(LAUNCHER_LABEL) + ' <span class="slash">/</span> ' +
            text(workspace ? orgName() : "Public board") + "</div>" +
          "<h1>" + text(viewTitle()) + "</h1>" +
        "</div>" +
        (workspace ? '<div class="wsl-top-right">' + rankChipHTML() + "</div>" : "") +
      "</header>"
    );
  }

  /* ----------------------------------------------------------------- render */

  function render() {
    if (state.dashLoading && !state.dash) {
      root.innerHTML = skeletonCard(260);
      return;
    }
    if (state.dashError && !state.dash) {
      root.innerHTML = errorCard("Workspace could not load", state.dashError, "retry-dash");
      S.icons(root);
      return;
    }
    const workspace = hasWorkspace();
    const view = workspace ? state.view : "rankings";
    let main = "";
    switch (view) {
      case "spaces":
        main = viewSpaces();
        break;
      case "space":
        main = viewSpace();
        break;
      case "library":
        main = viewLibrary();
        break;
      case "leaderboard":
        main = viewLeaderboard();
        break;
      case "explore":
        main = viewExplore();
        break;
      case "rankings":
        main = viewRankings();
        break;
      case "manage":
        main = isStaff() ? viewManage() : viewOverview();
        break;
      case "reporting":
        main = isStaff() ? viewReporting() : viewOverview();
        break;
      default:
        main = viewOverview();
    }
    root.innerHTML =
      '<div class="wsl-shell">' +
        railHTML() +
        '<section class="wsl-main" aria-live="polite">' +
          topBarHTML() +
          main +
        "</section>" +
      "</div>";
    S.icons(root);
    if (state.focusAccounts) {
      state.focusAccounts = false;
      const input = root.querySelector("[data-account-input]");
      if (input) {
        input.focus();
        try {
          input.setSelectionRange(input.value.length, input.value.length);
        } catch (err) {
          /* search inputs do not always support selection ranges */
        }
      }
    }
    syncLoads();
  }

  function needsCatalog() {
    if (!hasWorkspace()) return false;
    return state.view === "explore" || (state.view === "space" && isStaff() && state.detailTab === "labs");
  }

  function needsDetails() {
    return hasWorkspace() && isStaff() && (state.view === "library" || state.view === "reporting");
  }

  function syncLoads() {
    if (!state.dash) return;
    if (!hasWorkspace()) {
      if (!state.boards && !state.boardsLoading && !state.boardsError) loadBoards();
      return;
    }
    if (needsCatalog() && !state.catalog && !state.catalogLoading && !state.catalogError) {
      ensureCatalog();
    }
    if (needsDetails()) ensureDetails();
    if (state.view === "leaderboard" && !state.board && !state.boardLoading && !state.boardError) {
      loadLeaderboard();
    }
    if (state.view === "rankings" && !state.boards && !state.boardsLoading && !state.boardsError) {
      loadBoards();
    }
  }

  /* --------------------------------------------------------------- overview */

  function viewOverview() {
    const dash = state.dash || {};
    const staffMode = isStaff();
    const list = staffMode ? (dash.teaching || []) : (dash.enrolled || []);
    const stats = staffMode
      ? (function () {
          const t = staffTotals(list);
          return [
            { label: "Batches", value: S.formatCount(list.length) },
            { label: "Members", value: S.formatCount(t.members) },
            { label: "Assigned labs", value: S.formatCount(t.labs), hint: "Across batches" },
            {
              label: "Validated solves",
              value: S.formatCount(t.solved) + " / " + S.formatCount(t.possible),
              hint: t.overall + "% completion",
            },
          ];
        })()
      : (function () {
          const t = studentTotals(list);
          return [
            { label: "Batches", value: S.formatCount(list.length) },
            { label: "Labs assigned", value: S.formatCount(t.labs) },
            { label: "Solved", value: S.formatCount(t.solved) },
            { label: "Progress", value: t.overall + "%", hint: "Of assigned labs" },
          ];
        })();

    let desc;
    if (!staffMode) {
      desc = "Your joined batches, with progress validated automatically from solved labs.";
    } else if (dash.staff && dash.staff.role === "admin") {
      desc = "Every batch, roster and solve in your organization, validated automatically from solved labs.";
    } else if (dash.platformAdmin && !dash.staff) {
      desc = "Every batch on the platform, validated automatically from solved labs.";
    } else {
      desc = "Your batches, rosters and solves, validated automatically from solved labs.";
    }

    let actions = "";
    if (staffMode) {
      actions =
        (canCreateSpace()
          ? '<button class="btn btn-primary" type="button" data-act="new-space">' +
              S.icon("userPlus") + "New batch</button>"
          : "") +
        '<a class="btn" href="#/spaces">Open batches</a>';
    } else {
      actions =
        '<button class="btn btn-primary" type="button" data-act="join-space">' +
          S.icon("key") + "Join with code</button>" +
        '<a class="btn" href="#/explore">Explore labs</a>';
    }

    const hero =
      '<section class="card cls-panel wsl-hero">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">' + text(orgKindLabel()) + ' <span class="slash">/</span> ' + text(myRoleLabel()) + "</div>" +
            "<h2>" + text(orgName()) + "</h2>" +
            '<p class="cls-sub">' + text(desc) + "</p>" +
            '<div class="wsl-hero-actions">' + actions + "</div>" +
          "</div>" +
        "</div>" +
        statsStrip(stats) +
      "</section>";

    return (
      '<div class="wsl-stack">' +
        hero +
        '<div class="wsl-cols">' +
          overviewSpacesPanel(list, staffMode) +
          overviewLeaderboardPanel() +
        "</div>" +
      "</div>"
    );
  }

  function overviewSpacesPanel(list, staffMode) {
    let rows;
    if (!list.length) {
      rows =
        '<div class="wsl-list"><div class="wsl-mini-empty">' +
          (staffMode
            ? "No batches yet. Create a batch, assign labs and share the join code with the cohort."
            : "No batches joined yet. Enter the join code your teacher shared to join a batch.") +
        "</div></div>";
    } else {
      rows = '<div class="wsl-list">' + list.slice(0, 6).map(function (c) {
        const on = state.view === "space" && state.spaceId === c.id;
        const meta = staffMode
          ? [
              c.teacher ? "@" + c.teacher.handle : "Unassigned",
              S.formatCount(c.memberCount) + " " + S.plural(num(c.memberCount), "student", "students"),
              S.formatCount(c.labCount) + " " + S.plural(num(c.labCount), "lab", "labs"),
            ].join(" · ")
          : "Joined " + S.shortDate(c.joinedAt) + " · " + num(c.solvedCount) + "/" + num(c.labCount) + " solved";
        const completion = clampPercent(c.completion);
        return (
          '<a class="wsl-space-row' + (on ? " is-on" : "") + '" href="#/space/' + text(c.id) + '">' +
            '<span class="wsl-space-row-mark">' + S.icon(staffMode ? "layers" : "cap") + "</span>" +
            '<span class="wsl-space-row-main">' +
              "<strong>" + text(c.name) + "</strong>" +
              "<span>" + text(meta) + "</span>" +
            "</span>" +
            '<span class="wsl-space-row-progress">' + progressBar(completion) + "<b>" + completion + "%</b></span>" +
            '<span class="wsl-space-row-go">' + S.icon("chevronRight") + "</span>" +
          "</a>"
        );
      }).join("") + "</div>";
    }
    const extra = list.length > 6
      ? '<div class="wsl-mini-empty">' + (list.length - 6) + " more " + S.plural(list.length - 6, "batch", "batches") + " — open Batches.</div>"
      : "";
    return (
      '<section class="card wsl-panel">' +
        '<div class="card-head">' +
          "<h3>Batches <span>" + list.length + "</span></h3>" +
          '<a class="wsl-link" href="#/spaces">All batches ' + S.icon("arrowRight") + "</a>" +
        "</div>" +
        rows +
        extra +
      "</section>"
    );
  }

  function overviewLeaderboardPanel() {
    let body;
    if (state.boardLoading && !state.board) {
      body = '<div class="wsl-list"><div class="wsl-mini-empty">Loading standings…</div></div>';
    } else if (state.boardError && !state.board) {
      body =
        '<div class="wsl-list"><div class="wsl-mini-empty">Standings could not load. ' +
          '<button class="table-action" type="button" data-act="retry-board">' + S.icon("activity") + "Retry</button>" +
        "</div></div>";
    } else {
      const rows = (state.board && state.board.rows) || [];
      if (!rows.length) {
        body =
          '<div class="wsl-list"><div class="wsl-mini-empty">' +
            (isStaff()
              ? "No standings yet. Points appear the moment students solve assigned labs."
              : "No standings yet. Join a batch and solve assigned labs to appear on the board.") +
          "</div></div>";
      } else {
        body = '<div class="wsl-mini-lb">' + rows.slice(0, 5).map(function (r) {
          return (
            '<div class="wsl-mini-lb-row' + (r.isMe ? " is-me" : "") + '">' +
              '<span class="wsl-mini-rank">' + text(ordinal(r.rank)) + "</span>" +
              '<span class="wsl-mini-handle">@' + text(r.handle) +
                (r.isMe ? ' <span class="wsl-you">You</span>' : "") + "</span>" +
              '<span class="wsl-mini-pts">' + S.formatCount(r.points) + " pts</span>" +
            "</div>"
          );
        }).join("") + "</div>";
      }
    }
    return (
      '<section class="card wsl-panel">' +
        '<div class="card-head">' +
          "<h3>Leaderboard <span>" + ((state.board && state.board.total) || 0) + "</span></h3>" +
          '<a class="wsl-link" href="#/leaderboard">Full board ' + S.icon("arrowRight") + "</a>" +
        "</div>" +
        body +
      "</section>"
    );
  }

  /* ----------------------------------------------------------------- batches */

  function viewSpaces() {
    const staffMode = isStaff();
    const list = staffMode ? ((state.dash || {}).teaching || []) : ((state.dash || {}).enrolled || []);
    const head = secHead(
      "Workspace / Batches",
      "Batches",
      list.length,
      staffMode
        ? "A batch is a roster, a set of assigned labs and progress validated from real solves."
        : "Batches you joined with a join code. Each batch lists the labs your teacher assigned and your validated progress.",
      staffMode
        ? (canCreateSpace()
            ? '<button class="btn btn-primary" type="button" data-act="new-space">' +
                S.icon("userPlus") + "New batch</button>"
            : "")
        : '<button class="btn btn-primary" type="button" data-act="join-space">' +
            S.icon("key") + "Join with code</button>"
    );

    if (staffMode) {
      if (!list.length) {
        return (
          head +
          emptyBlock(
            "layers",
            "No batches yet",
            canCreateSpace()
              ? "Create a batch, assign the labs you expect students to solve and share the join code with the cohort."
              : "No batches have been created yet on the platform.",
            canCreateSpace()
              ? '<button class="btn btn-primary btn-sm" type="button" data-act="new-space">' +
                  S.icon("userPlus") + "Create batch</button>"
              : ""
          )
        );
      }
      return head + '<div class="cls-grid">' + list.map(spaceCard).join("") + "</div>";
    }

    const joinBar =
      '<div class="card cls-join">' +
        "<div>" +
          "<strong>Join with a code</strong>" +
          "<span>Signed in on a " + ORG_WORD + " email? Enter the code your teacher shared.</span>" +
        "</div>" +
        '<form class="cls-join-form" data-join-form novalidate>' +
          '<label class="search-input"><span data-icon="key"></span>' +
            '<input name="code" type="text" maxlength="12" placeholder="Join code" aria-label="Batch join code" autocomplete="off" required></label>' +
          '<button class="btn btn-primary" type="submit">Join batch</button>' +
        "</form>" +
        '<div class="form-msg" data-join-msg role="alert" aria-live="polite"></div>' +
      "</div>";
    if (!list.length) {
      return (
        head +
        joinBar +
        emptyBlock(
          "cap",
          "No batches joined",
          "Enter the join code from your teacher to join a " + ORG_WORD + " batch. Your progress validates automatically from solved labs."
        )
      );
    }
    return head + joinBar + '<div class="cls-enrolled">' + list.map(enrolledCard).join("") + "</div>";
  }

  function spaceCard(c) {
    const teacher = c.teacher ? "@" + c.teacher.handle : "Unassigned";
    const completion = clampPercent(c.completion);
    const last = c.lastActivityAt ? "Last solve " + S.timeAgo(c.lastActivityAt) : "No solves yet";
    return (
      '<article class="card cls-card">' +
        '<div class="cls-card-head">' +
          '<div class="cls-card-title">' +
            "<h3>" + text(c.name) + "</h3>" +
            '<span class="cls-orgline">' + text(c.orgName) + " · " + text(teacher) +
              (c.autoRoster ? " · Auto-rostered" : "") + "</span>" +
          "</div>" +
          stateBadge(c.isActive) +
        "</div>" +
        (c.description ? '<p class="cls-card-desc">' + text(c.description) + "</p>" : "") +
        '<div class="cls-card-stats">' +
          "<div><span>Students</span><strong>" + S.formatCount(c.memberCount) + "</strong></div>" +
          "<div><span>Labs</span><strong>" + S.formatCount(c.labCount) + "</strong></div>" +
          "<div><span>Validated</span><strong>" + S.formatCount(c.solvedCount) + "/" + S.formatCount(c.possibleCount) + "</strong></div>" +
          "<div><span>Active</span><strong>" + S.formatCount(c.activeStudents) + "</strong></div>" +
        "</div>" +
        '<div class="progress-block">' +
          '<div class="progress-label"><span>Batch completion</span><span class="tag">' + completion + "%</span></div>" +
          progressBar(completion) +
        "</div>" +
        '<div class="cls-card-foot">' +
          '<span class="cls-meta">' + text(last) + "</span>" +
          '<a class="btn btn-sm" href="#/space/' + text(c.id) + '">Open batch' + S.icon("arrowRight") + "</a>" +
        "</div>" +
      "</article>"
    );
  }

  function enrolledCard(c) {
    const completion = clampPercent(c.completion);
    const labs = c.labs || [];
    const labRows = labs.length
      ? '<div class="cls-lab-list">' +
          labs.map(function (lab) {
            return (
              '<div class="cls-lab-row' + (lab.solved ? " is-solved" : "") + '">' +
                '<span class="cls-lab-mark">' + (lab.solved ? S.icon("check") : S.icon("layers")) + "</span>" +
                '<a class="cls-lab-name" href="' + text(S.labHref({ slug: lab.slug })) + '">' + text(lab.title || lab.slug) + "</a>" +
                '<span class="cls-lab-tag">' + text(S.diffLabel(lab.difficulty)) + " · " + num(lab.points) + " pts</span>" +
                '<span class="cls-lab-state">' + (lab.solved ? "Solved" : "Open lab") + "</span>" +
              "</div>"
            );
          }).join("") +
        "</div>"
      : '<p class="cls-muted cls-lab-empty">No labs assigned yet.</p>';
    const meta = [
      "Joined " + S.shortDate(c.joinedAt) + " · " + viaLabel(c.joinedVia),
      c.xp ? S.formatXP(c.xp) : "",
    ].filter(Boolean).join(" · ");
    return (
      '<article class="card cls-enrolled-card">' +
        '<div class="cls-card-head">' +
          '<div class="cls-card-title">' +
            "<h3>" + text(c.name) + "</h3>" +
            '<span class="cls-orgline">' + text(c.orgName) + (c.teacher ? " · @" + text(c.teacher) : "") + "</span>" +
          "</div>" +
          stateBadge(c.isActive) +
        "</div>" +
        (c.description ? '<p class="cls-card-desc">' + text(c.description) + "</p>" : "") +
        '<div class="progress-block">' +
          '<div class="progress-label"><span>' + num(c.solvedCount) + " of " + num(c.labCount) + " " +
            S.plural(num(c.labCount), "lab", "labs") + ' solved</span><span class="tag">' + completion + "%</span></div>" +
          progressBar(completion) +
        "</div>" +
        labRows +
        '<div class="cls-card-foot">' +
          '<span class="cls-meta">' + text(meta) + "</span>" +
          '<div class="wsl-actions">' +
            '<a class="btn btn-sm" href="#/space/' + text(c.id) + '">Open batch</a>' +
            '<button class="btn btn-sm btn-ghost" type="button" data-act="leave-space" data-id="' + text(c.id) +
              '" data-name="' + text(c.name) + '">Leave</button>' +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  /* ------------------------------------------------------------- batch view */

  function viewSpace() {
    if (!isStaff()) return viewStudentSpace();
    if (state.detailLoading && !state.detail) {
      return (
        '<div class="cls-stack">' +
          skeletonCard(190) +
          skeletonCard(300) +
        "</div>"
      );
    }
    if (state.detailError && !state.detail) {
      return (
        '<div class="cls-stack">' +
          '<div class="cls-crumbs"><a class="btn btn-sm btn-ghost" href="#/spaces">Back to batches</a></div>' +
          '<div class="card cls-error">' +
            S.icon("alert") +
            "<strong>Batch could not load</strong>" +
            "<span>" + text(state.detailError) + "</span>" +
            '<div class="cls-error-actions">' +
              '<a class="btn btn-sm" href="#/spaces">Back to batches</a>' +
              '<button class="btn btn-sm btn-primary" type="button" data-act="retry-space">Try again</button>' +
            "</div>" +
          "</div>" +
        "</div>"
      );
    }
    const d = state.detail;
    if (!d) return "";
    const c = d.class || {};
    const students = d.students || [];
    const labs = d.labs || [];
    const activity = d.activity || [];
    const tabBtn = function (key, label, count) {
      const on = state.detailTab === key;
      const badge = count === undefined || count === null ? "" : ' <span class="count">' + count + "</span>";
      return (
        '<button class="tab' + (on ? " active" : "") + '" type="button" role="tab" aria-selected="' +
          (on ? "true" : "false") + '" data-act="tab" data-tab="' + key + '">' +
          label + badge + "</button>"
      );
    };
    let panel = "";
    if (state.detailTab === "students") panel = studentsTab(c, students);
    else if (state.detailTab === "labs") panel = labsTab(c, labs);
    else if (state.detailTab === "leaderboard") panel = spaceBoardTab(students);
    else if (state.detailTab === "activity") panel = activityTab(activity);
    else if (state.detailTab === "settings") panel = settingsTab(c);
    else panel = overviewTab(c, students, labs, activity);
    const members = num(c.memberCount);
    return (
      '<div class="cls-stack">' +
        '<div class="cls-crumbs">' +
          '<a class="btn btn-sm btn-ghost" href="#/spaces">Back to batches</a>' +
        "</div>" +
        '<section class="card wsl-space-head">' +
          '<div class="cls-panel-head wsl-space-head-top">' +
            '<div class="wsl-space-id">' +
              '<span class="wsl-org-mark wsl-space-mark">' + S.icon("layers") + "</span>" +
              "<div>" +
                '<div class="eyebrow">' + text(c.orgName || orgName()) + ' <span class="slash">/</span> ' + text(roleLabel(c.myRole)) + "</div>" +
                "<h2>" + text(c.name) + "</h2>" +
                '<p class="cls-sub">' + text(c.description || "No description added.") + "</p>" +
              "</div>" +
            "</div>" +
            '<div class="cls-panel-actions">' +
              stateBadge(c.isActive) +
              '<span class="wsl-seat-chip"><strong>' + S.formatCount(members) + "</strong> " +
                S.plural(members, "student", "students") + "</span>" +
              '<button class="btn btn-sm btn-primary" type="button" data-act="tab" data-tab="settings">Manage</button>' +
            "</div>" +
          "</div>" +
          '<div class="tabs cls-tabs wsl-space-tabs" role="tablist" aria-label="Batch views">' +
            tabBtn("overview", "Overview") +
            tabBtn("students", "Students", students.length) +
            tabBtn("labs", "Labs", labs.length) +
            tabBtn("leaderboard", "Leaderboard", students.length) +
            tabBtn("activity", "Activity") +
            tabBtn("settings", "Settings") +
          "</div>" +
        "</section>" +
        '<section class="card cls-tabpanel wsl-tab-panel" role="tabpanel">' + panel + "</section>" +
      "</div>"
    );
  }

  /* ------------------------------------------------- batch overview tab */

  function profileBuckets(labs, key) {
    const buckets = {};
    labs.forEach(function (lab) {
      let k = key === "difficulty"
        ? String(lab.difficulty || "").toLowerCase()
        : String(lab.category || "").trim();
      if (!k) k = key === "difficulty" ? "unknown" : "Other";
      if (!buckets[k]) buckets[k] = { key: k, labs: 0, solved: 0, possible: 0, completion: 0 };
      buckets[k].labs += 1;
      buckets[k].solved += num(lab.solvedBy);
      buckets[k].possible += num(lab.members);
    });
    const list = Object.keys(buckets).map(function (k) {
      const b = buckets[k];
      b.completion = b.possible > 0 ? clampPercent(Math.round((b.solved * 100) / b.possible)) : 0;
      return b;
    });
    if (key === "difficulty") {
      const order = ["easy", "medium", "hard"];
      list.sort(function (a, b) {
        const ra = order.indexOf(a.key);
        const rb = order.indexOf(b.key);
        if (ra !== rb) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
        return a.key.localeCompare(b.key);
      });
    } else {
      list.sort(function (a, b) { return a.key.toLowerCase().localeCompare(b.key.toLowerCase()); });
    }
    return list;
  }

  function bucketLabel(key) {
    if (key === "unknown") return "Unknown";
    return S.diffLabel(key);
  }

  function profileRows(buckets) {
    return buckets.map(function (b) {
      const completion = clampPercent(b.completion);
      return (
        '<div class="wsl-prof-row">' +
          '<div class="wsl-prof-label">' +
            "<span>" + text(bucketLabel(b.key)) + "</span>" +
            "<em>" + num(b.labs) + " " + S.plural(num(b.labs), "lab", "labs") + " · " +
              S.formatCount(b.solved) + "/" + S.formatCount(b.possible) + "</em>" +
          "</div>" +
          '<div class="cls-cellbar">' + progressBar(completion) + "<b>" + completion + "%</b></div>" +
        "</div>"
      );
    }).join("");
  }

  function profileCard(title, sub, body, emptyLabel) {
    return (
      '<section class="card wsl-prof-card">' +
        '<div class="wsl-prof-head">' +
          "<h3>" + text(title) + "</h3>" +
          "<span>" + text(sub) + "</span>" +
        "</div>" +
        (body || '<div class="wsl-prof-empty">' + text(emptyLabel) + "</div>") +
      "</section>"
    );
  }

  function lastSevenDays() {
    const detail = state.detail;
    if (detail && Array.isArray(detail.daily) && detail.daily.length === 7) return detail.daily;
    const out = [];
    const now = new Date();
    const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    for (let i = 6; i >= 0; i--) {
      const iso = new Date(base - i * 86400000).toISOString().slice(0, 10);
      out.push({ date: iso, total: 0, easy: 0, medium: 0, hard: 0 });
    }
    return out;
  }

  function dayParts(iso) {
    const dt = new Date(iso + "T00:00:00Z");
    const weekday = isNaN(dt.getTime())
      ? ""
      : dt.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
    return { weekday: weekday, label: iso.slice(8, 10) + "/" + iso.slice(5, 7) };
  }

  function activityMatrix(activity) {
    const days = lastSevenDays();
    const headCells = days.map(function (d) {
      const p = dayParts(d.date);
      return '<th scope="col"><span>' + text(p.weekday) + "</span><b>" + text(p.label) + "</b></th>";
    }).join("");
    const row = function (label, key) {
      return (
        '<tr><th scope="row">' + text(label) + "</th>" +
        days.map(function (d) {
          const v = num(d[key]);
          return '<td class="' + (v > 0 ? "is-hot" : "") + '">' + S.formatCount(v) + "</td>";
        }).join("") +
        "</tr>"
      );
    };
    const recent = activity.length
      ? '<ul class="cls-activity wsl-ov-recent">' +
          activity.slice(0, 5).map(function (a) {
            return (
              "<li>" +
                '<span class="cls-activity-time">' + text(S.timeAgo(a.solvedAt)) + "</span>" +
                '<span class="cls-activity-text"><strong>@' + text(a.handle) + "</strong> solved " +
                  '<a href="' + text(S.labHref({ slug: a.labSlug })) + '">' + text(a.labTitle || a.labSlug) + "</a></span>" +
              "</li>"
            );
          }).join("") +
        "</ul>"
      : "";
    return (
      '<section class="card wsl-prof-card wsl-matrix-card">' +
        '<div class="wsl-prof-head wsl-matrix-head">' +
          "<div><h3>Completion activity</h3>" +
            "<span>Validated solves per day across the batch, split by difficulty.</span></div>" +
          '<span class="wsl-ov-range">Last 7 days</span>' +
        "</div>" +
        '<div class="wsl-matrix-wrap">' +
          '<table class="wsl-matrix">' +
            "<thead><tr><th></th>" + headCells + "</tr></thead>" +
            "<tbody>" +
              row("All", "total") +
              row("Easy", "easy") +
              row("Medium", "medium") +
              row("Hard", "hard") +
            "</tbody>" +
          "</table>" +
        "</div>" +
        recent +
      "</section>"
    );
  }

  function overviewTab(c, students, labs, activity) {
    const detail = state.detail || {};
    const completion = clampPercent(c.completion);
    const members = num(c.memberCount);
    const diff = Array.isArray(detail.difficultyProfile) && detail.difficultyProfile.length
      ? detail.difficultyProfile
      : profileBuckets(labs, "difficulty");
    const cat = Array.isArray(detail.categoryProfile) && detail.categoryProfile.length
      ? detail.categoryProfile
      : profileBuckets(labs, "category");
    const top =
      '<div class="wsl-ov-top">' +
        '<span class="wsl-ov-filter">' + S.icon("users") + "All members <b>" + S.formatCount(members) + "</b></span>" +
        '<div class="wsl-ov-progress">' +
          "<span>Progress <b>" + completion + "%</b></span>" +
          progressBar(completion) +
        "</div>" +
      "</div>";
    const completionCard =
      '<section class="card wsl-prof-card">' +
        '<div class="wsl-prof-head"><h3>Completion</h3><span>Collectively completed by all members</span></div>' +
        '<div class="wsl-ov-tiles">' +
          '<div class="wsl-ov-tile">' + S.icon("check") +
            "<strong>" + S.formatCount(c.solvedCount) + "<em>/" + S.formatCount(c.possibleCount) + "</em></strong>" +
            "<span>Validated solves</span></div>" +
          '<div class="wsl-ov-tile">' + S.icon("layers") +
            "<strong>" + S.formatCount(c.labCount) + "</strong>" +
            "<span>Assigned labs</span></div>" +
          '<div class="wsl-ov-tile">' + S.icon("activity") +
            "<strong>" + S.formatCount(c.activeStudents) + "<em>/" + S.formatCount(members) + "</em></strong>" +
            "<span>Active students</span></div>" +
        "</div>" +
      "</section>";
    const grid =
      '<div class="wsl-ov-grid">' +
        profileCard("Difficulty profile", "From all assigned labs", profileRows(diff), "No labs assigned yet.") +
        profileCard("Category profile", "From all assigned labs", profileRows(cat), "No labs assigned yet.") +
        completionCard +
      "</div>";
    return (
      '<div class="cls-tab-body wsl-ov">' +
        top +
        grid +
        activityMatrix(activity) +
      "</div>"
    );
  }

  function spaceBoardTab(students) {
    if (!students.length) {
      return (
        '<div class="cls-tab-body">' +
          emptyBlock(
            "trophy",
            "No standings yet",
            "Standings appear as soon as students join the batch and solve assigned labs."
          ) +
        "</div>"
      );
    }
    const me = (S.currentUser && S.currentUser()) || {};
    const myHandle = me.handle || "";
    const sorted = students.slice().sort(function (a, b) {
      if (num(b.xp) !== num(a.xp)) return num(b.xp) - num(a.xp);
      if (num(b.solved) !== num(a.solved)) return num(b.solved) - num(a.solved);
      return String(a.handle || "").localeCompare(String(b.handle || ""));
    });
    const rows = sorted.map(function (s, i) {
      return {
        rank: i + 1,
        handle: s.handle,
        points: num(s.xp),
        solved: num(s.solved),
        total: num(s.total),
        contribution: clampPercent(s.completion),
        isMe: Boolean(myHandle && s.handle === myHandle),
      };
    });
    return (
      '<div class="cls-tab-body wsl-board-tab">' +
        podiumHTML(rows.slice(0, 3)) +
        leaderboardTable(rows) +
      "</div>"
    );
  }

  function settingsTab(c) {
    return (
      '<div class="cls-tab-body">' +
        '<div class="cls-codebar wsl-codebar">' +
          '<span class="cls-code-label">Join code</span>' +
          '<code class="cls-code">' + text(c.joinCode || "—") + "</code>" +
          (c.joinCode
            ? '<button class="btn btn-sm" type="button" data-act="copy-code" data-code="' + text(c.joinCode) + '">' +
                S.icon("copy") + "Copy</button>"
            : "") +
          '<button class="btn btn-sm" type="button" data-act="rotate-code" data-id="' + text(c.id) + '">New code</button>' +
          '<span class="cls-meta">Students on the ' + text(c.orgName || ORG_WORD) + " domain can enter this code to join.</span>" +
        "</div>" +
        statsStrip([
          { label: "Students", value: S.formatCount(c.memberCount) },
          { label: "Assigned labs", value: S.formatCount(c.labCount) },
          { label: "Validated solves", value: S.formatCount(c.solvedCount) + " / " + S.formatCount(c.possibleCount) },
          {
            label: "Completion",
            value: clampPercent(c.completion) + "%",
            hint: c.lastActivityAt ? "Last solve " + S.timeAgo(c.lastActivityAt) : "No solves yet",
          },
        ]) +
        '<div class="wsl-settings-grid">' +
          '<div><span>Batch teacher</span><strong>' + (c.teacher ? "@" + text(c.teacher.handle) : "Unassigned") + "</strong></div>" +
          '<div><span>Status</span><strong>' + (c.isActive ? "Active" : "Paused") + "</strong></div>" +
          '<div><span>Created</span><strong>' + text(c.createdAt ? S.shortDate(c.createdAt) : "—") + "</strong></div>" +
          '<div><span>Updated</span><strong>' + text(c.updatedAt ? S.shortDate(c.updatedAt) : "—") + "</strong></div>" +
        "</div>" +
        '<div class="wsl-settings-actions">' +
          '<button class="btn" type="button" data-act="edit-space">Edit batch details</button>' +
          '<button class="btn" type="button" data-act="toggle-active">' + (c.isActive ? "Pause batch" : "Activate batch") + "</button>" +
          '<button class="btn btn-danger" type="button" data-act="delete-space">Delete batch</button>' +
        "</div>" +
      "</div>"
    );
  }

  function studentsTab(c, students) {
    const accountsFor = state.accountsFor === c.id;
    const rows = students.length
      ? students.map(function (s) {
          const completion = clampPercent(s.completion);
          return (
            "<tr>" +
              '<td><div class="cls-who"><strong>@' + text(s.handle) + "</strong><span>" + text(s.email) + "</span></div></td>" +
              '<td><span class="cls-via">' + text(viaLabel(s.joinedVia)) + '</span><span class="cls-muted">' +
                text(S.shortDate(s.joinedAt)) + "</span></td>" +
              '<td class="uni-num-col">' + num(s.solved) + " / " + num(s.total) + "</td>" +
              '<td><div class="cls-cellbar">' + progressBar(completion) + "<b>" + completion + "%</b></div></td>" +
              '<td class="uni-num-col">' + text(S.formatXP(s.xp)) + "</td>" +
              '<td class="cls-muted">' + (s.lastSolvedAt ? text(S.timeAgo(s.lastSolvedAt)) : "—") + "</td>" +
              '<td class="uni-num-col"><button class="table-action" type="button" data-act="remove-member" data-id="' +
                text(s.userId) + '" data-handle="' + text(s.handle) + '">' + S.icon("x") + "Remove</button></td>" +
            "</tr>"
          );
        }).join("")
      : '<tr><td colspan="7">' +
          '<div class="cls-empty cls-empty-sm">' + S.icon("users") +
            "<strong>No students yet</strong><span>Add a " + ORG_WORD + " email above or share the join code with the cohort.</span>" +
          "</div></td></tr>";

    let accountsBlock = "";
    if (accountsFor) {
      let inner = "";
      if (state.accountsLoading) {
        inner = '<div class="cls-muted cls-accounts-note">Searching ' + ORG_WORD + ' accounts…</div>';
      } else if (state.accountError) {
        inner = '<div class="cls-muted cls-accounts-note">' + text(state.accountError) + "</div>";
      } else if (!state.accounts.length) {
        inner = '<div class="cls-muted cls-accounts-note">No active accounts matched on this ' + ORG_WORD + "'s domains.</div>";
      } else {
        inner = state.accounts.map(function (a) {
          return (
            '<div class="cls-account-row">' +
              '<div class="cls-who"><strong>@' + text(a.handle) + "</strong><span>" + text(a.email) + "</span></div>" +
              '<span class="cls-meta">' + S.formatCount(a.solves) + " " + S.plural(num(a.solves), "solve", "solves") + "</span>" +
              (a.staffRole ? '<span class="cls-role is-teacher">' + text(roleLabel(a.staffRole)) + "</span>" : "") +
              '<button class="btn btn-sm" type="button" data-act="add-account" data-email="' + text(a.email) + '">Add to batch</button>' +
            "</div>"
          );
        }).join("");
      }
      accountsBlock =
        '<div class="cls-accounts">' +
          '<div class="cls-accounts-head"><strong>' + ORG_WORD_CAP + ' accounts</strong>' +
            "<span>" + state.accounts.length + " matched on " + text(c.orgName || ("the " + ORG_WORD)) + " domains</span></div>" +
          inner +
        "</div>";
    }

    return (
      '<div class="cls-tab-body">' +
        '<div class="cls-toolbar">' +
          '<form class="cls-inline-form" data-member-form novalidate>' +
            '<label class="field cls-grow"><span class="field-label">Add student by ' + ORG_WORD + ' email</span>' +
              '<input name="email" type="email" maxlength="200" placeholder="' + (LAUNCHER_KIND === "company" ? "name@company.com" : "student@university.edu") + '" autocomplete="off" required></label>' +
            '<button class="btn btn-primary" type="submit">Add to batch</button>' +
          "</form>" +
          '<form class="cls-inline-form" data-account-form novalidate>' +
            '<label class="field cls-grow"><span class="field-label">Search ' + ORG_WORD + ' accounts</span>' +
              '<input name="q" type="search" maxlength="80" minlength="2" placeholder="Email or handle" autocomplete="off" ' +
                'data-account-input value="' + text(state.accountsQuery) + '"></label>' +
            '<button class="btn" type="submit">Search</button>' +
          "</form>" +
        "</div>" +
        '<div class="form-msg" data-member-msg role="alert" aria-live="polite"></div>' +
        accountsBlock +
        '<div class="table-wrap cls-tablewrap"><table class="uni-table cls-table">' +
          "<thead><tr>" +
            "<th>Student</th><th>Joined</th>" +
            '<th class="uni-num-col">Solved</th>' +
            "<th>Progress</th>" +
            '<th class="uni-num-col">XP</th>' +
            "<th>Last solve</th><th></th>" +
          "</tr></thead>" +
          "<tbody>" + rows + "</tbody>" +
        "</table></div>" +
      "</div>"
    );
  }

  function labOptions(assigned) {
    const catalog = state.catalog || [];
    if (!catalog.length) return '<option value="">No labs available</option>';
    const q = state.labFilter.trim().toLowerCase();
    const list = catalog.filter(function (lab) {
      if (assigned && assigned[lab.slug]) return false;
      if (!q) return true;
      const hay = [lab.title, lab.slug, lab.category, lab.difficulty].join(" ").toLowerCase();
      return hay.indexOf(q) !== -1;
    }).slice().sort(function (a, b) {
      return String(a.title || "").localeCompare(String(b.title || ""));
    });
    if (!list.length) return '<option value="">No labs match</option>';
    return (
      '<option value="">Choose a lab</option>' +
      list.map(function (lab) {
        return '<option value="' + text(lab.slug) + '">' + text(lab.title || lab.slug) +
          " · " + text(S.diffLabel(lab.difficulty)) + "</option>";
      }).join("")
    );
  }

  function labsTab(c, labs) {
    const assigned = {};
    labs.forEach(function (lab) { assigned[lab.slug] = true; });
    const catalogReady = Boolean(state.catalog);
    const options = catalogReady ? labOptions(assigned) : '<option value="">Loading lab catalog…</option>';
    const disabledAttr = state.catalogLoading || !catalogReady ? " disabled" : "";
    const rows = labs.length
      ? labs.map(function (lab) {
          const completion = clampPercent(lab.completion);
          return (
            "<tr>" +
              '<td><div class="cls-who"><a class="cls-lab-link" href="' + text(S.labHref({ slug: lab.slug })) + '">' +
                text(lab.title || lab.slug) + "</a><span>" + text(lab.slug) + "</span></div></td>" +
              '<td class="cls-muted">' + text(S.diffLabel(lab.difficulty)) + "</td>" +
              '<td class="uni-num-col">' + num(lab.points) + "</td>" +
              '<td class="uni-num-col">' + num(lab.solvedBy) + " / " + num(lab.members) + "</td>" +
              '<td><div class="cls-cellbar">' + progressBar(completion) + "<b>" + completion + "%</b></div></td>" +
              '<td class="uni-num-col"><button class="table-action" type="button" data-act="remove-lab" data-slug="' +
                text(lab.slug) + '">' + S.icon("x") + "Remove</button></td>" +
            "</tr>"
          );
        }).join("")
      : '<tr><td colspan="6">' +
          '<div class="cls-empty cls-empty-sm">' + S.icon("layers") +
            "<strong>No labs assigned</strong><span>Assign the labs you expect students to solve. Progress counts the moment a student solves one.</span>" +
          "</div></td></tr>";
    return (
      '<div class="cls-tab-body">' +
        '<form class="cls-lab-form" data-lab-form novalidate>' +
          '<label class="field cls-grow"><span class="field-label">Filter labs</span>' +
            '<input type="search" placeholder="Title, slug, category" autocomplete="off" data-lab-filter value="' +
              text(state.labFilter) + '"></label>' +
          '<label class="field cls-grow"><span class="field-label">Assign a lab</span>' +
            '<select name="slug" data-lab-select' + disabledAttr + ">" + options + "</select></label>" +
          '<button class="btn btn-primary" type="submit"' + disabledAttr + ">Assign lab</button>" +
        "</form>" +
        '<div class="form-msg" data-lab-msg role="alert" aria-live="polite"></div>' +
        (state.catalogError
          ? '<div class="cls-catalog-error"><span>' + text(state.catalogError) +
              '</span><button class="btn btn-sm" type="button" data-act="retry-catalog">Retry</button></div>'
          : "") +
        '<div class="table-wrap cls-tablewrap"><table class="uni-table cls-table">' +
          "<thead><tr>" +
            "<th>Lab</th><th>Difficulty</th>" +
            '<th class="uni-num-col">Points</th>' +
            '<th class="uni-num-col">Solved by</th>' +
            "<th>Completion</th><th></th>" +
          "</tr></thead>" +
          "<tbody>" + rows + "</tbody>" +
        "</table></div>" +
      "</div>"
    );
  }

  function activityTab(activity) {
    if (!activity.length) {
      return (
        '<div class="cls-tab-body">' +
          emptyBlock(
            "activity",
            "No validated solves yet",
            "Activity appears the moment a student solves an assigned lab. Progress is never entered by hand."
          ) +
        "</div>"
      );
    }
    return (
      '<div class="cls-tab-body">' +
        '<ul class="cls-activity">' +
          activity.map(function (a) {
            return (
              "<li>" +
                '<span class="cls-activity-time">' + text(S.timeAgo(a.solvedAt)) + "</span>" +
                '<span class="cls-activity-text"><strong>@' + text(a.handle) + "</strong> solved " +
                  '<a href="' + text(S.labHref({ slug: a.labSlug })) + '">' + text(a.labTitle || a.labSlug) + "</a></span>" +
                '<span class="pts">+' + num(a.points) + " pts</span>" +
              "</li>"
            );
          }).join("") +
        "</ul>" +
      "</div>"
    );
  }

  function viewStudentSpace() {
    const c = studentSpace();
    const back = '<div class="cls-crumbs"><a class="btn btn-sm btn-ghost" href="#/spaces">Back to batches</a></div>';
    if (!c) {
      return (
        '<div class="cls-stack">' +
          back +
          emptyBlock(
            "cap",
            "Batch not available",
            "You may have left this batch, or it no longer exists. Join again with the code your teacher shared."
          ) +
        "</div>"
      );
    }
    const labs = c.labs || [];
    const completion = clampPercent(c.completion);
    const labRows = labs.length
      ? '<div class="cls-lab-list">' +
          labs.map(function (lab) {
            return (
              '<div class="cls-lab-row' + (lab.solved ? " is-solved" : "") + '">' +
                '<span class="cls-lab-mark">' + (lab.solved ? S.icon("check") : S.icon("layers")) + "</span>" +
                '<a class="cls-lab-name" href="' + text(S.labHref({ slug: lab.slug })) + '">' + text(lab.title || lab.slug) + "</a>" +
                '<span class="cls-lab-tag">' + text(S.diffLabel(lab.difficulty)) + " · " + num(lab.points) + " pts</span>" +
                '<span class="cls-lab-state">' + (lab.solved ? "Solved" : "Open lab") + "</span>" +
              "</div>"
            );
          }).join("") +
        "</div>"
      : '<p class="cls-muted cls-lab-empty">No labs assigned yet.</p>';
    return (
      '<div class="cls-stack">' +
        back +
        '<section class="card cls-panel">' +
          '<div class="cls-panel-head">' +
            "<div>" +
              '<div class="eyebrow">' + text(c.orgName) + ' <span class="slash">/</span> Student</div>' +
              "<h2>" + text(c.name) + "</h2>" +
              '<p class="cls-sub">' + text(c.description || "No description added.") + "</p>" +
            "</div>" +
            '<div class="cls-panel-actions">' +
              stateBadge(c.isActive) +
              '<button class="btn btn-sm btn-danger" type="button" data-act="leave-space" data-id="' + text(c.id) +
                '" data-name="' + text(c.name) + '">Leave batch</button>' +
            "</div>" +
          "</div>" +
          statsStrip([
            { label: "Assigned labs", value: S.formatCount(c.labCount) },
            { label: "Solved", value: S.formatCount(c.solvedCount) + " / " + S.formatCount(c.labCount) },
            { label: "Progress", value: completion + "%" },
            { label: "XP earned", value: S.formatCount(c.xp || 0) },
          ]) +
          '<div class="cls-tab-body wsl-pad">' +
            '<div class="progress-block">' +
              '<div class="progress-label"><span>' + num(c.solvedCount) + " of " + num(c.labCount) + " " +
                S.plural(num(c.labCount), "lab", "labs") + ' solved</span><span class="tag">' + completion + "%</span></div>" +
              progressBar(completion) +
            "</div>" +
            labRows +
            '<span class="cls-meta">Joined ' + text(S.shortDate(c.joinedAt)) + " · " + text(viaLabel(c.joinedVia)) +
              (c.teacher ? " · Taught by @" + text(c.teacher) : "") + "</span>" +
          "</div>" +
        "</section>" +
      "</div>"
    );
  }

  /* ---------------------------------------------------------------- library */

  function libraryMap() {
    const map = {};
    spaces().forEach(function (c) {
      const d = state.details[c.id];
      if (!d) return;
      (d.labs || []).forEach(function (lab) {
        let item = map[lab.slug];
        if (!item) {
          item = map[lab.slug] = {
            slug: lab.slug,
            title: lab.title || lab.slug,
            difficulty: lab.difficulty,
            points: num(lab.points),
            category: lab.category,
            spaces: [],
          };
        }
        item.spaces.push({
          id: c.id,
          name: c.name,
          completion: clampPercent(lab.completion),
          solvedBy: num(lab.solvedBy),
          members: num(lab.members),
        });
      });
    });
    return map;
  }

  function viewLibrary() {
    if (!isStaff()) return viewStudentLibrary();
    const list = spaces();
    const map = libraryMap();
    const slugs = Object.keys(map);
    const loadedAny = slugs.length > 0;
    const head = secHead(
      "Workspace / Content library",
      "Content library",
      slugs.length,
      "Every lab assigned across your batches, with validated completion per batch. Assign new labs from Explore.",
      '<a class="btn btn-primary" href="#/explore">' + S.icon("target") + "Explore labs</a>"
    );
    if (!list.length) {
      return (
        head +
        emptyBlock(
          "book",
          "No batches yet",
          canCreateSpace()
            ? "Create a batch and assign labs from Explore; they collect here with validated completion."
            : "Batches created on the platform and their assigned labs appear here.",
          canCreateSpace()
            ? '<button class="btn btn-primary btn-sm" type="button" data-act="new-space">' + S.icon("userPlus") + "Create batch</button>"
            : ""
        )
      );
    }
    if (state.detailsLoading && !loadedAny && !Object.keys(state.details).length) {
      return head + skeletonCard(240);
    }
    if (state.detailsError && !loadedAny) {
      return (
        head +
        '<div class="cls-catalog-error wsl-pad-strip"><span>' + text(state.detailsError) +
          '</span><button class="btn btn-sm" type="button" data-act="retry-details">Retry</button></div>'
      );
    }
    if (!loadedAny && !state.detailsLoading) {
      return (
        head +
        emptyBlock(
          "book",
          "Nothing assigned yet",
          "Assign labs to a batch from Explore. Each assigned lab appears here with completion across batches."
        )
      );
    }
    const rows = slugs.map(function (slug) { return map[slug]; }).sort(function (a, b) {
      return String(a.title).localeCompare(String(b.title));
    }).map(function (item) {
      let total = 0;
      let solvedBy = 0;
      item.spaces.forEach(function (sp) {
        total += sp.completion;
        solvedBy += sp.solvedBy;
      });
      const avg = item.spaces.length ? clampPercent(Math.round(total / item.spaces.length)) : 0;
      const chips = item.spaces.map(function (sp) {
        return (
          '<a class="wsl-chip" href="#/space/' + text(sp.id) + '/labs" title="Open labs in ' + text(sp.name) + '">' +
            text(sp.name) + " <b>" + sp.completion + "%</b>" +
          "</a>"
        );
      }).join("");
      return (
        "<tr>" +
          '<td><div class="cls-who"><a class="cls-lab-link" href="' + text(S.labHref({ slug: item.slug })) + '">' +
            text(item.title) + "</a><span>" + text(item.slug) + "</span></div></td>" +
          '<td class="cls-muted">' + text(S.diffLabel(item.difficulty)) + "</td>" +
          '<td class="uni-num-col">' + num(item.points) + "</td>" +
          '<td><div class="wsl-chip-list">' + chips + "</div></td>" +
          '<td><div class="cls-cellbar">' + progressBar(avg) + "<b>" + avg + "%</b></div></td>" +
        "</tr>"
      );
    }).join("");
    const loadingNote = state.detailsLoading
      ? '<div class="cls-meta wsl-note">Loading remaining batches…</div>'
      : "";
    return (
      head +
      '<section class="card cls-panel">' +
        loadingNote +
        (state.detailsError
          ? '<div class="cls-catalog-error wsl-pad-strip"><span>' + text(state.detailsError) +
              '</span><button class="btn btn-sm" type="button" data-act="retry-details">Retry</button></div>'
          : "") +
        '<div class="cls-tab-body wsl-pad">' +
          '<div class="table-wrap cls-tablewrap"><table class="uni-table cls-table wsl-table">' +
            "<thead><tr>" +
              "<th>Lab</th><th>Difficulty</th>" +
              '<th class="uni-num-col">Points</th>' +
              "<th>Batches</th><th>Avg completion</th>" +
            "</tr></thead>" +
            "<tbody>" + rows + "</tbody>" +
          "</table></div>" +
        "</div>" +
      "</section>"
    );
  }

  function viewStudentLibrary() {
    const list = (state.dash && state.dash.enrolled) || [];
    const rowsData = [];
    list.forEach(function (c) {
      (c.labs || []).forEach(function (lab) {
        rowsData.push({ lab: lab, space: c });
      });
    });
    rowsData.sort(function (a, b) {
      return String(a.lab.title || a.lab.slug).localeCompare(String(b.lab.title || b.lab.slug));
    });
    const head = secHead(
      "Workspace / Content library",
      "Content library",
      rowsData.length,
      "Every lab assigned by the batches you joined, with your validated progress.",
      '<a class="btn" href="#/explore">' + S.icon("target") + "Explore labs</a>"
    );
    if (!list.length) {
      return (
        head +
        emptyBlock(
          "book",
          "No batches joined",
          "Join a batch with its join code; assigned labs appear here with your validated progress.",
          '<button class="btn btn-primary btn-sm" type="button" data-act="join-space">' + S.icon("key") + "Join with code</button>"
        )
      );
    }
    if (!rowsData.length) {
      return (
        head +
        emptyBlock(
          "book",
          "No labs assigned yet",
          "Once a teacher assigns labs to your batches, they appear here and count toward your progress."
        )
      );
    }
    const rows = rowsData.map(function (entry) {
      const lab = entry.lab;
      const space = entry.space;
      return (
        "<tr>" +
          '<td><div class="cls-who"><a class="cls-lab-link" href="' + text(S.labHref({ slug: lab.slug })) + '">' +
            text(lab.title || lab.slug) + "</a><span>" + text(lab.slug) + "</span></div></td>" +
          '<td><a class="cls-lab-link" href="#/space/' + text(space.id) + '">' + text(space.name) + "</a></td>" +
          '<td class="cls-muted">' + text(S.diffLabel(lab.difficulty)) + "</td>" +
          '<td class="uni-num-col">' + num(lab.points) + "</td>" +
          '<td><span class="wsl-state' + (lab.solved ? " is-solved" : "") + '">' + (lab.solved ? "Solved" : "Open") + "</span></td>" +
        "</tr>"
      );
    }).join("");
    return (
      head +
      '<section class="card cls-panel">' +
        '<div class="cls-tab-body wsl-pad">' +
          '<div class="table-wrap cls-tablewrap"><table class="uni-table cls-table wsl-table">' +
            "<thead><tr>" +
              "<th>Lab</th><th>Batch</th><th>Difficulty</th>" +
              '<th class="uni-num-col">Points</th>' +
              "<th>State</th>" +
            "</tr></thead>" +
            "<tbody>" + rows + "</tbody>" +
          "</table></div>" +
        "</div>" +
      "</section>"
    );
  }

  /* ------------------------------------------------------------ leaderboard */

  function podiumHTML(top) {
    const order = [];
    if (top[1]) order.push({ row: top[1], cls: "is-second" });
    if (top[0]) order.push({ row: top[0], cls: "is-first" });
    if (top[2]) order.push({ row: top[2], cls: "is-third" });
    return (
      '<div class="wsl-podium' + (top.length < 3 ? " is-short" : "") + '">' +
      order.map(function (item) {
        const r = item.row;
        return (
          '<article class="wsl-podium-card ' + item.cls + (r.isMe ? " is-me" : "") + '">' +
            '<span class="wsl-podium-rank">' + text(ordinal(r.rank)) + "</span>" +
            '<span class="wsl-podium-avatar">' + S.avatar({ handle: r.handle }) + "</span>" +
            '<a class="wsl-podium-handle" href="/u/' + encodeURIComponent(r.handle) + '">@' + text(r.handle) + "</a>" +
            (r.isMe ? '<span class="wsl-you">You</span>' : "") +
            '<strong class="wsl-podium-points">' + S.formatCount(r.points) + "<span> pts</span></strong>" +
            '<span class="wsl-podium-sub">' + num(r.solved) + " / " + num(r.total) + " " +
              S.plural(num(r.total), "lab", "labs") + " solved</span>" +
            '<span class="wsl-podium-contrib">' + clampPercent(r.contribution) + "% contribution</span>" +
          "</article>"
        );
      }).join("") +
      "</div>"
    );
  }

  function leaderboardTable(rows) {
    const shown = rows.length > 100 ? rows.slice(0, 100) : rows;
    const trs = shown.map(function (r) {
      const completion = clampPercent(r.contribution);
      return (
        '<tr' + (r.isMe ? ' class="is-me"' : "") + ">" +
          '<td><span class="wsl-lb-place">' + text(ordinal(r.rank)) + "</span></td>" +
          '<td><div class="wsl-lb-user">' +
            S.avatar({ handle: r.handle }) +
            '<a class="wsl-lb-handle" href="/u/' + encodeURIComponent(r.handle) + '">@' + text(r.handle) + "</a>" +
            (r.isMe ? '<span class="wsl-you">You</span>' : "") +
          "</div></td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + S.formatCount(r.points) + "</span></td>" +
          '<td><div class="cls-cellbar">' + progressBar(completion) + "<b>" + completion + "%</b></div></td>" +
        "</tr>"
      );
    }).join("");
    const note = rows.length > 100
      ? '<div class="cls-meta wsl-note">Showing the top 100 of ' + S.formatCount(rows.length) + " members.</div>"
      : "";
    return (
      '<div class="table-wrap cls-tablewrap">' +
        '<table class="uni-table cls-table wsl-lb-table">' +
          "<thead><tr>" +
            '<th class="uni-rank-col">Place</th>' +
            "<th>Username</th>" +
            '<th class="uni-num-col">Points</th>' +
            "<th>Contribution</th>" +
          "</tr></thead>" +
          "<tbody>" + trs + "</tbody>" +
        "</table>" +
      "</div>" +
      note
    );
  }

  function viewLeaderboard() {
    const board = state.board;
    if (state.boardLoading && !board) return skeletonCard(280);
    if (state.boardError && !board) {
      return errorCard("Leaderboard could not load", state.boardError, "retry-board");
    }
    const b = board || { scope: "", rows: [], total: 0 };
    const rows = b.rows || [];
    const head =
      '<section class="card wsl-lb-head">' +
        '<div class="wsl-lb-head-top">' +
          "<div>" +
            '<div class="eyebrow">Leaderboard <span class="slash">/</span> ' + text(boardScopeShort(b)) + "</div>" +
            "<h2>Workspace leaderboard</h2>" +
            '<p class="cls-sub">Points come only from labs your batches assign — every solve is validated automatically. ' +
              "Contribution is the share of assigned labs a member has solved.</p>" +
          "</div>" +
          '<div class="wsl-lb-meta">' +
            "<div><span>Members</span><strong>" + S.formatCount(b.total || rows.length) + "</strong></div>" +
            "<div><span>Scope</span><strong>" + text(boardScopeShort(b)) + "</strong></div>" +
            '<button class="btn btn-sm" type="button" data-act="refresh-board">' + S.icon("activity") + "Refresh</button>" +
          "</div>" +
        "</div>" +
      "</section>";

    if (!rows.length) {
      let title = "No standings yet";
      let body = "Points appear the moment students solve labs assigned to a batch.";
      if (b.scope === "none") {
        title = "No batches joined";
        body = "Join a batch with its join code and solve assigned labs to appear on the workspace leaderboard.";
      } else if (!isStaff()) {
        body = "Solve labs assigned to your batches to appear on the workspace leaderboard.";
      }
      return (
        head +
        emptyBlock(
          "trophy",
          title,
          body,
          b.scope === "none"
            ? '<button class="btn btn-primary btn-sm" type="button" data-act="join-space">' + S.icon("key") + "Join with code</button>"
            : ""
        )
      );
    }

    return (
      '<div class="wsl-stack">' +
        head +
        podiumHTML(rows.slice(0, 3)) +
        leaderboardTable(rows) +
      "</div>"
    );
  }

  /* --------------------------------------------------------------- rankings */

  function boardRows() {
    const boards = state.boards || {};
    return LAUNCHER_KIND === "company" ? (boards.companies || []) : (boards.universities || []);
  }

  function boardTotals() {
    const boards = state.boards || {};
    const all = (boards.universities || []).concat(boards.companies || []);
    let members = 0;
    let respects = 0;
    all.forEach(function (item) {
      members += num(item.members);
      respects += num(item.respects);
    });
    return { orgs: all.length, members: members, respects: respects };
  }

  function visibleRankOrgs() {
    const q = String(state.rankQuery || "").trim().toLowerCase();
    const items = boardRows();
    if (!q) return items;
    return items.filter(function (item) {
      return (item.name || "").toLowerCase().indexOf(q) !== -1 ||
        (item.country || "").toLowerCase().indexOf(q) !== -1;
    });
  }

  function clipText(value, max) {
    const str = String(value || "");
    return str.length > max ? str.slice(0, max - 1).trimEnd() + "…" : str;
  }

  function rankGlyph(item) {
    if (item.logoUrl) {
      return '<img class="uni-logo" src="' + text(item.logoUrl) + '" alt="" loading="lazy" decoding="async">';
    }
    const name = item.kind === "company" ? "building" : "cap";
    return '<span class="uni-glyph" aria-hidden="true">' + S.icon(name) + "</span>";
  }

  function rankOrgCell(item) {
    const kindLabel = item.kind === "company" ? "Company" : "University";
    const sub = item.about ? clipText(item.about, 72) : kindLabel;
    const name = item.websiteUrl
      ? '<a href="' + text(item.websiteUrl) + '" target="_blank" rel="noopener noreferrer">' + text(item.name) + "</a>"
      : text(item.name);
    return (
      '<div class="uni-org">' + rankGlyph(item) +
        '<div class="uni-org-name"><strong>' + name + "</strong><span>" + text(sub) + "</span></div>" +
      "</div>"
    );
  }

  function rankEmptyRow(icon, title, hint, action) {
    return (
      '<tr><td colspan="5"><div class="uni-inline-empty">' +
        S.icon(icon) +
        "<strong>" + text(title) + "</strong>" +
        "<span>" + hint + "</span>" +
        (action || "") +
      "</div></td></tr>"
    );
  }

  function rankingsBodyHTML() {
    const all = boardRows();
    const rows = visibleRankOrgs();
    if (!rows.length) {
      if (all.length) {
        return rankEmptyRow("search", "No match", "Try another name or country.");
      }
      const emptyTitle = LAUNCHER_KIND === "company" ? "No corporate seat programs yet" : "No university seat programs yet";
      const emptyHint = LAUNCHER_KIND === "company"
        ? "Companies appear here once their email domain is activated."
        : "Universities appear here once their email domain is activated.";
      return rankEmptyRow(
        LAUNCHER_KIND === "company" ? "building" : "cap",
        emptyTitle,
        text(emptyHint),
        '<button class="btn btn-sm" type="button" data-act="request-seats">Request seats</button>'
      );
    }
    return rows.map(function (item, index) {
      const country = item.country ? text(item.country) : '<span class="uni-muted">—</span>';
      return (
        "<tr>" +
          '<td class="uni-rank">' + (index + 1) + "</td>" +
          "<td>" + rankOrgCell(item) + "</td>" +
          '<td class="uni-hide-sm">' + country + "</td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + S.formatCount(item.members) + "</span></td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + S.formatCount(item.respects) + "</span></td>" +
        "</tr>"
      );
    }).join("");
  }

  function updateRankings() {
    const body = root.querySelector("[data-wsl-rank-body]");
    if (body) body.innerHTML = rankingsBodyHTML();
    const count = root.querySelector("[data-wsl-rank-count]");
    if (count) count.textContent = String(visibleRankOrgs().length);
  }

  function viewRankings() {
    if (!state.boards) {
      if (state.boardsError) return errorCard("Rankings could not load", state.boardsError, "retry-boards");
      return skeletonCard(320);
    }
    const company = LAUNCHER_KIND === "company";
    const totals = boardTotals();
    const count = visibleRankOrgs().length;
    const intro = company
      ? "Buy a block of seats for a team, register your work email domains, and every account on those domains is grouped under your company — existing or new. No invite links, no roster exports, no separate logins to administer."
      : "Buy a block of seats for a term, register your email domains, and every account on those domains is grouped under your university — students, faculty and staff, existing or new. No invite links, no roster exports, no separate logins to administer.";
    const applyCopy = company
      ? "Tell us the company, the email domain and roughly how many seats you need. We confirm the term price, activate the domain, and your board starts filling with the accounts already on it."
      : "Tell us the organization, the email domain and roughly how many seats you need. We confirm the term price, activate the domain, and your board starts filling with the accounts already on it.";

    const actions = S.session()
      ? '<div class="cls-panel-actions">' +
          '<button class="btn btn-sm" type="button" data-act="join-space">' + S.icon("key") + "Join with code</button>" +
          '<button class="btn btn-primary btn-sm" type="button" data-act="request-seats">Request seats' + S.icon("arrowRight") + "</button>" +
        "</div>"
      : '<div class="cls-panel-actions">' +
          '<a class="btn btn-primary btn-sm" href="/login?next=' +
            text(encodeURIComponent(window.location.pathname)) + '">Sign in to request seats</a>' +
        "</div>";

    const head =
      '<section class="card wsl-lb-head">' +
        '<div class="wsl-lb-head-top">' +
          "<div>" +
            '<div class="eyebrow">' + text(LAUNCHER_LABEL) + ' <span class="slash">/</span> Seat program</div>' +
            "<h2>" + text(company ? "Corporate board" : "University board") + "</h2>" +
            '<p class="cls-sub">' + text(intro) + "</p>" +
          "</div>" +
          actions +
        "</div>" +
      "</section>";

    const rail =
      '<div class="uni-rail" role="group" aria-label="Program totals">' +
        '<div class="uni-rail-item"><strong>' + S.formatCount(totals.orgs) + "</strong><span>Organizations</span></div>" +
        '<div class="uni-rail-item"><strong>' + S.formatCount(totals.members) + "</strong><span>Accounts attributed</span></div>" +
        '<div class="uni-rail-item"><strong>' + S.formatCount(totals.respects) + "</strong><span>Respects earned</span></div>" +
      "</div>";

    const board =
      '<div class="card uni-board">' +
        '<div class="card-head">' +
          "<h2>" + (company ? "Corporate ranking" : "University ranking") + "</h2>" +
          '<span><b data-wsl-rank-count>' + count + "</b> listed</span>" +
        "</div>" +
        '<div class="uni-toolbar">' +
          '<label class="search-input">' + S.icon("search") +
            '<input type="search" placeholder="Search organization or country" autocomplete="off" ' +
              'aria-label="Search organizations" data-wsl-rank-q value="' + text(state.rankQuery) + '">' +
          "</label>" +
        "</div>" +
        '<div class="table-wrap"><table class="uni-table">' +
          "<thead><tr>" +
            '<th class="uni-rank-col">#</th>' +
            "<th>" + (company ? "Company" : "University") + "</th>" +
            '<th class="uni-hide-sm">Country</th>' +
            '<th class="uni-num-col">Members</th>' +
            '<th class="uni-num-col">Respects</th>' +
          "</tr></thead>" +
          '<tbody data-wsl-rank-body>' + rankingsBodyHTML() + "</tbody>" +
        "</table></div>" +
      "</div>";

    const how =
      '<div class="manual-grid">' +
        '<article class="card manual-card">' +
          '<h3>' + S.icon("star") + "Seats are the billing unit</h3>" +
          "<p>You buy a block of seats for a term. A seat is not a shared login: every person keeps their own account, progress, streak and rank, so nothing has to be reset between cohorts.</p>" +
        "</article>" +
        '<article class="card manual-card">' +
          '<h3>' + S.icon("globe") + "Your domain is the roster</h3>" +
          "<p>Give us the domains your organization uses. Attribution is a database join against the email domain, so existing accounts attach the moment the domain goes live and every new sign-up lands in the right group automatically.</p>" +
        "</article>" +
        '<article class="card manual-card">' +
          '<h3>' + S.icon("activity") + "The board maintains itself</h3>" +
          "<p>Member counts and respects are derived from real solves, not copied into a spreadsheet. When someone graduates or leaves, the numbers follow their account with no manual cleanup.</p>" +
        "</article>" +
        '<article class="card manual-card">' +
          '<h3>' + S.icon("users") + "Batches with validated progress</h3>" +
          "<p>" + text(ORG_WORD_CAP) + " admins grant the teacher attribute to accounts on their domains. Teachers create batches, attach labs and watch a live dashboard where each student's progress is validated automatically from solved labs — no manual marking. <a href=\"/classes\">Open batch progress</a>.</p>" +
        "</article>" +
      "</div>";

    const form =
      '<section class="uni-apply" data-wsl-apply>' +
        '<div class="uni-apply-copy">' +
          '<div class="eyebrow">Request <span class="slash">/</span> Seat program</div>' +
          "<h2>" + (company ? "Open a corporate seat program" : "Open a university seat program") + "</h2>" +
          '<p class="page-sub">' + text(applyCopy) + "</p>" +
          '<ul class="uni-checklist">' +
            '<li>' + S.icon("check") + "Existing accounts on the domain attach on activation</li>" +
            '<li>' + S.icon("check") + "New sign-ups are grouped automatically</li>" +
            '<li>' + S.icon("check") + "Members keep their own XP, streaks and rank</li>" +
            '<li>' + S.icon("check") + "One invoice per seat, per term</li>" +
          "</ul>" +
          '<p class="uni-note">Need SSO, SCIM provisioning or a private instance? That is our enterprise track — say so in the message and we will route the request there.</p>' +
        "</div>" +
        '<form class="card uni-form" data-wsl-apply-form novalidate>' +
          '<div class="field">' +
            '<label class="field-label" for="wsl-apply-name">Organization name</label>' +
            '<input id="wsl-apply-name" name="name" type="text" maxlength="120" required ' +
              'placeholder="' + (company ? "Acme Security" : "National University of Sciences") + '" autocomplete="organization">' +
          "</div>" +
          '<div class="field">' +
            '<label class="field-label" for="wsl-apply-domain">Email domain</label>' +
            '<input id="wsl-apply-domain" name="domain" type="text" maxlength="120" required ' +
              'placeholder="' + (company ? "company.com" : "university.edu") + '" autocomplete="off" spellcheck="false">' +
            '<span class="field-help">Accounts already registered with this domain join immediately. Public email providers cannot be enrolled.</span>' +
          "</div>" +
          '<div class="field">' +
            '<label class="field-label" for="wsl-apply-seats">Seats</label>' +
            '<input id="wsl-apply-seats" name="seats" type="number" min="1" max="100000" step="1" required placeholder="100" inputmode="numeric">' +
          "</div>" +
          '<div class="field">' +
            '<label class="field-label" for="wsl-apply-country">Country <span class="field-opt">optional</span></label>' +
            '<input id="wsl-apply-country" name="country" type="text" maxlength="80" placeholder="Pakistan" autocomplete="country-name">' +
          "</div>" +
          '<div class="field">' +
            '<label class="field-label" for="wsl-apply-contact">Contact name <span class="field-opt">optional</span></label>' +
            '<input id="wsl-apply-contact" name="contactName" type="text" maxlength="120" placeholder="Program lead" autocomplete="name">' +
          "</div>" +
          '<div class="field span-2">' +
            '<label class="field-label" for="wsl-apply-email">Contact email</label>' +
            '<input id="wsl-apply-email" name="contactEmail" type="email" maxlength="200" required ' +
              'placeholder="' + (company ? "you@company.com" : "you@university.edu") + '" autocomplete="email">' +
            '<span class="field-help">Seat quotes and activation go to this address.</span>' +
          "</div>" +
          '<div class="field span-2">' +
            '<label class="field-label" for="wsl-apply-message">Anything we should know? <span class="field-opt">optional</span></label>' +
            '<textarea id="wsl-apply-message" name="message" maxlength="1500" rows="4" ' +
              'placeholder="Cohort size, term dates, procurement requirements, SSO…"></textarea>' +
          "</div>" +
          '<div class="uni-form-foot span-2">' +
            '<button class="btn btn-primary" type="submit" data-wsl-apply-submit>Send seat request' + S.icon("arrowRight") + "</button>" +
            '<span class="form-hint">We reply by email. No payment is taken on this form.</span>' +
          "</div>" +
          '<div class="form-msg span-2" data-wsl-apply-msg role="alert" aria-live="polite"></div>' +
        "</form>" +
      "</section>";

    return '<div class="wsl-stack">' + head + rail + board + how + form + "</div>";
  }

  /* ---------------------------------------------------------------- explore */

  function diffOptions(current) {
    return DIFFS.map(function (o) {
      return '<option value="' + text(o[0]) + '"' + (o[0] === current ? " selected" : "") + ">" + text(o[1]) + "</option>";
    }).join("");
  }

  function categoryOptions(current) {
    const opts = [["", "All categories"]];
    CATEGORIES.forEach(function (c) { opts.push([c, c]); });
    return opts.map(function (o) {
      return '<option value="' + text(o[0]) + '"' + (o[0] === current ? " selected" : "") + ">" + text(o[1]) + "</option>";
    }).join("");
  }

  function assignCell(lab, list) {
    if (!list.length) {
      return '<a class="cls-muted" href="#/spaces">Create a batch first</a>';
    }
    const label = lab.title || lab.slug;
    const opts = '<option value="">Choose batch…</option>' + list.map(function (c) {
      return '<option value="' + text(c.id) + '">' + text(c.name) + "</option>";
    }).join("");
    return (
      '<form class="wsl-assign" data-assign-form data-slug="' + text(lab.slug) + '" data-title="' + text(label) + '">' +
        '<select name="classId" aria-label="Assign ' + text(label) + ' to a batch">' + opts + "</select>" +
        '<button class="btn btn-sm" type="submit">Assign</button>' +
      "</form>"
    );
  }

  function exploreBodyHTML() {
    const catalog = state.catalog || [];
    const staffMode = isStaff();
    const list = staffMode ? ((state.dash && state.dash.teaching) || []) : [];
    const q = state.exploreQuery.trim().toLowerCase();
    const diff = state.exploreDifficulty;
    const cat = state.exploreCategory;
    const rows = catalog.filter(function (lab) {
      if (diff && String(lab.difficulty || "").toLowerCase() !== diff) return false;
      if (cat && String(lab.category || "") !== cat) return false;
      if (!q) return true;
      return [lab.title, lab.slug, lab.category, lab.difficulty, lab.tagline, lab.os]
        .join(" ").toLowerCase().indexOf(q) !== -1;
    }).slice().sort(function (a, b) {
      return String(a.title || "").localeCompare(String(b.title || ""));
    });
    if (!rows.length) {
      return (
        '<div class="cls-empty cls-empty-sm">' + S.icon("search") +
          "<strong>No labs match</strong><span>Clear the filters or try another search.</span>" +
        "</div>"
      );
    }
    const body = rows.map(function (lab) {
      return (
        "<tr>" +
          '<td><div class="cls-who"><a class="cls-lab-link" href="' + text(S.labHref({ slug: lab.slug })) + '">' +
            text(lab.title || lab.slug) + "</a><span>" + text(lab.slug) + "</span></div></td>" +
          '<td class="cls-muted">' + text(S.diffLabel(lab.difficulty)) + "</td>" +
          '<td class="cls-muted">' + text(lab.category || "—") + "</td>" +
          '<td class="uni-num-col"><span class="uni-metric">' + num(lab.points) + "</span></td>" +
          (staffMode ? "<td>" + assignCell(lab, list) + "</td>" : "") +
        "</tr>"
      );
    }).join("");
    return (
      '<table class="uni-table cls-table wsl-table">' +
        "<thead><tr>" +
          "<th>Lab</th><th>Difficulty</th><th>Category</th>" +
          '<th class="uni-num-col">Points</th>' +
          (staffMode ? "<th>Assign to batch</th>" : "") +
        "</tr></thead>" +
        "<tbody>" + body + "</tbody>" +
      "</table>"
    );
  }

  function updateExploreBody() {
    const body = root.querySelector("[data-wsl-explore-body]");
    if (!body) return;
    body.innerHTML = exploreBodyHTML();
    S.icons(body);
  }

  function viewExplore() {
    const catalog = state.catalog;
    const staffMode = isStaff();
    const head = secHead(
      "Workspace / Explore",
      "Explore",
      catalog ? catalog.length : "—",
      staffMode
        ? "The full lab catalog. Assign any lab straight into a batch you manage; progress starts counting from real solves."
        : "The full lab catalog. Open any lab to start; labs your batches assign show up under Content library."
    );
    if (state.catalogError && !catalog) {
      return head + errorCard("Lab catalog could not load", state.catalogError, "retry-catalog");
    }
    if (!catalog) {
      return head + skeletonCard(240);
    }
    const panel =
      '<section class="card cls-panel wsl-explore-panel">' +
        '<div class="wsl-toolbar">' +
          '<label class="search-input wsl-search">' + S.icon("search") +
            '<input type="search" data-wsl-explore-q placeholder="Search labs, slugs, categories" aria-label="Search labs" ' +
              'autocomplete="off" value="' + text(state.exploreQuery) + '"></label>' +
          '<label class="field wsl-filter"><span class="field-label">Difficulty</span>' +
            '<select data-wsl-explore-diff>' + diffOptions(state.exploreDifficulty) + "</select></label>" +
          '<label class="field wsl-filter"><span class="field-label">Category</span>' +
            '<select data-wsl-explore-cat>' + categoryOptions(state.exploreCategory) + "</select></label>" +
        "</div>" +
        '<div class="form-msg" data-assign-msg role="alert" aria-live="polite"></div>' +
        '<div class="table-wrap cls-tablewrap" data-wsl-explore-body>' + exploreBodyHTML() + "</div>" +
      "</section>";
    return head + panel;
  }

  /* ----------------------------------------------------------------- manage */

  function viewManage() {
    const dash = state.dash || {};
    const staff = dash.staff || null;
    const admin = Boolean(staff && staff.role === "admin");
    const parts = [];
    if (admin) parts.push(staffPanel(dash));
    parts.push(joinCodesPanel());
    if (admin) {
      parts.push(accountsPanel());
    } else {
      parts.push(
        '<div class="card"><p class="cls-sub wsl-pad-note">' +
          (staff
            ? "Teacher access and staff are managed by your " + ORG_WORD + " admin. You can manage students, labs and join codes inside each batch."
            : "Platform admin view: join codes and batches across every organization. Organization staff are managed per " + ORG_WORD + ".") +
        "</p></div>"
      );
    }
    const head = secHead(
      "Workspace / Manage",
      "Manage",
      "",
      "Staff access, join codes and the " + ORG_WORD + " account directory."
    );
    return head + '<div class="cls-stack">' + parts.join("") + "</div>";
  }

  function staffPanel(dash) {
    const members = dash.orgStaff || [];
    const rows = members.map(function (m) {
      const canRevoke = m.role !== "admin";
      return (
        '<div class="cls-staff-row">' +
          '<div class="cls-who"><strong>@' + text(m.handle) + "</strong><span>" + text(m.email) + "</span></div>" +
          '<span class="cls-role ' + (m.role === "admin" ? "is-admin" : "is-teacher") + '">' + text(roleLabel(m.role)) + "</span>" +
          '<span class="cls-meta">' + S.formatCount(m.classCount) + " " +
            S.plural(num(m.classCount), "batch", "batches") + " · since " + text(S.shortDate(m.grantedAt)) + "</span>" +
          (canRevoke
            ? '<button class="table-action" type="button" data-act="revoke-teacher" data-id="' + text(m.userId) +
                '" data-handle="' + text(m.handle) + '">' + S.icon("x") + "Revoke</button>"
            : '<span class="cls-meta">Managed by platform team</span>') +
        "</div>"
      );
    }).join("");
    return (
      '<section class="card cls-panel">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">Access <span class="slash">/</span> ' + text(LAUNCHER_LABEL) + ' admin</div>' +
            "<h2>Teachers and admins</h2>" +
            '<p class="cls-sub">Grant the teacher attribute to another account on your organization\'s email domains. ' +
              "Teachers create and manage their own batches; only you and the platform team change staff.</p>" +
          "</div>" +
        "</div>" +
        '<div class="cls-staff">' +
          (rows || emptyBlock("users", "No staff yet", "Grant teacher access to an account below.")) +
        "</div>" +
        '<form class="cls-grant" data-grant-form novalidate>' +
          '<label class="field cls-grow"><span class="field-label">' + text(ORG_WORD_CAP) + ' email</span>' +
            '<input name="email" type="email" maxlength="200" placeholder="' + (LAUNCHER_KIND === "company" ? "name@company.com" : "name@university.edu") + '" autocomplete="off" required></label>' +
          '<button class="btn btn-primary" type="submit">Grant teacher access</button>' +
        "</form>" +
        '<div class="form-msg cls-grant-msg" data-grant-msg role="alert" aria-live="polite"></div>' +
      "</section>"
    );
  }

  function joinCodesPanel() {
    const list = isStaff() ? ((state.dash && state.dash.teaching) || []) : [];
    const rows = list.length
      ? list.map(function (c) {
          return (
            "<tr>" +
              '<td><div class="cls-who"><a class="cls-lab-link" href="#/space/' + text(c.id) + '">' + text(c.name) +
                "</a><span>" + text(c.orgName || orgName()) + "</span></div></td>" +
              '<td class="cls-muted">' + (c.teacher ? "@" + text(c.teacher.handle) : "Unassigned") + "</td>" +
              '<td><code class="cls-code wsl-code-sm">' + text(c.joinCode || "—") + "</code></td>" +
              "<td>" + stateBadge(c.isActive) + "</td>" +
              '<td class="uni-num-col"><div class="wsl-row-actions">' +
                (c.joinCode
                  ? '<button class="btn btn-sm" type="button" data-act="copy-code" data-code="' + text(c.joinCode) + '">' +
                      S.icon("copy") + "Copy</button>"
                  : "") +
                '<button class="btn btn-sm" type="button" data-act="rotate-code" data-id="' + text(c.id) + '">New code</button>' +
                '<a class="btn btn-sm btn-ghost" href="#/space/' + text(c.id) + '">Open</a>' +
              "</div></td>" +
            "</tr>"
          );
        }).join("")
      : '<tr><td colspan="5">' +
          '<div class="cls-empty cls-empty-sm">' + S.icon("key") +
            "<strong>No batches yet</strong><span>Create a batch to get a join code students can enter.</span>" +
          "</div></td></tr>";
    return (
      '<section class="card cls-panel">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">Access <span class="slash">/</span> Join codes</div>' +
            "<h2>Join codes</h2>" +
            '<p class="cls-sub">Students on your ' + ORG_WORD + '\'s domains enter a code to join a batch. ' +
              "Rotating a code stops the old one immediately.</p>" +
          "</div>" +
        "</div>" +
        '<div class="cls-tab-body wsl-pad">' +
          '<div class="table-wrap cls-tablewrap"><table class="uni-table cls-table wsl-codes-table">' +
            "<thead><tr><th>Batch</th><th>Teacher</th><th>Join code</th><th>Status</th><th></th></tr></thead>" +
            "<tbody>" + rows + "</tbody>" +
          "</table></div>" +
        "</div>" +
      "</section>"
    );
  }

  function accountsPanel() {
    const results = state.accounts;
    let inner = "";
    if (state.accountsLoading) {
      inner = '<div class="cls-muted cls-accounts-note">Searching ' + ORG_WORD + ' accounts…</div>';
    } else if (state.accountError) {
      inner = '<div class="cls-muted cls-accounts-note">' + text(state.accountError) + "</div>";
    } else if (!state.accountsQuery) {
      inner = '<div class="cls-muted cls-accounts-note">Search by email or handle to find students and teachers on your ' + ORG_WORD + '\'s domains.</div>';
    } else if (!results.length) {
      inner = '<div class="cls-muted cls-accounts-note">No active accounts matched on this ' + ORG_WORD + '\'s domains.</div>';
    } else {
      inner = results.map(function (a) {
        return (
          '<div class="cls-account-row">' +
            '<div class="cls-who"><strong>@' + text(a.handle) + "</strong><span>" + text(a.email) + "</span></div>" +
            '<span class="cls-meta">' + S.formatCount(a.solves) + " " + S.plural(num(a.solves), "solve", "solves") + "</span>" +
            (a.staffRole
              ? '<span class="cls-role ' + (a.staffRole === "admin" ? "is-admin" : "is-teacher") + '">' +
                  text(roleLabel(a.staffRole)) + "</span>"
              : '<button class="btn btn-sm" type="button" data-act="grant-account" data-email="' + text(a.email) +
                  '">Grant teacher</button>') +
          "</div>"
        );
      }).join("");
    }
    return (
      '<section class="card cls-panel">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">Directory <span class="slash">/</span> Accounts</div>' +
            "<h2>" + text(ORG_WORD_CAP) + " accounts</h2>" +
            '<p class="cls-sub">Active accounts on your ' + ORG_WORD + '\'s email domains. Grant teacher access to an account, ' +
              "or open a batch to add it to a roster.</p>" +
          "</div>" +
        "</div>" +
        '<form class="cls-grant" data-manage-accounts-form novalidate>' +
          '<label class="field cls-grow"><span class="field-label">Search accounts</span>' +
            '<input name="q" type="search" maxlength="80" minlength="2" placeholder="Email or handle" autocomplete="off" ' +
              'data-account-input value="' + text(state.accountsQuery) + '"></label>' +
          '<button class="btn" type="submit">Search</button>' +
        "</form>" +
        '<div class="cls-tab-body wsl-pad">' +
          '<div class="cls-accounts">' +
            '<div class="cls-accounts-head"><strong>Accounts</strong>' +
              "<span>" + results.length + " shown</span></div>" +
            inner +
          "</div>" +
        "</div>" +
      "</section>"
    );
  }

  /* -------------------------------------------------------------- reporting */

  function viewReporting() {
    const list = (state.dash && state.dash.teaching) || [];
    const totals = staffTotals(list);
    const head = secHead(
      "Workspace / Reporting",
      "Reporting",
      "",
      "Aggregated engagement across your batches. Every number is derived from validated solves; export CSVs for your own records.",
      '<button class="btn" type="button" data-act="export-spaces">' + S.icon("download") + "Batches CSV</button>" +
        '<button class="btn" type="button" data-act="export-rosters">' + S.icon("download") + "Rosters CSV</button>"
    );
    const stats =
      '<section class="card cls-panel wsl-hero">' +
        statsStrip([
          { label: "Batches", value: S.formatCount(list.length) },
          { label: "Members", value: S.formatCount(totals.members) },
          { label: "Assigned labs", value: S.formatCount(totals.labs), hint: "Across batches" },
          {
            label: "Validated solves",
            value: S.formatCount(totals.solved) + " / " + S.formatCount(totals.possible),
            hint: totals.overall + "% completion",
          },
        ]) +
      "</section>";

    const spaceRows = list.length
      ? list.map(function (c) {
          const completion = clampPercent(c.completion);
          return (
            "<tr>" +
              '<td><div class="cls-who"><a class="cls-lab-link" href="#/space/' + text(c.id) + '">' + text(c.name) +
                "</a><span>" + text(c.orgName || orgName()) + "</span></div></td>" +
              '<td class="cls-muted">' + (c.teacher ? "@" + text(c.teacher.handle) : "Unassigned") + "</td>" +
              '<td class="uni-num-col">' + S.formatCount(c.memberCount) + "</td>" +
              '<td class="uni-num-col">' + S.formatCount(c.labCount) + "</td>" +
              '<td class="uni-num-col">' + S.formatCount(c.solvedCount) + " / " + S.formatCount(c.possibleCount) + "</td>" +
              '<td><div class="cls-cellbar">' + progressBar(completion) + "<b>" + completion + "%</b></div></td>" +
              '<td class="uni-num-col">' + S.formatCount(c.activeStudents) + "</td>" +
              '<td class="cls-muted">' + (c.lastActivityAt ? text(S.timeAgo(c.lastActivityAt)) : "—") + "</td>" +
            "</tr>"
          );
        }).join("")
      : '<tr><td colspan="8">' +
          '<div class="cls-empty cls-empty-sm">' + S.icon("activity") +
            "<strong>No batches yet</strong><span>Reporting fills in as soon as batches exist and students solve assigned labs.</span>" +
          "</div></td></tr>";

    const spacesPanel =
      '<section class="card cls-panel">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">Reporting <span class="slash">/</span> Batches</div>' +
            "<h2>Batch performance</h2>" +
            '<p class="cls-sub">Progress per batch, validated by solved labs. Export the batches CSV for a snapshot.</p>' +
          "</div>" +
        "</div>" +
        '<div class="cls-tab-body wsl-pad">' +
          '<div class="table-wrap cls-tablewrap"><table class="uni-table cls-table wsl-report-table">' +
            "<thead><tr>" +
              "<th>Batch</th><th>Teacher</th>" +
              '<th class="uni-num-col">Students</th>' +
              '<th class="uni-num-col">Labs</th>' +
              '<th class="uni-num-col">Validated</th>' +
              "<th>Completion</th>" +
              '<th class="uni-num-col">Active</th>' +
              "<th>Last activity</th>" +
            "</tr></thead>" +
            "<tbody>" + spaceRows + "</tbody>" +
          "</table></div>" +
        "</div>" +
      "</section>";

    return head + '<div class="cls-stack">' + stats + spacesPanel + coveragePanel() + "</div>";
  }

  function coveragePanel() {
    const map = libraryMap();
    const slugs = Object.keys(map);
    const loading = state.detailsLoading && !slugs.length && !Object.keys(state.details).length;
    let body;
    if (loading) {
      body = '<div class="cls-tab-body wsl-pad"><div class="skel" style="height:160px"></div></div>';
    } else if (state.detailsError && !slugs.length) {
      body =
        '<div class="cls-tab-body wsl-pad">' +
          '<div class="cls-catalog-error"><span>' + text(state.detailsError) +
            '</span><button class="btn btn-sm" type="button" data-act="retry-details">Retry</button></div>' +
        "</div>";
    } else if (!slugs.length) {
      body =
        '<div class="cls-tab-body wsl-pad">' +
          emptyBlock("layers", "No labs assigned", "Assign labs to a batch from Explore to see content coverage here.") +
        "</div>";
    } else {
      const rows = slugs.map(function (slug) { return map[slug]; }).sort(function (a, b) {
        if (b.spaces.length !== a.spaces.length) return b.spaces.length - a.spaces.length;
        return String(a.title).localeCompare(String(b.title));
      }).map(function (item) {
        let sum = 0;
        let solvedBy = 0;
        item.spaces.forEach(function (sp) {
          sum += sp.completion;
          solvedBy += sp.solvedBy;
        });
        const avg = clampPercent(Math.round(sum / item.spaces.length));
        return (
          "<tr>" +
            '<td><div class="cls-who"><a class="cls-lab-link" href="' + text(S.labHref({ slug: item.slug })) + '">' +
              text(item.title) + "</a><span>" + text(item.slug) + "</span></div></td>" +
            '<td class="cls-muted">' + text(S.diffLabel(item.difficulty)) + "</td>" +
            '<td class="uni-num-col">' + num(item.points) + "</td>" +
            '<td class="uni-num-col">' + item.spaces.length + "</td>" +
            '<td class="uni-num-col">' + S.formatCount(solvedBy) + "</td>" +
            '<td><div class="cls-cellbar">' + progressBar(avg) + "<b>" + avg + "%</b></div></td>" +
          "</tr>"
        );
      }).join("");
      body =
        '<div class="cls-tab-body wsl-pad">' +
          '<div class="table-wrap cls-tablewrap"><table class="uni-table cls-table wsl-report-table">' +
            "<thead><tr>" +
              "<th>Lab</th><th>Difficulty</th>" +
              '<th class="uni-num-col">Points</th>' +
              '<th class="uni-num-col">Batches</th>' +
              '<th class="uni-num-col">Validated solves</th>' +
              "<th>Avg completion</th>" +
            "</tr></thead>" +
            "<tbody>" + rows + "</tbody>" +
          "</table></div>" +
        "</div>";
    }
    return (
      '<section class="card cls-panel">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">Reporting <span class="slash">/</span> Content</div>' +
            "<h2>Content coverage</h2>" +
            '<p class="cls-sub">How every assigned lab is performing across your batches, derived from per-student solves.</p>' +
          "</div>" +
        "</div>" +
        body +
      "</section>"
    );
  }

  function csvCell(value) {
    const s = String(value === undefined || value === null ? "" : value);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function dateStamp() {
    return new Date().toISOString().slice(0, 10);
  }

  function downloadCSV(filename, rows) {
    const csv = "\ufeff" + rows.map(function (row) {
      return row.map(csvCell).join(",");
    }).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function exportSpacesCSV() {
    const list = (state.dash && state.dash.teaching) || [];
    if (!list.length) {
      S.toast("No batches to export yet.", "info");
      return;
    }
    const rows = [["Batch", "Teacher", "Students", "Labs", "Validated", "Possible", "Completion %", "Active students", "Last activity"]];
    list.forEach(function (c) {
      rows.push([
        c.name,
        c.teacher ? c.teacher.handle : "",
        num(c.memberCount),
        num(c.labCount),
        num(c.solvedCount),
        num(c.possibleCount),
        clampPercent(c.completion),
        num(c.activeStudents),
        c.lastActivityAt || "",
      ]);
    });
    downloadCSV("workspace-batches-" + dateStamp() + ".csv", rows);
    S.toast("Batches CSV exported", "ok");
  }

  function exportRostersCSV() {
    const list = (state.dash && state.dash.teaching) || [];
    if (!list.length) {
      S.toast("No batches to export yet.", "info");
      return;
    }
    const missing = list.some(function (c) { return !state.details[c.id]; });
    if (missing) {
      ensureDetails(true);
      S.toast("Loading batch rosters — try the export again in a moment.", "info");
      return;
    }
    const rows = [["Batch", "Handle", "Email", "Joined via", "Joined", "Solved", "Total", "Completion %", "XP", "Last solve"]];
    list.forEach(function (c) {
      const d = state.details[c.id] || {};
      (d.students || []).forEach(function (s) {
        rows.push([
          c.name,
          s.handle,
          s.email,
          viaLabel(s.joinedVia),
          s.joinedAt || "",
          num(s.solved),
          num(s.total),
          clampPercent(s.completion),
          num(s.xp),
          s.lastSolvedAt || "",
        ]);
      });
    });
    downloadCSV("workspace-rosters-" + dateStamp() + ".csv", rows);
    S.toast("Rosters CSV exported", "ok");
  }

  /* ---------------------------------------------------------------- dialogs */

  function openSpaceForm(modeName) {
    const editing = modeName === "edit";
    if (editing && (!state.detail || !state.detail.class)) return;
    const dash = state.dash || {};
    const c = editing ? state.detail.class : null;
    const me = (S.currentUser && S.currentUser()) || {};
    const staff = (dash.orgStaff || []).filter(function (m) { return m && m.userId; });
    let canAssign = false;
    if (editing) canAssign = c.myRole === "admin" || Boolean(dash.platformAdmin);
    else canAssign = Boolean(dash.staff && dash.staff.role === "admin" && staff.length);
    let teacherField = "";
    if (canAssign && staff.length) {
      let options = "";
      if (editing) options += '<option value="">Unassigned</option>';
      const current = editing ? (c.teacher ? c.teacher.userId : "") : (me.id || "");
      staff.forEach(function (m) {
        const selected = m.userId === current ? " selected" : "";
        options += '<option value="' + text(m.userId) + '"' + selected + ">" +
          text("@" + m.handle + " · " + m.email + " (" + roleLabel(m.role) + ")") + "</option>";
      });
      teacherField =
        '<div class="field">' +
          '<label class="field-label" for="wsl-teacher">Batch teacher</label>' +
          '<select id="wsl-teacher" name="teacherId">' + options + "</select>" +
          '<span class="field-help">Only ' + ORG_WORD + ' teachers and admins can own a batch.</span>' +
        "</div>";
    }
    const title = editing ? "Edit batch" : "Create a batch";
    const lead = editing
      ? "Update the batch details. Progress always stays derived from solved labs."
      : "Add a batch for your organization. Auto-roster enrolls every account on your domains, or share the join code.";
    const autoChecked = editing ? Boolean(c.autoRoster) : true;
    const autoField =
      '<label class="field-check" for="wsl-auto">' +
        '<input id="wsl-auto" name="autoRoster" type="checkbox"' + (autoChecked ? " checked" : "") + ">" +
        "<span><strong>Auto-roster my organization</strong>" +
        "<em>Every active account on your organization's email domains joins automatically. Removed students stay out until re-added.</em></span>" +
      "</label>";
    const dialog = S.openDialog(
      '<div class="eyebrow">' + text(LAUNCHER_LABEL) + " batches</div>" +
      "<h3>" + title + "</h3>" +
      "<p>" + lead + "</p>" +
      '<form class="modal-form" data-class-form novalidate>' +
        '<div class="field">' +
          '<label class="field-label" for="wsl-name">Batch name</label>' +
          '<input id="wsl-name" name="name" type="text" minlength="2" maxlength="120" required autocomplete="off" ' +
            'placeholder="Web Security — Fall 2026" value="' + text(editing ? c.name : "") + '">' +
        "</div>" +
        '<div class="field">' +
          '<label class="field-label" for="wsl-desc">Description <span class="field-opt">optional</span></label>' +
          '<textarea id="wsl-desc" name="description" maxlength="1000" rows="3" ' +
            'placeholder="What the batch covers and which labs are expected.">' +
            text(editing ? (c.description || "") : "") + "</textarea>" +
        "</div>" +
        teacherField +
        autoField +
        '<div class="form-msg" data-class-msg role="alert" aria-live="polite"></div>' +
        '<div class="modal-actions">' +
          '<button class="btn" type="button" data-dialog-cancel>Cancel</button>' +
          '<button class="btn btn-primary" type="submit">' + (editing ? "Save changes" : "Create batch") + "</button>" +
        "</div>" +
      "</form>"
    );
    S.icons(dialog.card);
    const cancel = dialog.card.querySelector("[data-dialog-cancel]");
    if (cancel) cancel.addEventListener("click", function () { dialog.close(); });
    const form = dialog.card.querySelector("[data-class-form]");
    if (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        submitSpaceForm(form, dialog, modeName);
      });
    }
  }

  async function submitSpaceForm(form, dialog, modeName) {
    const editing = modeName === "edit";
    const msg = form.querySelector("[data-class-msg]");
    const btn = form.querySelector('button[type="submit"]');
    const data = new FormData(form);
    const body = {
      name: String(data.get("name") || "").trim(),
      description: String(data.get("description") || "").trim(),
      autoRoster: Boolean(data.get("autoRoster")),
    };
    const teacherEl = form.querySelector('[name="teacherId"]');
    if (teacherEl) body.teacherId = String(data.get("teacherId") || "");
    clearMsg(msg);
    const label = editing ? "Save changes" : "Create batch";
    setBusy(btn, true, editing ? "Saving…" : "Creating…");
    try {
      if (editing) {
        const c = state.detail.class;
        const summary = await S.api("/api/classes/" + encodeURIComponent(c.id), {
          method: "PUT",
          body: JSON.stringify(body),
        });
        dialog.close();
        if (state.detail && state.detail.class.id === c.id) {
          state.detail.class = Object.assign({}, state.detail.class, summary, { myRole: state.detail.class.myRole });
          state.details[c.id] = state.detail;
        }
        S.toast("Batch updated", "ok");
        await refreshDashboard();
        render();
      } else {
        const summary = await S.api("/api/classes", {
          method: "POST",
          body: JSON.stringify(body),
        });
        dialog.close();
        S.toast("Batch created", "ok");
        await refreshDashboard();
        await refreshBoard();
        const id = summary && summary.id ? summary.id : "";
        if (id) {
          const target = "#/space/" + id;
          state.detailTab = "overview";
          if (window.location.hash === target) {
            state.spaceId = "";
            onRoute();
          } else {
            window.location.hash = target;
          }
        } else {
          render();
        }
      }
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not save the batch.");
      setBusy(btn, false, label);
    }
  }

  function openJoinDialog() {
    const dialog = S.openDialog(
      '<div class="eyebrow">' + text(LAUNCHER_LABEL) + " batches</div>" +
      "<h3>Join a batch</h3>" +
      "<p>Enter the join code your teacher shared. Your progress validates automatically from solved labs.</p>" +
      '<form class="modal-form" data-join-dialog-form novalidate>' +
        '<div class="field">' +
          '<label class="field-label" for="wsl-join-code">Join code</label>' +
          '<input id="wsl-join-code" name="code" type="text" maxlength="12" placeholder="8-character code" ' +
            'autocomplete="off" spellcheck="false" required>' +
          '<span class="field-help">Codes are not case sensitive; whitespace and dashes are ignored.</span>' +
        "</div>" +
        '<div class="form-msg" data-join-dialog-msg role="alert" aria-live="polite"></div>' +
        '<div class="modal-actions">' +
          '<button class="btn" type="button" data-dialog-cancel>Cancel</button>' +
          '<button class="btn btn-primary" type="submit">Join batch</button>' +
        "</div>" +
      "</form>"
    );
    S.icons(dialog.card);
    const cancel = dialog.card.querySelector("[data-dialog-cancel]");
    if (cancel) cancel.addEventListener("click", function () { dialog.close(); });
    const form = dialog.card.querySelector("[data-join-dialog-form]");
    if (form) {
      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        const msg = form.querySelector("[data-join-dialog-msg]");
        clearMsg(msg);
        const input = form.querySelector('input[name="code"]');
        const code = String((input && input.value) || "").trim();
        const btn = form.querySelector('button[type="submit"]');
        const id = await joinWithCode(code, msg, btn, "Join batch");
        if (!id) return;
        dialog.close();
        const target = "#/space/" + id;
        if (window.location.hash === target) {
          state.spaceId = "";
          onRoute();
        } else {
          window.location.hash = target;
        }
      });
    }
  }

  /* ------------------------------------------------------------------- data */

  async function loadDashboard() {
    state.dashLoading = true;
    state.dashError = "";
    render();
    try {
      state.dash = await S.api("/api/classes");
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403)) {
        state.dash = { staff: null, organization: null, platformAdmin: false, teaching: [], enrolled: [], orgStaff: [] };
      } else {
        state.dashError = err.message || "Could not load your workspace.";
      }
    } finally {
      state.dashLoading = false;
    }
    if (state.dash) {
      onRoute();
      if (hasWorkspace() && !state.board && !state.boardLoading) loadLeaderboard();
    } else {
      render();
    }
  }

  async function refreshDashboard() {
    try {
      const data = await S.api("/api/classes");
      if (data) state.dash = data;
    } catch (err) {
      /* keep the last known workspace; the next mutation refetches */
    }
  }

  async function loadLeaderboard() {
    if (state.boardLoading) return;
    if (state.dash && !hasWorkspace()) return;
    state.boardLoading = true;
    state.boardError = "";
    try {
      state.board = await S.api("/api/classes/leaderboard");
      state.boardError = "";
    } catch (err) {
      state.boardError = err.message || "Could not load the leaderboard.";
    } finally {
      state.boardLoading = false;
    }
    render();
  }

  async function loadBoards() {
    if (state.boardsLoading) return;
    state.boardsLoading = true;
    state.boardsError = "";
    try {
      state.boards = await S.api("/api/universities");
    } catch (err) {
      state.boardsError = err.message || "Could not load the rankings.";
    } finally {
      state.boardsLoading = false;
    }
    if (!hasWorkspace() || state.view === "rankings") render();
  }

  async function submitApply(form) {
    const msg = form.querySelector("[data-wsl-apply-msg]");
    const btn = form.querySelector("[data-wsl-apply-submit]");
    function say(kind, message) {
      if (!msg) return;
      msg.className = "form-msg span-2" + (kind ? " " + kind + " show" : "");
      msg.textContent = message || "";
    }
    say("", "");
    const data = new FormData(form);
    const payload = {
      name: String(data.get("name") || "").trim(),
      kind: LAUNCHER_KIND,
      country: String(data.get("country") || "").trim(),
      domain: String(data.get("domain") || "").trim(),
      contactName: String(data.get("contactName") || "").trim(),
      contactEmail: String(data.get("contactEmail") || "").trim(),
      seats: Number(data.get("seats") || 0),
      message: String(data.get("message") || "").trim(),
    };
    if (!payload.name || !payload.domain || !payload.contactEmail) {
      say("bad", "Organization name, email domain and contact email are required.");
      return;
    }
    setBusy(btn, true, "Sending…");
    try {
      const result = await S.api("/api/universities/apply", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      form.reset();
      say("ok", (result && result.message) ||
        "Your seat request is in. Our team replies from the billing address you shared.");
      S.toast("Seat request sent", "ok");
      if (msg && msg.scrollIntoView) msg.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (err) {
      say("bad", err.message || "The request could not be sent. Try again in a moment.");
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.innerHTML = "Send seat request" + S.icon("arrowRight");
      }
    }
  }

  async function refreshBoard() {
    try {
      const data = await S.api("/api/classes/leaderboard");
      if (data) state.board = data;
    } catch (err) {
      /* keep the last known board */
    }
  }

  async function ensureCatalog() {
    if (state.catalog || state.catalogLoading) return;
    state.catalogLoading = true;
    state.catalogError = "";
    try {
      const res = await S.api("/api/labs?limit=100");
      state.catalog = (res && res.items) || [];
    } catch (err) {
      state.catalogError = err.message || "Could not load the lab catalog.";
    } finally {
      state.catalogLoading = false;
    }
    if (needsCatalog()) render();
  }

  function ensureDetails(force) {
    if (!isStaff() || state.detailsLoading) return;
    if (force) {
      state.detailsError = "";
      state.detailTried = {};
    }
    const missing = spaces().map(function (c) { return c.id; }).filter(function (id) {
      return !state.details[id] && !state.detailTried[id];
    });
    if (!missing.length) return;
    state.detailsLoading = true;
    state.detailsError = "";
    missing.forEach(function (id) { state.detailTried[id] = true; });
    Promise.all(missing.map(function (id) {
      return S.api("/api/classes/" + encodeURIComponent(id)).then(function (d) {
        state.details[id] = d;
        state.detailTried[id] = true;
        return null;
      }).catch(function (err) {
        return err || new Error("failed");
      });
    })).then(function (results) {
      state.detailsLoading = false;
      const failed = results.filter(Boolean).length;
      if (failed) state.detailsError = "Some batch details could not load.";
      if (state.view === "library" || state.view === "reporting") render();
    });
  }

  function openSpace(id) {
    if (!id) return;
    state.spaceId = id;
    state.detailError = "";
    state.accounts = [];
    state.accountsFor = "";
    state.accountsQuery = "";
    state.accountError = "";
    state.focusAccounts = false;
    state.labFilter = "";
    if (!isStaff()) {
      state.detail = null;
      state.detailLoading = false;
      render();
      return;
    }
    if (state.details[id]) {
      state.detail = state.details[id];
      state.detailLoading = false;
      render();
      return;
    }
    state.detail = null;
    state.detailLoading = true;
    render();
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    S.api("/api/classes/" + encodeURIComponent(id)).then(function (data) {
      if (state.spaceId !== id) return;
      state.detail = data;
      state.details[id] = data;
      state.detailTried[id] = true;
      state.detailLoading = false;
      render();
    }).catch(function (err) {
      if (state.spaceId !== id) return;
      state.detailLoading = false;
      state.detailError = err.message || "Could not load this batch.";
      render();
    });
  }

  async function refreshDetail() {
    const id = state.spaceId;
    if (!id || !isStaff()) return;
    let failed = "";
    try {
      const data = await S.api("/api/classes/" + encodeURIComponent(id));
      state.details[id] = data;
      state.detailTried[id] = true;
      if (state.spaceId === id) {
        state.detail = data;
        state.detailError = "";
      }
    } catch (err) {
      failed = err.message || "Could not refresh the batch.";
    }
    await Promise.all([refreshDashboard(), refreshBoard()]);
    render();
    if (failed) S.toast(failed, "bad");
  }

  /* ---------------------------------------------------------------- routing */

  function onRoute() {
    const route = parseHash();
    let view = route.view;
    if (state.dash && !isStaff() && (view === "manage" || view === "reporting")) {
      view = "overview";
      if (window.location.hash && window.location.hash !== "#/overview") {
        try {
          window.history.replaceState(null, "", "#/overview");
        } catch (err) {
          window.location.hash = "#/overview";
        }
      }
    }
    const nextId = view === "space" ? route.id : "";
    const prevId = state.spaceId;
    const prevView = state.view;
    const nextTab = view === "space" ? (route.tab || "overview") : "";
    const routeKey = view + "|" + nextId;
    const changed = routeKey !== state.lastRouteKey;

    if (nextId !== prevId) {
      state.detail = null;
      state.detailError = "";
      state.detailLoading = false;
      state.labFilter = "";
    }
    if (changed) {
      state.accounts = [];
      state.accountsFor = "";
      state.accountsQuery = "";
      state.accountError = "";
      state.accountsLoading = false;
      state.focusAccounts = false;
    }
    state.view = view;
    state.spaceId = nextId;
    if (view === "space") state.detailTab = nextTab;
    state.lastRouteKey = routeKey;

    if (view === "space" && nextId) {
      if (nextId !== prevId || (isStaff() && !state.detail && !state.detailError)) {
        openSpace(nextId);
      } else {
        render();
      }
    } else {
      render();
    }
    syncLoads();
    if (changed && document.scrollingElement) {
      document.scrollingElement.scrollTop = 0;
    }
    if (changed && prevView !== view && (view === "library" || view === "reporting")) {
      ensureDetails();
    }
  }

  /* --------------------------------------------------------------- accounts */

  function patchSpaceFromSummary(id, summary) {
    if (!id || !summary) return;
    if (state.detail && state.detail.class && state.detail.class.id === id) {
      state.detail.class = Object.assign({}, state.detail.class, summary, { myRole: state.detail.class.myRole });
      state.details[id] = state.detail;
    } else if (state.details[id] && state.details[id].class) {
      state.details[id].class = Object.assign({}, state.details[id].class, summary, { myRole: state.details[id].class.myRole });
    }
  }

  async function joinWithCode(code, msg, btn, label) {
    if (!code) {
      showMsg(msg, "bad", "Enter the join code your teacher shared.");
      return "";
    }
    setBusy(btn, true, "Joining…");
    try {
      const res = await S.api("/api/classes/join", {
        method: "POST",
        body: JSON.stringify({ code: code }),
      });
      S.toast((res && res.message) || "Joined the batch", "ok");
      delete state.details[state.spaceId];
      delete state.detailTried[state.spaceId];
      await Promise.all([refreshDashboard(), refreshBoard()]);
      if (S.hydrateShell) S.hydrateShell();
      return (res && res.class && res.class.id) || "";
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not join the batch.");
      setBusy(btn, false, label || "Join batch");
      return "";
    }
  }

  async function joinFromForm(form) {
    const msg = root.querySelector("[data-join-msg]");
    clearMsg(msg);
    const input = form.querySelector('input[name="code"]');
    const code = String((input && input.value) || "").trim();
    const btn = form.querySelector('button[type="submit"]');
    const id = await joinWithCode(code, msg, btn, "Join batch");
    if (!id) return;
    render();
  }

  async function leaveSpace(id, name) {
    if (!id) return;
    if (!window.confirm("Leave " + (name ? '"' + name + '"' : "this batch") +
      "? You can rejoin with the join code while the batch is active.")) return;
    await S.api("/api/classes/" + encodeURIComponent(id) + "/leave", { method: "POST" });
    S.toast("Left the batch", "ok");
    delete state.details[id];
    delete state.detailTried[id];
    await Promise.all([refreshDashboard(), refreshBoard()]);
    if (S.hydrateShell) S.hydrateShell();
    if (state.spaceId === id) {
      state.spaceId = "";
      state.detail = null;
      const target = "#/spaces";
      if (window.location.hash === target) {
        onRoute();
      } else {
        window.location.hash = target;
      }
    } else {
      render();
    }
  }

  async function grantTeacher(form) {
    const msg = root.querySelector("[data-grant-msg]");
    clearMsg(msg);
    const email = String(new FormData(form).get("email") || "").trim();
    if (!email) {
      showMsg(msg, "bad", "Enter the account's " + ORG_WORD + " email address.");
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "Granting…");
    try {
      const member = await S.api("/api/org/staff", {
        method: "POST",
        body: JSON.stringify({ email: email, role: "teacher" }),
      });
      S.toast("Teacher access granted to @" + ((member && member.handle) || email), "ok");
      await refreshDashboard();
      render();
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not grant teacher access.");
      setBusy(btn, false, "Grant teacher access");
    }
  }

  async function revokeTeacher(userId, handle) {
    if (!userId) return;
    if (!window.confirm("Revoke teacher access for " + (handle ? "@" + handle : "this account") +
      "? Their batches are reassigned to you; solved progress is unchanged.")) return;
    await S.api("/api/org/staff/" + encodeURIComponent(userId), { method: "DELETE" });
    S.toast("Teacher access revoked", "ok");
    await refreshDashboard();
    render();
  }

  async function searchOrgAccounts(q) {
    const dash = state.dash || {};
    if (!dash.staff || dash.staff.role !== "admin") return;
    state.accountsQuery = q;
    if (q.length < 2) {
      state.accounts = [];
      state.accountsLoading = false;
      state.accountError = "Type at least 2 characters to search " + ORG_WORD + " accounts.";
      state.focusAccounts = true;
      render();
      return;
    }
    state.accountsLoading = true;
    state.accountError = "";
    state.focusAccounts = true;
    render();
    try {
      const res = await S.api("/api/org/accounts?q=" + encodeURIComponent(q));
      state.accounts = (res && res.items) || [];
    } catch (err) {
      state.accounts = [];
      state.accountError = err.message || "Search failed. Try again.";
    } finally {
      state.accountsLoading = false;
      state.focusAccounts = true;
      render();
    }
  }

  async function grantAccount(email) {
    if (!email) return;
    const member = await S.api("/api/org/staff", {
      method: "POST",
      body: JSON.stringify({ email: email, role: "teacher" }),
    });
    S.toast("Teacher access granted to @" + ((member && member.handle) || email), "ok");
    await refreshDashboard();
    if (state.view === "manage" && state.accountsQuery.length >= 2) {
      await searchOrgAccounts(state.accountsQuery);
    } else {
      render();
    }
  }

  /* --------------------------------------------------------------- actions */

  function switchSpaceTab(tab) {
    if (SPACE_TABS.indexOf(tab) === -1) return;
    if (state.detailTab === tab) return;
    state.detailTab = tab;
    const id = state.spaceId;
    const target = "#/space/" + id + (tab === "overview" ? "" : "/" + tab);
    if (window.location.hash !== target) window.location.hash = target;
    onRoute();
  }

  async function toggleActive() {
    const d = state.detail;
    if (!d || !d.class) return;
    const c = d.class;
    const next = !c.isActive;
    const summary = await S.api("/api/classes/" + encodeURIComponent(c.id), {
      method: "PUT",
      body: JSON.stringify({ name: c.name, description: c.description || "", isActive: next }),
    });
    patchSpaceFromSummary(c.id, summary);
    S.toast(next ? "Batch activated" : "Batch paused", "ok");
    await refreshDashboard();
    render();
  }

  async function deleteSpace() {
    const d = state.detail;
    if (!d || !d.class) return;
    const c = d.class;
    if (!window.confirm('Delete "' + c.name + '"? Students lose this batch and its progress view. ' +
      "Solved labs stay on their accounts.")) return;
    await S.api("/api/classes/" + encodeURIComponent(c.id), { method: "DELETE" });
    S.toast("Batch deleted", "ok");
    delete state.details[c.id];
    delete state.detailTried[c.id];
    state.detail = null;
    state.detailError = "";
    await Promise.all([refreshDashboard(), refreshBoard()]);
    const target = "#/spaces";
    if (window.location.hash === target) {
      state.spaceId = "";
      onRoute();
    } else {
      window.location.hash = target;
    }
  }

  async function rotateCodeFor(id) {
    if (!id) return;
    if (!window.confirm("Generate a new join code? The current code stops working immediately.")) return;
    const summary = await S.api("/api/classes/" + encodeURIComponent(id) + "/code", { method: "POST" });
    patchSpaceFromSummary(id, summary);
    S.toast("Join code rotated", "ok");
    await refreshDashboard();
    render();
  }

  async function copyCode(code) {
    if (!code) return;
    try {
      await S.copyText(code);
      S.toast("Join code copied", "ok");
    } catch (err) {
      S.toast("Copy failed — select the code and copy it manually.", "bad");
    }
  }

  async function addMember(form) {
    const id = state.spaceId;
    if (!id || !isStaff()) return;
    const msg = root.querySelector("[data-member-msg]");
    clearMsg(msg);
    const email = String(new FormData(form).get("email") || "").trim();
    if (!email) {
      showMsg(msg, "bad", "Enter the student's " + ORG_WORD + " email address.");
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "Adding…");
    try {
      const res = await S.api("/api/classes/" + encodeURIComponent(id) + "/members", {
        method: "POST",
        body: JSON.stringify({ email: email }),
      });
      S.toast((res && res.message) || "Student added", "ok");
      await refreshDetail();
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not add the student.");
      setBusy(btn, false, "Add to batch");
    }
  }

  async function searchSpaceAccounts(q) {
    const id = state.spaceId;
    if (!id || !isStaff()) return;
    if (q.length < 2) {
      state.accountsFor = id;
      state.accounts = [];
      state.accountsQuery = q;
      state.accountsLoading = false;
      state.accountError = "Type at least 2 characters to search " + ORG_WORD + " accounts.";
      state.focusAccounts = true;
      render();
      return;
    }
    state.accountsFor = id;
    state.accountsQuery = q;
    state.accountsLoading = true;
    state.accountError = "";
    state.focusAccounts = true;
    render();
    try {
      const res = await S.api("/api/org/accounts?q=" + encodeURIComponent(q));
      if (state.spaceId !== id) return;
      state.accounts = (res && res.items) || [];
    } catch (err) {
      if (state.spaceId !== id) return;
      state.accounts = [];
      state.accountError = err.message || "Search failed. Try again.";
    } finally {
      if (state.spaceId === id) {
        state.accountsLoading = false;
        state.focusAccounts = true;
        render();
      }
    }
  }

  async function addAccountByEmail(email) {
    const id = state.spaceId;
    if (!id || !email) return;
    const res = await S.api("/api/classes/" + encodeURIComponent(id) + "/members", {
      method: "POST",
      body: JSON.stringify({ email: email }),
    });
    state.accounts = [];
    state.accountsFor = "";
    state.accountsQuery = "";
    state.accountError = "";
    S.toast((res && res.message) || "Student added", "ok");
    await refreshDetail();
  }

  async function removeMember(userId, handle) {
    const id = state.spaceId;
    if (!id || !userId) return;
    if (!window.confirm("Remove " + (handle ? "@" + handle : "this student") +
      " from the batch? Their solved labs stay on their account.")) return;
    await S.api("/api/classes/" + encodeURIComponent(id) + "/members/" + encodeURIComponent(userId), {
      method: "DELETE",
    });
    S.toast("Student removed", "ok");
    await refreshDetail();
  }

  async function addLab(form) {
    const id = state.spaceId;
    if (!id || !isStaff()) return;
    const msg = root.querySelector("[data-lab-msg]");
    clearMsg(msg);
    const slug = String(new FormData(form).get("slug") || "").trim();
    if (!slug) {
      showMsg(msg, "bad", "Choose a lab to assign.");
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "Assigning…");
    try {
      await S.api("/api/classes/" + encodeURIComponent(id) + "/labs", {
        method: "POST",
        body: JSON.stringify({ slug: slug }),
      });
      S.toast("Lab assigned to the batch", "ok");
      await refreshDetail();
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not assign the lab.");
      setBusy(btn, false, "Assign lab");
    }
  }

  async function removeLab(slug) {
    const id = state.spaceId;
    if (!id || !slug) return;
    if (!window.confirm("Remove " + slug + " from this batch? Progress on other labs is unchanged.")) return;
    await S.api("/api/classes/" + encodeURIComponent(id) + "/labs/" + encodeURIComponent(slug), {
      method: "DELETE",
    });
    S.toast("Lab removed", "ok");
    await refreshDetail();
  }

  async function assignFromExplore(form) {
    const msg = root.querySelector("[data-assign-msg]");
    clearMsg(msg);
    const slug = form.getAttribute("data-slug") || "";
    const title = form.getAttribute("data-title") || slug;
    const select = form.querySelector('select[name="classId"]');
    const classId = select ? select.value : "";
    if (!classId) {
      showMsg(msg, "warn", "Choose a batch before assigning " + title + ".");
      if (select) select.focus();
      return;
    }
    if (!slug) return;
    const btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "Assigning…");
    try {
      await S.api("/api/classes/" + encodeURIComponent(classId) + "/labs", {
        method: "POST",
        body: JSON.stringify({ slug: slug }),
      });
      let assignedName = "";
      const list = (state.dash && state.dash.teaching) || [];
      list.forEach(function (c) { if (c.id === classId) assignedName = c.name; });
      delete state.details[classId];
      delete state.detailTried[classId];
      if (state.detail && state.detail.class && state.detail.class.id === classId) {
        await refreshDetail();
      } else {
        await Promise.all([refreshDashboard(), refreshBoard()]);
        render();
      }
      const fresh = root.querySelector("[data-assign-msg]");
      showMsg(fresh, "ok", "Assigned " + title + (assignedName ? " to " + assignedName : "") + ".");
      S.toast("Lab assigned" + (assignedName ? " to " + assignedName : ""), "ok");
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not assign the lab.");
      setBusy(btn, false, "Assign");
    }
  }

  /* ---------------------------------------------------------------- events */

  root.addEventListener("click", function (event) {
    const btn = event.target.closest("[data-act]");
    if (!btn || !root.contains(btn)) return;
    switch (btn.getAttribute("data-act")) {
      case "retry-dash":
        loadDashboard();
        return;
      case "retry-board":
        state.boardError = "";
        state.board = null;
        loadLeaderboard();
        return;
      case "retry-boards":
        state.boardsError = "";
        state.boards = null;
        state.boardsLoading = false;
        render();
        return;
      case "request-seats": {
        const apply = root.querySelector("[data-wsl-apply]");
        if (apply && apply.scrollIntoView) apply.scrollIntoView({ behavior: "smooth", block: "start" });
        const field = root.querySelector("#wsl-apply-name");
        if (field) field.focus({ preventScroll: true });
        return;
      }
      case "retry-catalog":
        state.catalogError = "";
        ensureCatalog();
        return;
      case "retry-details":
        ensureDetails(true);
        return;
      case "retry-space":
        if (state.spaceId) openSpace(state.spaceId);
        return;
      case "refresh-board":
        guard(btn, function () {
          return refreshBoard().then(function () {
            render();
            S.toast("Leaderboard refreshed", "ok");
          });
        });
        return;
      case "new-space":
        openSpaceForm("create");
        return;
      case "edit-space":
        guard(btn, function () { return openSpaceForm("edit"); });
        return;
      case "toggle-active":
        guard(btn, toggleActive);
        return;
      case "delete-space":
        guard(btn, deleteSpace);
        return;
      case "copy-code":
        guard(btn, function () { return copyCode(btn.getAttribute("data-code") || ""); });
        return;
      case "rotate-code":
        guard(btn, function () { return rotateCodeFor(btn.getAttribute("data-id") || ""); });
        return;
      case "remove-member":
        guard(btn, function () {
          return removeMember(btn.getAttribute("data-id") || "", btn.getAttribute("data-handle") || "");
        });
        return;
      case "remove-lab":
        guard(btn, function () { return removeLab(btn.getAttribute("data-slug") || ""); });
        return;
      case "add-account":
        guard(btn, function () { return addAccountByEmail(btn.getAttribute("data-email") || ""); });
        return;
      case "grant-account":
        guard(btn, function () { return grantAccount(btn.getAttribute("data-email") || ""); });
        return;
      case "revoke-teacher":
        guard(btn, function () {
          return revokeTeacher(btn.getAttribute("data-id") || "", btn.getAttribute("data-handle") || "");
        });
        return;
      case "join-space":
        openJoinDialog();
        return;
      case "leave-space":
        guard(btn, function () {
          return leaveSpace(btn.getAttribute("data-id") || "", btn.getAttribute("data-name") || "");
        });
        return;
      case "tab":
        switchSpaceTab(btn.getAttribute("data-tab") || "");
        return;
      case "export-spaces":
        guard(btn, function () { exportSpacesCSV(); });
        return;
      case "export-rosters":
        guard(btn, function () { exportRostersCSV(); });
        return;
      default:
        return;
    }
  });

  root.addEventListener("submit", function (event) {
    const form = event.target;
    if (!form || !form.matches) return;
    if (form.matches("[data-join-form]")) {
      event.preventDefault();
      joinFromForm(form);
      return;
    }
    if (form.matches("[data-grant-form]")) {
      event.preventDefault();
      grantTeacher(form);
      return;
    }
    if (form.matches("[data-member-form]")) {
      event.preventDefault();
      addMember(form);
      return;
    }
    if (form.matches("[data-account-form]")) {
      event.preventDefault();
      const q = String(new FormData(form).get("q") || "").trim();
      searchSpaceAccounts(q);
      return;
    }
    if (form.matches("[data-manage-accounts-form]")) {
      event.preventDefault();
      const q = String(new FormData(form).get("q") || "").trim();
      searchOrgAccounts(q);
      return;
    }
    if (form.matches("[data-lab-form]")) {
      event.preventDefault();
      addLab(form);
      return;
    }
    if (form.matches("[data-assign-form]")) {
      event.preventDefault();
      assignFromExplore(form);
      return;
    }
    if (form.matches("[data-wsl-apply-form]")) {
      event.preventDefault();
      submitApply(form);
    }
  });

  root.addEventListener("input", function (event) {
    const target = event.target;
    if (!target || !target.matches) return;
    if (target.matches("[data-wsl-rank-q]")) {
      state.rankQuery = target.value || "";
      updateRankings();
      return;
    }
    if (target.matches("[data-wsl-explore-q]")) {
      state.exploreQuery = target.value || "";
      updateExploreBody();
      return;
    }
    if (target.matches("[data-lab-filter]")) {
      state.labFilter = target.value || "";
      const select = root.querySelector("[data-lab-select]");
      if (select && state.detail) {
        const assigned = {};
        (state.detail.labs || []).forEach(function (lab) { assigned[lab.slug] = true; });
        select.innerHTML = labOptions(assigned);
      }
    }
  });

  root.addEventListener("change", function (event) {
    const target = event.target;
    if (!target || !target.matches) return;
    if (target.matches("[data-wsl-explore-diff]")) {
      state.exploreDifficulty = target.value || "";
      updateExploreBody();
      return;
    }
    if (target.matches("[data-wsl-explore-cat]")) {
      state.exploreCategory = target.value || "";
      updateExploreBody();
    }
  });

  window.addEventListener("hashchange", function () {
    if (!state.dash) return;
    onRoute();
  });

  /* ------------------------------------------------------------------- boot */

  loadDashboard();
})();
