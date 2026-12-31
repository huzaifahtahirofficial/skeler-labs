/* ==========================================================================
   Skeler Labs — classes.js
   University batches with progress validated from solved labs. University
   admins appoint teachers and manage staff; teachers create batches, attach
   labs and track rosters; students join by code or roster add. Every number
   comes from real solves through /api/classes — nothing is marked by hand.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("classes");

  const root = document.querySelector("[data-cls-root]");
  if (!root) return;

  const state = {
    dash: null,
    dashLoading: true,
    dashError: "",
    detailId: idFromHash(),
    detail: null,
    detailLoading: false,
    detailError: "",
    tab: "students",
    catalog: null,
    catalogLoading: false,
    catalogError: "",
    labFilter: "",
    accounts: [],
    accountsFor: "",
    accountsQuery: "",
    accountsLoading: false,
    accountError: "",
    focusAccounts: false,
  };

  function idFromHash() {
    const match = /^#\/?class\/([0-9a-fA-F-]{36})\/?$/.exec(window.location.hash || "");
    return match ? match[1].toLowerCase() : "";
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

  function roleLabel(role) {
    if (role === "admin") return "University admin";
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

  function stateBadge(active) {
    return (
      '<span class="cls-state' + (active ? " is-on" : " is-off") + '">' +
        '<span class="dot' + (active ? " ok" : " bad") + '"></span>' +
        (active ? "Active" : "Paused") +
      "</span>"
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

  /* ------------------------------------------------------------- dashboard */

  function renderDashboard() {
    if (state.dashLoading && !state.dash) {
      return (
        '<div class="cls-stack">' +
          '<div class="card"><div class="skel" style="height:150px"></div></div>' +
          '<div class="card"><div class="skel" style="height:230px"></div></div>' +
        "</div>"
      );
    }
    if (state.dashError && !state.dash) {
      return (
        '<div class="card cls-error">' +
          S.icon("alert") +
          "<strong>Batches could not load</strong>" +
          "<span>" + text(state.dashError) + "</span>" +
          '<button class="btn btn-sm" type="button" data-act="retry-dash">Try again</button>' +
        "</div>"
      );
    }
    const dash = state.dash || {};
    const parts = [];
    if (dash.staff) {
      parts.push(staffPanel(dash));
      parts.push(teachingSection(dash));
      if (dash.canAdmin && dash.orgStaff && dash.orgStaff.length) {
        parts.push(orgStaffPanel(dash));
      }
    } else if (dash.platformAdmin) {
      parts.push(platformPanel(dash));
      parts.push(teachingSection(dash));
    }
    parts.push(studentSection(dash));
    return '<div class="cls-stack">' + parts.join("") + "</div>";
  }

  function staffPanel(dash) {
    const org = dash.organization || {};
    const classes = dash.teaching || [];
    let students = 0;
    let labs = 0;
    let solved = 0;
    let possible = 0;
    classes.forEach(function (c) {
      students += num(c.memberCount);
      labs += num(c.labCount);
      solved += num(c.solvedCount);
      possible += num(c.possibleCount);
    });
    const overall = possible > 0 ? Math.round((solved * 100) / possible) : 0;
    return (
      '<section class="card cls-panel">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">' + text(roleLabel(dash.staff.role)) + ' <span class="slash">/</span> ' +
              text(org.kind === "company" ? "Company" : "University") + "</div>" +
            "<h2>" + text(org.name || dash.staff.orgName || "") + "</h2>" +
            '<p class="cls-sub">' +
              (dash.staff.role === "admin"
                ? "Every batch in your organization, with progress validated straight from solved labs."
                : "Batches assigned to you, with progress validated straight from solved labs.") +
            "</p>" +
          "</div>" +
          '<div class="cls-panel-actions">' +
            '<button class="btn btn-primary" type="button" data-act="create-class">' +
              S.icon("userPlus") + "Create batch</button>" +
          "</div>" +
        "</div>" +
        statsStrip([
          { label: "Batches", value: S.formatCount(classes.length) },
          { label: "Students", value: S.formatCount(students) },
          { label: "Assigned labs", value: S.formatCount(labs), hint: "Across batches" },
          {
            label: "Validated solves",
            value: S.formatCount(solved) + " / " + S.formatCount(possible),
            hint: overall + "% completion",
          },
        ]) +
      "</section>"
    );
  }

  function platformPanel(dash) {
    const classes = dash.teaching || [];
    let students = 0;
    let solved = 0;
    let possible = 0;
    classes.forEach(function (c) {
      students += num(c.memberCount);
      solved += num(c.solvedCount);
      possible += num(c.possibleCount);
    });
    const overall = possible > 0 ? Math.round((solved * 100) / possible) : 0;
    return (
      '<section class="card cls-panel">' +
        '<div class="cls-panel-head">' +
          "<div>" +
            '<div class="eyebrow">Platform <span class="slash">/</span> Batches</div>' +
            "<h2>All university batches</h2>" +
            '<p class="cls-sub">Every batch across every organization. Open a batch to manage its roster, labs and join code.</p>' +
          "</div>" +
        "</div>" +
        statsStrip([
          { label: "Batches", value: S.formatCount(classes.length) },
          { label: "Students", value: S.formatCount(students) },
          {
            label: "Validated solves",
            value: S.formatCount(solved) + " / " + S.formatCount(possible),
            hint: overall + "% completion",
          },
        ]) +
      "</section>"
    );
  }

  function teachingSection(dash) {
    const list = dash.teaching || [];
    const adminView = dash.staff && dash.staff.role === "admin";
    let heading = "All batches";
    if (adminView) heading = "Organization batches";
    else if (dash.staff) heading = "Your batches";
    let body;
    if (!list.length) {
      body = emptyBlock(
        "layers",
        "No batches yet",
        dash.staff
          ? "Create a batch, assign the labs you expect students to solve and share the join code with the cohort."
          : "No batches have been created yet.",
        dash.staff
          ? '<button class="btn btn-primary btn-sm" type="button" data-act="create-class">' +
              S.icon("userPlus") + "Create batch</button>"
          : ""
      );
    } else {
      body = '<div class="cls-grid">' + list.map(classCard).join("") + "</div>";
    }
    return (
      '<section class="cls-section">' +
        '<div class="section-head"><h2>' + text(heading) + ' <span class="count">' + list.length + "</span></h2></div>" +
        body +
      "</section>"
    );
  }

  function classCard(c) {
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
          '<button class="btn btn-sm" type="button" data-act="open-class" data-id="' + text(c.id) + '">' +
            "Open dashboard" + S.icon("arrowRight") +
          "</button>" +
        "</div>" +
      "</article>"
    );
  }

  function orgStaffPanel(dash) {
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
            '<div class="eyebrow">Access <span class="slash">/</span> University admin</div>' +
            "<h2>Teachers and admins</h2>" +
            '<p class="cls-sub">Grant the teacher attribute to another account on your organization\'s email domains. ' +
              "Teachers create and manage their own batches; only you and the platform team change staff.</p>" +
          "</div>" +
        "</div>" +
        '<div class="cls-staff">' +
          (rows || emptyBlock("users", "No staff yet", "Grant teacher access to an account below.")) +
        "</div>" +
        '<form class="cls-grant" data-grant-form novalidate>' +
          '<label class="field cls-grow"><span class="field-label">University email</span>' +
            '<input name="email" type="email" maxlength="200" placeholder="name@university.edu" autocomplete="off" required></label>' +
          '<button class="btn btn-primary" type="submit">Grant teacher access</button>' +
        "</form>" +
        '<div class="form-msg cls-grant-msg" data-grant-msg role="alert" aria-live="polite"></div>' +
      "</section>"
    );
  }

  function studentSection(dash) {
    const list = dash.enrolled || [];
    const cards = list.length
      ? '<div class="cls-enrolled">' + list.map(enrolledCard).join("") + "</div>"
      : emptyBlock(
          "cap",
          "No batches joined",
          "Enter the join code from your teacher to join a university batch. Your progress validates automatically from solved labs."
        );
    return (
      '<section class="cls-section">' +
        '<div class="section-head"><h2>Enrolled batches <span class="count">' + list.length + "</span></h2></div>" +
        '<div class="card cls-join">' +
          "<div>" +
            "<strong>Join with a code</strong>" +
            "<span>Signed in on a university email? Enter the code your teacher shared.</span>" +
          "</div>" +
          '<form class="cls-join-form" data-join-form novalidate>' +
            '<label class="search-input"><span data-icon="key"></span>' +
              '<input name="code" type="text" maxlength="12" placeholder="Join code" aria-label="Batch join code" autocomplete="off" required></label>' +
            '<button class="btn btn-primary" type="submit">Join batch</button>' +
          "</form>" +
          '<div class="form-msg" data-join-msg role="alert" aria-live="polite"></div>' +
        "</div>" +
        cards +
      "</section>"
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
          '<button class="btn btn-sm btn-ghost" type="button" data-act="leave" data-id="' + text(c.id) +
            '" data-name="' + text(c.name) + '">Leave batch</button>' +
        "</div>" +
      "</article>"
    );
  }

  /* --------------------------------------------------------- batch detail */

  function renderDetail() {
    if (state.detailLoading && !state.detail) {
      return (
        '<div class="cls-stack">' +
          '<div class="card"><div class="skel" style="height:190px"></div></div>' +
          '<div class="card"><div class="skel" style="height:300px"></div></div>' +
        "</div>"
      );
    }
    if (state.detailError && !state.detail) {
      return (
        '<div class="card cls-error">' +
          S.icon("alert") +
          "<strong>Batch could not load</strong>" +
          "<span>" + text(state.detailError) + "</span>" +
          '<div class="cls-error-actions">' +
            '<button class="btn btn-sm" type="button" data-act="back">Back to batches</button>' +
            '<button class="btn btn-sm btn-primary" type="button" data-act="retry-detail">Try again</button>' +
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
      const on = state.tab === key;
      return (
        '<button class="tab' + (on ? " active" : "") + '" type="button" role="tab" aria-selected="' +
          (on ? "true" : "false") + '" data-act="tab" data-tab="' + key + '">' +
          label + ' <span class="count">' + count + "</span></button>"
      );
    };
    let panel = "";
    if (state.tab === "labs") panel = labsTab(c, labs);
    else if (state.tab === "activity") panel = activityTab(activity);
    else panel = studentsTab(c, students);
    const lastHint = c.lastActivityAt ? "Last solve " + S.timeAgo(c.lastActivityAt) : "No solves yet";
    return (
      '<div class="cls-stack cls-detail">' +
        '<div class="cls-crumbs">' +
          '<button class="btn btn-sm btn-ghost" type="button" data-act="back">Back to batches</button>' +
        "</div>" +
        '<section class="card cls-panel">' +
          '<div class="cls-panel-head">' +
            "<div>" +
              '<div class="eyebrow">' + text(c.orgName || "") + ' <span class="slash">/</span> ' + text(roleLabel(c.myRole)) + "</div>" +
              "<h2>" + text(c.name) + "</h2>" +
              '<p class="cls-sub">' + text(c.description || "No description added.") + "</p>" +
            "</div>" +
            '<div class="cls-panel-actions">' +
              '<button class="btn btn-sm" type="button" data-act="edit-class">Edit</button>' +
              '<button class="btn btn-sm" type="button" data-act="toggle-active">' + (c.isActive ? "Pause" : "Activate") + "</button>" +
              '<button class="btn btn-sm btn-danger" type="button" data-act="delete-class">Delete</button>' +
            "</div>" +
          "</div>" +
          '<div class="cls-codebar">' +
            '<span class="cls-code-label">Join code</span>' +
            '<code class="cls-code">' + text(c.joinCode || "—") + "</code>" +
            (c.joinCode
              ? '<button class="btn btn-sm" type="button" data-act="copy-code">' + S.icon("copy") + "Copy</button>"
              : "") +
            '<button class="btn btn-sm" type="button" data-act="rotate-code">New code</button>' +
            '<span class="cls-meta">Students on the ' + text(c.orgName || "university") + " domain can enter this code to join.</span>" +
          "</div>" +
          statsStrip([
            { label: "Students", value: S.formatCount(c.memberCount) },
            { label: "Assigned labs", value: S.formatCount(c.labCount) },
            { label: "Validated solves", value: S.formatCount(c.solvedCount) + " / " + S.formatCount(c.possibleCount) },
            { label: "Completion", value: clampPercent(c.completion) + "%", hint: lastHint },
          ]) +
        "</section>" +
        '<div class="cls-tabwrap">' +
          '<div class="tabs cls-tabs" role="tablist" aria-label="Batch views">' +
            tabBtn("students", "Students", students.length) +
            tabBtn("labs", "Labs", labs.length) +
            tabBtn("activity", "Activity", activity.length) +
          "</div>" +
          '<section class="card cls-tabpanel">' + panel + "</section>" +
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
            "<strong>No students yet</strong><span>Add a university email above or share the join code with the batch.</span>" +
          "</div></td></tr>";

    let accountsBlock = "";
    if (accountsFor) {
      let inner = "";
      if (state.accountsLoading) {
        inner = '<div class="cls-muted cls-accounts-note">Searching university accounts…</div>';
      } else if (state.accountError) {
        inner = '<div class="cls-muted cls-accounts-note">' + text(state.accountError) + "</div>";
      } else if (!state.accounts.length) {
        inner = '<div class="cls-muted cls-accounts-note">No active accounts matched on this university\'s domains.</div>';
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
          '<div class="cls-accounts-head"><strong>University accounts</strong>' +
            "<span>" + state.accounts.length + " matched on " + text(c.orgName || "the university") + " domains</span></div>" +
          inner +
        "</div>";
    }

    return (
      '<div class="cls-tab-body">' +
        '<div class="cls-toolbar">' +
          '<form class="cls-inline-form" data-member-form novalidate>' +
            '<label class="field cls-grow"><span class="field-label">Add student by university email</span>' +
              '<input name="email" type="email" maxlength="200" placeholder="student@university.edu" autocomplete="off" required></label>' +
            '<button class="btn btn-primary" type="submit">Add to batch</button>' +
          "</form>" +
          '<form class="cls-inline-form" data-account-form novalidate>' +
            '<label class="field cls-grow"><span class="field-label">Search university accounts</span>' +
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

  /* ---------------------------------------------------------------- render */

  function render() {
    if (state.detailId) root.innerHTML = renderDetail();
    else root.innerHTML = renderDashboard();
    S.icons(root);

    if (state.detailId && state.tab === "labs" && !state.catalog && !state.catalogLoading && !state.catalogError) {
      ensureCatalog();
    }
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
  }

  /* ------------------------------------------------------------------ data */

  async function loadDashboard() {
    state.dashLoading = true;
    state.dashError = "";
    render();
    try {
      state.dash = await S.api("/api/classes");
    } catch (err) {
      state.dashError = err.message || "Could not load your batches.";
    } finally {
      state.dashLoading = false;
    }
    if (!state.detailId) render();
  }

  async function refreshDash() {
    try {
      state.dash = await S.api("/api/classes");
    } catch (err) {
      /* keep the last known dashboard; the next mutation refetches */
    }
  }

  async function ensureDash() {
    if (!state.dash) await refreshDash();
    return state.dash;
  }

  async function openClass(id) {
    state.detailId = id;
    state.detail = null;
    state.detailError = "";
    state.detailLoading = true;
    state.tab = "students";
    state.accounts = [];
    state.accountsFor = "";
    state.accountsQuery = "";
    state.accountError = "";
    state.focusAccounts = false;
    render();
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
    try {
      const data = await S.api("/api/classes/" + encodeURIComponent(id));
      if (state.detailId !== id) return;
      state.detail = data;
      if (!state.dash) refreshDash();
    } catch (err) {
      if (state.detailId !== id) return;
      state.detailError = err.message || "Could not load this batch.";
    } finally {
      if (state.detailId === id) {
        state.detailLoading = false;
        render();
      }
    }
  }

  async function refreshDetail() {
    const id = state.detailId;
    if (!id) return;
    try {
      const data = await S.api("/api/classes/" + encodeURIComponent(id));
      if (state.detailId === id) {
        state.detail = data;
        render();
      }
    } catch (err) {
      S.toast(err.message || "Could not refresh the batch.", "bad");
    }
    refreshDash();
  }

  async function ensureCatalog() {
    if (state.catalog || state.catalogLoading) return;
    state.catalogLoading = true;
    state.catalogError = "";
    let failed = "";
    try {
      const res = await S.api("/api/labs?limit=100");
      state.catalog = (res && res.items) || [];
    } catch (err) {
      failed = err.message || "Could not load the lab catalog.";
    }
    state.catalogLoading = false;
    if (failed) state.catalogError = failed;
    if (state.detailId && state.tab === "labs") render();
  }

  function openClassById(id) {
    if (!id) return;
    if (id === state.detailId) {
      openClass(id);
      return;
    }
    window.location.hash = "#/class/" + id;
  }

  function goHome() {
    if (!state.detailId) {
      render();
      return;
    }
    if (idFromHash()) {
      window.location.hash = "#/";
      return;
    }
    state.detailId = "";
    state.detail = null;
    state.detailError = "";
    state.detailLoading = false;
    state.tab = "students";
    if (state.dash) {
      render();
      refreshDash().then(function () {
        if (!state.detailId) render();
      });
    } else {
      loadDashboard();
    }
  }

  function switchTab(tab) {
    if (tab !== "students" && tab !== "labs" && tab !== "activity") return;
    if (state.tab === tab) return;
    state.tab = tab;
    render();
  }

  /* --------------------------------------------------------------- actions */

  async function joinClass(form) {
    const msg = root.querySelector("[data-join-msg]");
    clearMsg(msg);
    const input = form.querySelector('input[name="code"]');
    const code = String((input && input.value) || "").trim();
    if (!code) {
      showMsg(msg, "bad", "Enter the join code your teacher shared.");
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "Joining…");
    try {
      const res = await S.api("/api/classes/join", {
        method: "POST",
        body: JSON.stringify({ code: code }),
      });
      S.toast((res && res.message) || "Joined the batch", "ok");
      await refreshDash();
      if (S.hydrateShell) S.hydrateShell();
      render();
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not join the batch.");
      setBusy(btn, false, "Join batch");
    }
  }

  async function leaveClass(id, name) {
    if (!id) return;
    if (!window.confirm("Leave " + (name ? '"' + name + '"' : "this batch") +
      "? You can rejoin with the join code while the batch is active.")) return;
    await S.api("/api/classes/" + encodeURIComponent(id) + "/leave", { method: "POST" });
    S.toast("Left the batch", "ok");
    await refreshDash();
    if (S.hydrateShell) S.hydrateShell();
    if (!state.detailId) render();
  }

  async function grantTeacher(form) {
    const msg = root.querySelector("[data-grant-msg]");
    clearMsg(msg);
    const email = String(new FormData(form).get("email") || "").trim();
    if (!email) {
      showMsg(msg, "bad", "Enter the account's university email address.");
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
      await refreshDash();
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
    await refreshDash();
    render();
  }

  function openClassForm(mode) {
    const editing = mode === "edit";
    if (editing && !state.detail) return "";
    const build = function () {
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
            '<label class="field-label" for="cls-teacher">Batch teacher</label>' +
            '<select id="cls-teacher" name="teacherId">' + options + "</select>" +
            '<span class="field-help">Only university teachers and admins can own a batch.</span>' +
          "</div>";
      }
      const title = editing ? "Edit batch" : "Create a batch";
      const lead = editing
        ? "Update the batch details. Progress always stays derived from solved labs."
        : "Add a batch for your organization. Auto-roster enrolls every account on your domains, or share the join code.";
      const autoChecked = editing ? Boolean(c.autoRoster) : true;
      const autoField =
        '<label class="field-check" for="cls-auto">' +
          '<input id="cls-auto" name="autoRoster" type="checkbox"' + (autoChecked ? " checked" : "") + ">" +
          "<span><strong>Auto-roster my organization</strong>" +
          "<em>Every active account on your organization's email domains joins automatically. Removed students stay out until re-added.</em></span>" +
        "</label>";
      const dialog = S.openDialog(
        '<div class="eyebrow">University batches</div>' +
        "<h3>" + title + "</h3>" +
        "<p>" + lead + "</p>" +
        '<form class="modal-form" data-class-form novalidate>' +
          '<div class="field">' +
            '<label class="field-label" for="cls-name">Batch name</label>' +
            '<input id="cls-name" name="name" type="text" minlength="2" maxlength="120" required autocomplete="off" ' +
              'placeholder="Web Security — Fall 2026" value="' + text(editing ? c.name : "") + '">' +
          "</div>" +
          '<div class="field">' +
            '<label class="field-label" for="cls-desc">Description <span class="field-opt">optional</span></label>' +
            '<textarea id="cls-desc" name="description" maxlength="1000" rows="3" ' +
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
          submitClassForm(form, dialog, mode);
        });
      }
    };
    if (state.dash) {
      build();
      return "";
    }
    return ensureDash().then(build);
  }

  async function submitClassForm(form, dialog, mode) {
    const editing = mode === "edit";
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
        if (state.detail) state.detail.class = summary;
        S.toast("Batch updated", "ok");
        await refreshDetail();
      } else {
        const summary = await S.api("/api/classes", {
          method: "POST",
          body: JSON.stringify(body),
        });
        dialog.close();
        S.toast("Batch created", "ok");
        await refreshDash();
        if (summary && summary.id) openClassById(summary.id);
        else render();
      }
    } catch (err) {
      showMsg(msg, "bad", err.message || "Could not save the batch.");
      setBusy(btn, false, label);
    }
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
    if (state.detail && state.detail.class.id === c.id) state.detail.class = summary;
    S.toast(next ? "Batch activated" : "Batch paused", "ok");
    render();
    refreshDash();
  }

  async function deleteClass() {
    const d = state.detail;
    if (!d || !d.class) return;
    const c = d.class;
    if (!window.confirm('Delete "' + c.name + '"? Students lose this batch and its progress view. ' +
      "Solved labs stay on their accounts.")) return;
    await S.api("/api/classes/" + encodeURIComponent(c.id), { method: "DELETE" });
    S.toast("Batch deleted", "ok");
    state.dash = null;
    state.detail = null;
    state.accounts = [];
    state.accountsFor = "";
    if (idFromHash()) {
      window.location.hash = "#/";
    } else {
      state.detailId = "";
      loadDashboard();
    }
  }

  async function rotateCode() {
    const d = state.detail;
    if (!d || !d.class) return;
    if (!window.confirm("Generate a new join code? The current code stops working immediately.")) return;
    const summary = await S.api("/api/classes/" + encodeURIComponent(d.class.id) + "/code", { method: "POST" });
    if (state.detail && state.detail.class.id === d.class.id) state.detail.class = summary;
    S.toast("Join code rotated", "ok");
    render();
    refreshDash();
  }

  async function copyCode() {
    const c = state.detail && state.detail.class;
    if (!c || !c.joinCode) return;
    try {
      await S.copyText(c.joinCode);
      S.toast("Join code copied", "ok");
    } catch (err) {
      S.toast("Copy failed — select the code and copy it manually.", "bad");
    }
  }

  async function addMember(form) {
    const d = state.detail;
    if (!d || !d.class) return;
    const msg = root.querySelector("[data-member-msg]");
    clearMsg(msg);
    const email = String(new FormData(form).get("email") || "").trim();
    if (!email) {
      showMsg(msg, "bad", "Enter the student's university email address.");
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "Adding…");
    try {
      const res = await S.api("/api/classes/" + encodeURIComponent(d.class.id) + "/members", {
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

  async function addAccountByEmail(email) {
    const d = state.detail;
    if (!d || !d.class || !email) return;
    const res = await S.api("/api/classes/" + encodeURIComponent(d.class.id) + "/members", {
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

  async function searchAccounts(q) {
    const d = state.detail;
    if (!d || !d.class) return;
    const classID = d.class.id;
    state.accountsFor = classID;
    state.accountsQuery = q;
    state.accountsLoading = true;
    state.accountError = "";
    state.focusAccounts = true;
    render();
    try {
      const res = await S.api("/api/org/accounts?q=" + encodeURIComponent(q));
      if (state.detailId !== classID) return;
      state.accounts = (res && res.items) || [];
    } catch (err) {
      if (state.detailId !== classID) return;
      state.accounts = [];
      state.accountError = err.message || "Search failed. Try again.";
    } finally {
      if (state.detailId === classID) {
        state.accountsLoading = false;
        state.focusAccounts = true;
        render();
      }
    }
  }

  async function removeMember(userId, handle) {
    const d = state.detail;
    if (!d || !d.class || !userId) return;
    if (!window.confirm("Remove " + (handle ? "@" + handle : "this student") +
      " from the batch? Their solved labs stay on their account.")) return;
    await S.api("/api/classes/" + encodeURIComponent(d.class.id) + "/members/" + encodeURIComponent(userId), {
      method: "DELETE",
    });
    S.toast("Student removed", "ok");
    await refreshDetail();
  }

  async function addLab(form) {
    const d = state.detail;
    if (!d || !d.class) return;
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
      await S.api("/api/classes/" + encodeURIComponent(d.class.id) + "/labs", {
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
    const d = state.detail;
    if (!d || !d.class || !slug) return;
    if (!window.confirm("Remove " + slug + " from this batch? Progress on other labs is unchanged.")) return;
    await S.api("/api/classes/" + encodeURIComponent(d.class.id) + "/labs/" + encodeURIComponent(slug), {
      method: "DELETE",
    });
    S.toast("Lab removed", "ok");
    await refreshDetail();
  }

  /* ---------------------------------------------------------------- events */

  root.addEventListener("click", function (event) {
    const btn = event.target.closest("[data-act]");
    if (!btn || !root.contains(btn)) return;
    switch (btn.getAttribute("data-act")) {
      case "retry-dash":
        loadDashboard();
        return;
      case "retry-detail":
        if (state.detailId) openClass(state.detailId);
        return;
      case "retry-catalog":
        state.catalogError = "";
        ensureCatalog();
        return;
      case "back":
        goHome();
        return;
      case "open-class":
        openClassById(btn.getAttribute("data-id") || "");
        return;
      case "create-class":
        openClassForm("create");
        return;
      case "edit-class":
        guard(btn, function () { return openClassForm("edit"); });
        return;
      case "tab":
        switchTab(btn.getAttribute("data-tab") || "");
        return;
      case "toggle-active":
        guard(btn, toggleActive);
        return;
      case "delete-class":
        guard(btn, deleteClass);
        return;
      case "copy-code":
        guard(btn, copyCode);
        return;
      case "rotate-code":
        guard(btn, rotateCode);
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
      case "revoke-teacher":
        guard(btn, function () {
          return revokeTeacher(btn.getAttribute("data-id") || "", btn.getAttribute("data-handle") || "");
        });
        return;
      case "leave":
        guard(btn, function () {
          return leaveClass(btn.getAttribute("data-id") || "", btn.getAttribute("data-name") || "");
        });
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
      joinClass(form);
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
      const d = state.detail;
      if (!d || !d.class) return;
      const q = String(new FormData(form).get("q") || "").trim();
      if (q.length < 2) {
        state.accountsFor = d.class.id;
        state.accounts = [];
        state.accountsQuery = q;
        state.accountsLoading = false;
        state.accountError = "Type at least 2 characters to search university accounts.";
        state.focusAccounts = true;
        render();
        return;
      }
      searchAccounts(q);
      return;
    }
    if (form.matches("[data-lab-form]")) {
      event.preventDefault();
      addLab(form);
    }
  });

  root.addEventListener("input", function (event) {
    const target = event.target;
    if (!target || !target.matches || !target.matches("[data-lab-filter]")) return;
    state.labFilter = target.value || "";
    const select = root.querySelector("[data-lab-select]");
    if (select && state.detail) {
      const assigned = {};
      (state.detail.labs || []).forEach(function (lab) { assigned[lab.slug] = true; });
      select.innerHTML = labOptions(assigned);
    }
  });

  window.addEventListener("hashchange", function () {
    const next = idFromHash();
    if (next === state.detailId) return;
    if (next) {
      openClass(next);
      return;
    }
    state.detailId = "";
    state.detail = null;
    state.detailError = "";
    state.detailLoading = false;
    state.tab = "students";
    if (state.dash) {
      render();
      refreshDash().then(function () {
        if (!state.detailId) render();
      });
    } else {
      loadDashboard();
    }
  });

  if (state.detailId) openClass(state.detailId);
  else loadDashboard();
})();
