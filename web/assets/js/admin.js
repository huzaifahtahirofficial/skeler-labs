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
  const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
  const MAX_DOMAINS = 12;

  const TYPES = [
    ["download", "Download"],
    ["hosted", "Hosted"],
    ["challenge", "Challenge"],
  ];
  const DIFFS = [
    ["easy", "Easy"],
    ["medium", "Medium"],
    ["hard", "Hard"],
  ];
  const CATEGORIES = [
    ["Web", "Web"],
    ["Network", "Network"],
    ["Linux", "Linux"],
    ["Windows", "Windows"],
    ["Advance Labs", "Advance Labs"],
    ["Enterprise Environments", "Enterprise Environments"],
    ["Exam Labs", "Exam Labs"],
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
  const avatarsEl = document.querySelector("[data-admin-avatars]");
  const avatarsCountEl = document.querySelector("[data-admin-avatars-count]");
  const avatarNewBtn = document.querySelector("[data-avatar-new]");
  const ranksEl = document.querySelector("[data-admin-ranks]");
  const ranksCountEl = document.querySelector("[data-admin-ranks-count]");
  const onboardingEl = document.querySelector("[data-admin-onboarding]");
  const onboardingCountEl = document.querySelector("[data-onboarding-count]");
  const onboardingNewBtn = document.querySelector("[data-onboarding-new]");
  const tracksAdminEl = document.querySelector("[data-admin-tracks]");
  const tracksAdminCountEl = document.querySelector("[data-admin-tracks-count]");
  const trackNewBtn = document.querySelector("[data-track-new]");
  const pathsAdminEl = document.querySelector("[data-admin-paths]");
  const pathsAdminCountEl = document.querySelector("[data-admin-paths-count]");
  const pathNewBtn = document.querySelector("[data-path-new]");
  const slidesAdminEl = document.querySelector("[data-admin-slides]");
  const slidesAdminCountEl = document.querySelector("[data-admin-slides-count]");
  const slideNewBtn = document.querySelector("[data-slide-new]");
  const orgsEl = document.querySelector("[data-admin-orgs]");
  const orgsCountEl = document.querySelector("[data-admin-orgs-count]");
  const orgNewBtn = document.querySelector("[data-org-new]");
  const appsEl = document.querySelector("[data-admin-apps]");
  const appsCountEl = document.querySelector("[data-admin-apps-count]");
  const appsRefreshBtn = document.querySelector("[data-apps-refresh]");
  const tabsEl = document.querySelector("[data-admin-tabs]");
  const overviewEl = document.querySelector("[data-admin-overview]");
  const plansEl = document.querySelector("[data-admin-plans]");
  const plansCountEl = document.querySelector("[data-admin-plans-count]");
  const subsStatsEl = document.querySelector("[data-subs-stats]");
  const subsRowsEl = document.querySelector("[data-admin-subs]");
  const subsCountEl = document.querySelector("[data-admin-subs-count]");
  const grantForm = document.querySelector("[data-sub-grant]");
  const grantAccountsEl = document.querySelector("[data-grant-accounts]");
  const grantSubmit = document.querySelector("[data-sub-grant-submit]");
  const paymentsEl = document.querySelector("[data-admin-payments]");
  const paymentsEmptyEl = document.querySelector("[data-admin-payments-empty]");
  const paymentsCountEl = document.querySelector("[data-admin-payments-count]");
  const vouchersEl = document.querySelector("[data-admin-vouchers]");
  const vouchersCountEl = document.querySelector("[data-admin-vouchers-count]");
  const discountsEl = document.querySelector("[data-admin-discounts]");
  const discountsCountEl = document.querySelector("[data-admin-discounts-count]");
  const discountNewBtn = document.querySelector("[data-discount-new]");
  const upgradesEl = document.querySelector("[data-admin-upgrades]");
  const upgradesCountEl = document.querySelector("[data-admin-upgrades-count]");
  const voucherNewBtn = document.querySelector("[data-voucher-new]");
  const billingRefreshBtn = document.querySelector("[data-billing-refresh]");
  const systemStateEl = document.querySelector("[data-system-state]");
  const systemNoteEl = document.querySelector("[data-system-note]");
  const poolPaidStateEl = document.querySelector("[data-pool-paid-state]");
  const poolPaidDetailEl = document.querySelector("[data-pool-paid-detail]");
  const poolFreeStateEl = document.querySelector("[data-pool-free-state]");
  const poolFreeDetailEl = document.querySelector("[data-pool-free-detail]");
  const overrideStateEl = document.querySelector("[data-override-state]");
  const overrideDetailEl = document.querySelector("[data-override-detail]");
  const overrideFormEl = document.querySelector("[data-override-form]");
  const overrideMinutesEl = document.querySelector("[data-override-minutes]");
  const overrideStartBtn = document.querySelector("[data-override-start]");
  const overrideClearBtn = document.querySelector("[data-override-clear]");
  const overrideMsgEl = document.querySelector("[data-override-msg]");
  const budgetStateEl = document.querySelector("[data-budget-state]");
  const budgetDetailEl = document.querySelector("[data-budget-detail]");
  const freeBudgetStateEl = document.querySelector("[data-free-budget-state]");
  const freeBudgetDetailEl = document.querySelector("[data-free-budget-detail]");
  const examsCountEl = document.querySelector("[data-admin-exams-count]");
  const examsListEl = document.querySelector("[data-admin-exams]");
  const examNewBtn = document.querySelector("[data-exam-new]");
  const examFormEl = document.querySelector("[data-exam-form]");
  const examFormModeEl = document.querySelector("[data-exam-form-mode]");
  const examFormTitleEl = document.querySelector("[data-exam-form-title]");
  const examFormMsgEl = document.querySelector("[data-exam-form-msg]");
  const examSaveBtn = document.querySelector("[data-exam-save]");
  const examMachinesEl = document.querySelector("[data-exam-machines]");
  const examMachinesTitleEl = document.querySelector("[data-exam-machines-title]");
  const examMachinesCountEl = document.querySelector("[data-exam-machines-count]");
  const examEnrollmentsEl = document.querySelector("[data-exam-enrollments]");
  const examEnrollCountEl = document.querySelector("[data-exam-enroll-count]");
  const examFilterEl = document.querySelector("[data-exam-filter]");
  const examStatusFilterEl = document.querySelector("[data-exam-status-filter]");
  const examRefreshBtn = document.querySelector("[data-exam-refresh]");
  const examVouchersEl = document.querySelector("[data-admin-exam-vouchers]");
  const examVouchersCountEl = document.querySelector("[data-admin-exam-vouchers-count]");
  const examVoucherNewBtn = document.querySelector("[data-exam-voucher-new]");
  const huntsListEl = document.querySelector("[data-admin-hunts]");
  const huntsCountEl = document.querySelector("[data-admin-hunts-count]");
  const huntNewBtn = document.querySelector("[data-hunt-new]");
  const huntFormEl = document.querySelector("[data-hunt-form]");
  const huntFormModeEl = document.querySelector("[data-hunt-form-mode]");
  const huntFormTitleEl = document.querySelector("[data-hunt-form-title]");
  const huntFormMsgEl = document.querySelector("[data-hunt-form-msg]");
  const huntSaveBtn = document.querySelector("[data-hunt-save]");
  const huntLabSelect = document.querySelector("[data-hunt-lab-select]");
  const huntSeatsEl = document.querySelector("[data-admin-hunt-seats]");
  const huntSeatsCountEl = document.querySelector("[data-admin-hunt-seats-count]");
  const huntSeatsRefreshBtn = document.querySelector("[data-hunt-seats-refresh]");
  const trustListEl = document.querySelector("[data-admin-trust]");
  const trustCountEl = document.querySelector("[data-admin-trust-count]");
  const trustRefreshBtn = document.querySelector("[data-trust-refresh]");

  if (lockEl) lockEl.innerHTML = S.icon("lock");
  if (searchIconEl) searchIconEl.innerHTML = S.icon("search");

  const state = {
    token: "",
    labs: [],
    tracks: [],
    avatars: [],
    ranks: [],
    onboarding: [],
    tracksAdmin: [],
    pathsAdmin: [],
    slides: [],
    orgs: [],
    orgApps: [],
    exams: [],
    examLabs: [],
    examPaths: [],
    examEnrollments: [],
    examReceipts: {},
    examVouchers: [],
    examSelectedId: "",
    examEditId: "",
    examLoaded: false,
    examLabsLoaded: false,
    hunts: [],
    huntSeats: [],
    huntShots: {},
    huntLoaded: false,
    huntEditId: "",
    trustApps: [],
    trustLoaded: false,
    users: [],
    plans: [],
    subs: [],
    subsStats: null,
    vouchers: [],
    discounts: [],
    payments: [],
    upgrades: [],
    upgradeShots: {},
    upgradeCodes: {},
    overview: null,
    community: null,
    hosting: null,
    settingsLoaded: false,
    plansLoaded: false,
    subsLoaded: false,
    billingLoaded: false,
    ranksLoaded: false,
    onboardingLoaded: false,
    pathsLoaded: false,
    orgsLoaded: false,
    communityLoaded: false,
    view: "overview",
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

  /* ------------------------------------------------------------- sub-pages */

  const VIEWS = ["overview", "labs", "plans", "subscriptions", "billing", "exams", "vouchers", "hunts", "trust", "users", "avatars", "ranks", "paths", "slider", "universities", "onboarding", "community"];
  const TAB_ICONS = {
    overview: "grid",
    labs: "layers",
    plans: "key",
    subscriptions: "trophy",
    billing: "receipt",
    exams: "flag",
    vouchers: "badge",
    hunts: "flame",
    trust: "heart",
    users: "users",
    avatars: "fingerprint",
    ranks: "shield",
    paths: "route",
    slider: "box",
    universities: "cap",
    onboarding: "server",
    community: "chat",
  };
  const TAB_TITLES = {
    overview: "Overview",
    labs: "Labs",
    plans: "Plans",
    subscriptions: "Subscriptions",
    billing: "Billing",
    exams: "Exams",
    vouchers: "Exam vouchers",
    hunts: "Machine Hunts",
    trust: "Trust",
    users: "Accounts",
    avatars: "Avatars",
    ranks: "Ranks",
    paths: "Paths",
    slider: "Slider",
    universities: "Universities",
    onboarding: "Guide",
    community: "Community",
  };

  document.querySelectorAll("[data-tab-icon]").forEach(function (el) {
    el.innerHTML = S.icon(TAB_ICONS[el.getAttribute("data-tab-icon")] || "grid");
  });

  // Keep only the active view in the document. Hidden views render into detached
  // nodes via the element refs above, so they never cost style/layout/paint work.
  const viewSections = {};
  const viewSlots = {};
  document.querySelectorAll("[data-admin-view]").forEach(function (section) {
    const name = section.getAttribute("data-admin-view");
    const slot = document.createComment("admin-view:" + name);
    section.parentNode.insertBefore(slot, section);
    viewSections[name] = section;
    viewSlots[name] = slot;
  });

  function detachHiddenViews() {
    Object.keys(viewSections).forEach(function (name) {
      const section = viewSections[name];
      if (section.hidden && section.isConnected) section.remove();
    });
  }

  function viewFromHash() {
    const name = String(window.location.hash || "").replace(/^#/, "");
    return VIEWS.indexOf(name) !== -1 ? name : "overview";
  }

  function setView(name) {
    if (VIEWS.indexOf(name) === -1) name = "overview";
    state.view = name;
    const activeSection = viewSections[name];
    if (activeSection && !activeSection.isConnected) {
      const slot = viewSlots[name];
      if (slot && slot.parentNode) slot.parentNode.insertBefore(activeSection, slot);
    }
    Object.keys(viewSections).forEach(function (viewName) {
      const section = viewSections[viewName];
      const active = viewName === name;
      section.hidden = !active;
      if (!active && section.isConnected) section.remove();
    });
    document.querySelectorAll("[data-admin-tab]").forEach(function (tab) {
      const active = tab.getAttribute("data-admin-tab") === name;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.title = TAB_TITLES[name] + " · Admin · Skeler Labs";
    try {
      if (window.location.hash !== "#" + name) {
        history.replaceState(null, "", "#" + name);
      }
    } catch (err) {
      /* file:// and embedded views can reject history writes */
    }

    if (name === "plans" && !state.plansLoaded) loadPlans();
    if (name === "subscriptions" && !state.subsLoaded) loadSubscriptions();
    if (name === "billing" && !state.billingLoaded) loadBilling();
    if (name === "exams" && !state.examLoaded) loadExams();
    if (name === "vouchers" && !state.examLoaded) loadExams();
    if (name === "hunts" && !state.huntLoaded) loadHunts();
    if (name === "trust" && !state.trustLoaded) loadTrust();
    if (name === "ranks" && !state.ranksLoaded) loadRanks();
    if (name === "paths" && !state.pathsLoaded) loadPathsAdmin();
    if (name === "slider" && !state.pathsLoaded) loadPathsAdmin();
    if (name === "universities" && !state.orgsLoaded) loadUniversitiesAdmin();
    if (name === "onboarding" && !state.onboardingLoaded) loadOnboarding();
    if (name === "community" && !state.communityLoaded) loadCommunity();
    if (name === "overview") renderOverview();
  }

  function navigate(name) {
    setView(name);
    const page = document.getElementById("page");
    if (page) window.scrollTo({ top: 0, behavior: "smooth" });
  }

  if (tabsEl) {
    tabsEl.addEventListener("click", function (event) {
      const tab = event.target.closest("[data-admin-tab]");
      if (tab) navigate(tab.getAttribute("data-admin-tab"));
    });
  }

  window.addEventListener("hashchange", function () {
    setView(viewFromHash());
  });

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
      await Promise.all([load(), loadUsers(), loadAvatars(), loadPlans(), loadSubscriptions(), loadBilling(), loadSettings(), loadRanks(), loadOnboarding(), loadPathsAdmin(), loadUniversitiesAdmin(), loadCommunity(), loadExams(), loadHunts(), loadTrust()]);
      setView(viewFromHash());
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
    updateTabCounts();
    renderOverview();
  }

  /* --------------------------------------------------------------- overview */

  function setTabCount(name, value) {
    const el = document.querySelector('[data-tab-count="' + name + '"]');
    if (el) el.textContent = value;
  }

  function updateTabCounts() {
    const o = state.overview || {};
    setTabCount("overview", (o.active || 0) + " live");
    setTabCount("labs", S.formatCount(state.labs.length));
    setTabCount("plans", S.formatCount(state.plans.length));
    setTabCount("subscriptions", S.formatCount((state.subsStats && state.subsStats.active) || 0));
    const pendingProofs = state.payments.filter(function (p) { return p.status === "pending"; }).length;
    const pendingUpgrades = state.upgrades.filter(function (u) { return u.status === "pending"; }).length;
    const billingPending = pendingProofs + pendingUpgrades;
    setTabCount("billing", billingPending ? billingPending + " pending" : S.formatCount(state.vouchers.length));
    const pendingExams = state.exams.reduce(function (sum, exam) { return sum + (exam.pendingCount || 0); }, 0);
    setTabCount("exams", !state.examLoaded && !state.exams.length
      ? "—"
      : pendingExams
        ? pendingExams + " pending"
        : S.formatCount(state.exams.length));
    const liveExamVouchers = state.examVouchers.filter(function (v) { return voucherState(v).key === "live"; }).length;
    setTabCount("vouchers", !state.examLoaded && !state.examVouchers.length
      ? "—"
      : liveExamVouchers
        ? liveExamVouchers + " live"
        : S.formatCount(state.examVouchers.length));
    const pendingHuntSeats = state.huntSeats.filter(function (seat) { return seat.status === "pending"; }).length;
    setTabCount("hunts", !state.huntLoaded && !state.hunts.length
      ? "—"
      : pendingHuntSeats
        ? pendingHuntSeats + " pending"
        : S.formatCount(state.hunts.length));
    const pendingTrust = state.trustApps.filter(function (app) { return app.status === "pending"; }).length;
    setTabCount("trust", !state.trustLoaded && !state.trustApps.length
      ? "—"
      : pendingTrust
        ? pendingTrust + " pending"
        : S.formatCount(state.trustApps.length));
    setTabCount("users", S.formatCount(state.users.length));
    setTabCount("avatars", S.formatCount(state.avatars.length));
    const customRanks = state.ranks.filter(function (rank) { return !!rank.iconUrl; }).length;
    setTabCount("ranks", customRanks + "/" + state.ranks.length);
    const liveCards = state.onboarding.filter(function (card) { return card.isActive; }).length;
    setTabCount("onboarding", state.onboarding.length ? liveCards + "/" + state.onboarding.length : "0");
    const curriculum = state.tracksAdmin.length + state.pathsAdmin.length;
    setTabCount("paths", curriculum || "—");
    const liveSlides = state.slides.filter(function (slide) { return slide.isActive; }).length;
    setTabCount("slider", state.slides.length ? liveSlides + "/" + state.slides.length : "—");
    const newSeatRequests = state.orgApps.filter(function (app) { return app.status === "new"; }).length;
    setTabCount("universities", state.orgs.length
      ? state.orgs.length + (newSeatRequests ? " · " + newSeatRequests + " new" : "")
      : (newSeatRequests ? newSeatRequests + " new" : "—"));
    setTabCount("community", state.community
      ? (state.community.discordUrl ? "Live" : "Setup")
      : "—");
  }

  function overviewMeta(rows) {
    return (
      '<div class="overview-rows">' +
        rows.map(function (row) {
          return "<div><span>" + S.escape(row[0]) + "</span><strong>" +
            S.escape(String(row[1])) + "</strong></div>";
        }).join("") +
      "</div>"
    );
  }

  function renderOverview() {
    if (!overviewEl) return;
    const o = state.overview || {};
    const subs = state.subsStats || {};
    const now = Date.now();
    const currentKey = S.currentMonthLabel();
    const monthKey = function (value) {
      const d = value ? new Date(value) : null;
      if (!d || isNaN(d.getTime())) return "";
      return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0");
    };
    const thisMonth = new Date().toISOString().slice(0, 7);
    const monthLabs = state.labs.filter(function (lab) { return monthKey(lab.releaseAt) === thisMonth; }).length;
    const ahead = state.labs.filter(function (lab) {
      const t = lab.releaseAt ? new Date(lab.releaseAt).getTime() : 0;
      return t && t > now;
    }).sort(function (a, b) { return new Date(a.releaseAt) - new Date(b.releaseAt); });
    const premium = state.labs.filter(function (lab) { return lab.accessTier === "premium"; }).length;
    const drafts = state.labs.filter(function (lab) { return !lab.isActive; }).length;
    const pro = S.proPlan();
    const price = S.planPrice(pro);

    const cadenceCard =
      '<article class="overview-card">' +
        '<div class="overview-head">' +
          '<span class="overview-icon">' + S.icon("calendar") + "</span>" +
          "<div><span class=\"eyebrow\">Monthly cadence</span><h3>" +
            S.escape(currentKey || "This month") + "</h3></div>" +
          '<span class="admin-status is-live">' + S.formatCount(o.active || 0) + " live</span>" +
        "</div>" +
        "<p>One machine lands every Monday. The public roadmap chains each drop into its month from the release time — no rotation to configure.</p>" +
        overviewMeta([
          ["Machines this month", monthLabs],
          ["Scheduled ahead", ahead.length],
          ["Next drop", ahead[0] ? S.shortDate(ahead[0].releaseAt) : "—"],
          ["Premium tier", premium],
        ]) +
        '<button class="btn btn-sm" type="button" data-overview-go="labs">' +
          "Plan the drop" + S.icon("arrowRight") + "</button>" +
      "</article>";

    const subsCard =
      '<article class="overview-card">' +
        '<div class="overview-head">' +
          '<span class="overview-icon">' + S.icon("trophy") + "</span>" +
          "<div><span class=\"eyebrow\">Membership pulse</span><h3>" +
            (subs.active || 0) + " active " + S.plural(subs.active || 0, "subscription") + "</h3></div>" +
          '<span class="tier-tag ranked">PRO</span>' +
        "</div>" +
        "<p>Live rate is " + S.escape(price.label) + ". Grants are manual — payment happens on WhatsApp." + "</p>" +
        overviewMeta([
          ["Active", subs.active || 0],
          ["Expiring in 7 days", subs.expiring || 0],
          ["Expired", subs.expired || 0],
          ["Plan price", price.price],
        ]) +
        '<button class="btn btn-sm" type="button" data-overview-go="subscriptions">' +
          "Open subscriptions" + S.icon("arrowRight") + "</button>" +
      "</article>";

    const pendingProofs = state.payments.filter(function (p) { return p.status === "pending"; }).length;
    const liveVouchers = state.vouchers.filter(function (v) {
      return v.isActive && v.redeemed < v.maxRedemptions &&
        (!v.expiresAt || new Date(v.expiresAt).getTime() > Date.now());
    }).length;
    const redemptions = state.vouchers.reduce(function (sum, v) { return sum + (v.redeemed || 0); }, 0);

    const billingCard =
      '<article class="overview-card">' +
        '<div class="overview-head">' +
          '<span class="overview-icon">' + S.icon("receipt") + "</span>" +
          "<div><span class=\"eyebrow\">Billing queue</span><h3>" +
            pendingProofs + " " + S.plural(pendingProofs, "receipt") + " to review</h3></div>" +
          (pendingProofs
            ? '<span class="admin-status is-draft">Pending</span>'
            : '<span class="admin-status is-live">Clear</span>') +
        "</div>" +
        "<p>Vouchers activate instantly. Screenshot payments wait here until an administrator verifies the amount.</p>" +
        overviewMeta([
          ["Pending receipts", pendingProofs],
          ["Redeemable vouchers", liveVouchers],
          ["Voucher redemptions", redemptions],
          ["Payment till", pro.paymentTill || "—"],
        ]) +
        '<button class="btn btn-sm" type="button" data-overview-go="billing">' +
          "Open billing" + S.icon("arrowRight") + "</button>" +
      "</article>";

    const catalogCard =
      '<article class="overview-card">' +
        '<div class="overview-head">' +
          '<span class="overview-icon">' + S.icon("layers") + "</span>" +
          "<div><span class=\"eyebrow\">Catalog gaps</span><h3>" +
            S.formatCount(o.total || 0) + " labs on the range</h3></div>" +
          '<span class="admin-status is-live">' + S.formatCount(o.active || 0) + " live</span>" +
        "</div>" +
        "<p>Drafts stay off the catalog and roadmap until published. A lab without a release time stays unscheduled until you date it.</p>" +
        overviewMeta([
          ["Drafts", drafts],
          ["Unscheduled", state.labs.filter(function (lab) { return !lab.releaseAt; }).length],
          ["Premium tier", premium],
          ["Solves logged", o.solves || 0],
        ]) +
        '<button class="btn btn-sm" type="button" data-overview-go="labs">' +
          "Open catalog" + S.icon("arrowRight") + "</button>" +
      "</article>";

    overviewEl.innerHTML = cadenceCard + subsCard + billingCard + catalogCard;
  }

  if (overviewEl) {
    overviewEl.addEventListener("click", function (event) {
      const go = event.target.closest("[data-overview-go]");
      if (go) navigate(go.getAttribute("data-overview-go"));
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
      updateTabCounts();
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

  /* ------------------------------------------------------------------ ranks */

  function rankPreview(url) {
    return url
      ? '<img src="' + S.escape(url) + '" alt="" loading="lazy" decoding="async">'
      : S.icon("skull");
  }

  function renderRanks() {
    if (!ranksEl) return;
    const ranks = state.ranks;
    const custom = ranks.filter(function (rank) { return !!rank.iconUrl; }).length;
    if (ranksCountEl) {
      ranksCountEl.textContent = custom + " of " + ranks.length + " customised";
    }
    if (!ranks.length) {
      ranksEl.innerHTML = '<p class="muted">No ranks returned by the API.</p>';
      return;
    }
    ranksEl.innerHTML = ranks
      .map(function (item) {
        const levels = (item.milestones || []).join(" · ");
        return (
          '<article class="rank-admin-item">' +
            '<span class="rank-admin-medal" data-rank-preview="' + S.escape(item.rank) + '">' +
              rankPreview(item.iconUrl) + "</span>" +
            '<div class="rank-admin-copy">' +
              "<strong>" + S.escape(item.rank) + "</strong>" +
              '<span class="mono">Levels ' + S.escape(levels) + "</span>" +
              '<span class="rank-admin-state">' +
                (item.iconUrl ? "Custom icon" : "Default insignia") + "</span>" +
            "</div>" +
            '<form class="rank-admin-form" data-rank-form data-rank="' + S.escape(item.rank) + '">' +
              '<input class="input rank-admin-url" name="iconUrl" type="text" spellcheck="false" ' +
                'value="' + S.escape(item.iconUrl || "") + '" ' +
                'placeholder="/assets/img/ranks/' + S.escape(item.rank.toLowerCase()) +
                '.webp or https://…" aria-label="' + S.escape(item.rank) + ' insignia URL">' +
              '<button class="btn btn-sm btn-primary" type="submit">Save</button>' +
              '<button class="btn btn-sm btn-ghost" type="button" data-rank-clear' +
                (item.iconUrl ? "" : " disabled") + ">Clear</button>" +
            "</form>" +
          "</article>"
        );
      })
      .join("");
  }

  async function loadRanks() {
    if (!ranksEl) return;
    try {
      const data = await adminApi("/api/admin/ranks");
      state.ranks = data.items || [];
      state.ranksLoaded = true;
      renderRanks();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      ranksEl.innerHTML = '<p class="muted">Ranks unavailable. ' + S.escape(err.message || "") + "</p>";
    }
  }

  if (ranksEl) {
    ranksEl.addEventListener("input", function (event) {
      const input = event.target.closest('input[name="iconUrl"]');
      if (!input) return;
      const form = input.closest("[data-rank-form]");
      const preview = form && ranksEl.querySelector(
        '[data-rank-preview="' + form.getAttribute("data-rank") + '"]'
      );
      if (preview) preview.innerHTML = rankPreview(input.value.trim());
    });

    ranksEl.addEventListener("submit", async function (event) {
      const form = event.target.closest("[data-rank-form]");
      if (!form) return;
      event.preventDefault();
      const rank = form.getAttribute("data-rank");
      const input = form.querySelector('input[name="iconUrl"]');
      const saveBtn = form.querySelector('button[type="submit"]');
      const url = (input.value || "").trim();
      if (!/^(https?:\/\/|\/)/.test(url)) {
        S.toast("Use an http(s) image URL or a path starting with /.", "warn");
        input.focus();
        return;
      }
      saveBtn.disabled = true;
      try {
        await adminApi("/api/admin/ranks/" + encodeURIComponent(rank), {
          method: "PUT",
          body: JSON.stringify({ iconUrl: url }),
        });
        S.toast(rank + " icon saved.", "ok");
        await loadRanks();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        S.toast(err.message, "warn");
      }
    });

    ranksEl.addEventListener("click", async function (event) {
      const clear = event.target.closest("[data-rank-clear]");
      if (!clear) return;
      const form = clear.closest("[data-rank-form]");
      if (!form) return;
      const rank = form.getAttribute("data-rank");
      const ok = await confirmDialog({
        title: "Clear " + rank + " icon?",
        body: "The default skull insignia returns on the dashboard, dossier and leaderboard.",
        confirm: "Clear icon",
      });
      if (!ok) return;
      clear.disabled = true;
      try {
        await adminApi("/api/admin/ranks/" + encodeURIComponent(rank), { method: "DELETE" });
        S.toast(rank + " icon cleared.", "ok");
        await loadRanks();
      } catch (err) {
        clear.disabled = false;
        if (authExpired(err)) return;
        S.toast(err.message, "warn");
      }
    });
  }

  /* ------------------------------------------------------ tracks, paths, slider */

  function collectionState(kind) {
    return kind === "tracks"
      ? { items: state.tracksAdmin, el: tracksAdminEl, countEl: tracksAdminCountEl, label: "track" }
      : { items: state.pathsAdmin, el: pathsAdminEl, countEl: pathsAdminCountEl, label: "path" };
  }

  function collectionById(kind, id) {
    return collectionState(kind).items.filter(function (item) { return item.id === id; })[0];
  }

  function collectionClamp(text, limit) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length <= limit) return clean;
    return clean.slice(0, limit - 1).trim() + "…";
  }

  function collectionThumb(image, iconName) {
    if (image) {
      return '<span class="path-admin-thumb"><img src="' + S.escape(image) +
        '" alt="" loading="lazy" decoding="async"></span>';
    }
    return '<span class="path-admin-thumb is-glyph">' + S.icon(iconName || "route") + "</span>";
  }

  // The dashboard slider is a 1920x600 (16:5) frame that shows the whole image.
  // Mirror that here so an operator can paste a link and see the real fit.
  function slideBannerPreview(url, note) {
    const src = String(url || "").trim();
    return (
      '<span class="slide-banner-frame' + (src ? "" : " is-empty") + '">' +
        (src
          ? '<img src="' + S.escape(src) + '" alt="" loading="lazy" decoding="async">'
          : S.icon("box")) +
      "</span>" +
      '<span class="slide-banner-note">' + S.escape(note) + "</span>"
    );
  }

  function renderCollections(kind) {
    const view = collectionState(kind);
    if (!view.el) return;
    if (view.countEl) {
      view.countEl.textContent = view.items.length ? view.items.length + " total" : "";
    }
    if (!view.items.length) {
      view.el.innerHTML = '<p class="muted">No ' + view.label + 's yet. Create the first one.</p>';
      return;
    }
    view.el.innerHTML = view.items.map(function (item) {
      return (
        '<article class="path-admin-item">' +
          collectionThumb(item.image, item.icon) +
          '<div class="path-admin-copy">' +
            "<strong>" + S.escape(item.title) + "</strong>" +
            '<span class="path-admin-meta">' + S.escape(item.slug) + " · " +
              item.labCount + " " + S.plural(item.labCount, "lab") + " · " +
              S.escape(S.diffLabel(item.difficulty)) + " · " + S.escape(item.accent) + "</span>" +
            '<span class="path-admin-desc">' +
              S.escape(collectionClamp(item.description || item.tagline, 140)) + "</span>" +
          "</div>" +
          '<div class="path-admin-actions">' +
            '<button class="btn btn-sm" type="button" data-collection-edit data-kind="' + kind +
              '" data-id="' + S.escape(item.id) + '">Edit</button>' +
            '<button class="btn btn-sm btn-danger" type="button" data-collection-delete data-kind="' +
              kind + '" data-id="' + S.escape(item.id) + '">Delete</button>' +
          "</div>" +
        "</article>"
      );
    }).join("");
  }

  function renderSlides() {
    if (!slidesAdminEl) return;
    if (slidesAdminCountEl) {
      const live = state.slides.filter(function (slide) { return slide.isActive; }).length;
      slidesAdminCountEl.textContent = state.slides.length
        ? live + " live · " + state.slides.length + " total"
        : "";
    }
    if (!state.slides.length) {
      slidesAdminEl.innerHTML = '<p class="muted">No slides yet. The dashboard carousel stays hidden until one is published.</p>';
      return;
    }
    slidesAdminEl.innerHTML = state.slides.map(function (slide) {
      return (
        '<article class="path-admin-item' + (slide.isActive ? "" : " is-retired") + '">' +
          collectionThumb(slide.imageUrl, "box") +
          '<div class="path-admin-copy">' +
            "<strong>" + S.escape(slide.title) + "</strong>" +
            '<span class="path-admin-meta">' + S.escape(slide.labSlug || "no lab link") +
              " · order " + slide.position + "</span>" +
            '<span class="path-admin-desc">' + S.escape(collectionClamp(slide.body, 140)) + "</span>" +
          "</div>" +
          '<div class="path-admin-actions">' +
            '<span class="admin-status' + (slide.isActive ? " is-live" : "") + '">' +
              (slide.isActive ? "Live" : "Retired") + "</span>" +
            '<button class="btn btn-sm" type="button" data-slide-toggle data-id="' +
              S.escape(slide.id) + '">' + (slide.isActive ? "Retire" : "Publish") + "</button>" +
            '<button class="btn btn-sm" type="button" data-slide-edit data-id="' +
              S.escape(slide.id) + '">Edit</button>' +
            '<button class="btn btn-sm btn-danger" type="button" data-slide-delete data-id="' +
              S.escape(slide.id) + '">Delete</button>' +
          "</div>" +
        "</article>"
      );
    }).join("");
  }

  async function loadPathsAdmin() {
    if (!tracksAdminEl && !pathsAdminEl && !slidesAdminEl) return;
    try {
      const results = await Promise.all([
        adminApi("/api/admin/tracks"),
        adminApi("/api/admin/paths"),
        adminApi("/api/admin/recommended"),
      ]);
      state.tracksAdmin = results[0].items || [];
      state.pathsAdmin = results[1].items || [];
      state.slides = results[2].items || [];
      state.pathsLoaded = true;
      renderCollections("tracks");
      renderCollections("paths");
      renderSlides();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      const message = '<p class="muted">Curriculum unavailable. ' + S.escape(err.message || "") + "</p>";
      if (tracksAdminEl) tracksAdminEl.innerHTML = message;
      if (pathsAdminEl) pathsAdminEl.innerHTML = message;
      if (slidesAdminEl) slidesAdminEl.innerHTML = message;
    }
  }

  function collectionLabChecks(selected) {
    if (!state.labs.length) {
      return '<p class="form-hint">No labs in the catalog yet.</p>';
    }
    const chosen = {};
    (selected || []).forEach(function (id) { chosen[id] = true; });
    return state.labs
      .slice()
      .sort(function (a, b) { return String(a.title).localeCompare(String(b.title)); })
      .map(function (lab) {
        return (
          '<label class="check"><input type="checkbox" name="lab" value="' + S.escape(lab.id) + '"' +
          (chosen[lab.id] ? " checked" : "") + "><span>" + S.escape(lab.title) +
          ' · <span class="mono">' + S.escape(lab.difficulty || "") + "</span></span></label>"
        );
      })
      .join("");
  }

  function openCollectionDialog(kind, item) {
    const editing = !!item;
    const isTrack = kind === "tracks";
    const draft = item || {
      slug: "",
      title: "",
      tagline: "",
      description: "",
      difficulty: "easy",
      image: "",
      icon: isTrack ? "layers" : "route",
      accent: "blood",
      sortOrder: 0,
      labIds: [],
    };

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide path-form" role="dialog" aria-modal="true" ' +
          'aria-labelledby="path-dialog-title" novalidate>' +
        '<span class="eyebrow">' + (editing ? "Edit" : "New") + " " + (isTrack ? "track" : "path") + "</span>" +
        '<h3 id="path-dialog-title">' +
          (editing ? S.escape(collectionClamp(draft.title, 60)) : (isTrack ? "Create a track" : "Create a learning path")) +
        "</h3>" +
        '<div class="modal-form">' +
          '<div class="field-row">' +
            inputField("slug", "Slug", draft.slug, 'maxlength="80" placeholder="web-exploitation" spellcheck="false"') +
            inputField("title", "Title", draft.title, 'maxlength="120" placeholder="Web Exploitation"') +
          "</div>" +
          inputField("tagline", "Tagline", draft.tagline, 'maxlength="200" placeholder="One line that sells the run."') +
          '<label class="field"><span class="field-label">Description</span>' +
            '<textarea name="description" rows="4" maxlength="2000" placeholder="What the collection covers and how the labs build on each other.">' +
              S.escape(draft.description) + "</textarea></label>" +
          '<div class="field-row">' +
            selectField("difficulty", "Difficulty", draft.difficulty, DIFFS) +
            selectField("accent", "Accent", draft.accent, [["blood", "Blood"], ["amber", "Amber"], ["bone", "Bone"]]) +
          "</div>" +
          '<div class="field-row">' +
            inputField("icon", "Fallback glyph", draft.icon,
              'maxlength="40" placeholder="route" spellcheck="false"') +
            inputField("sortOrder", "Order", draft.sortOrder,
              'type="number" min="0" max="10000" step="1"') +
          "</div>" +
          '<div class="field-row">' +
            inputField("image", "Square thumbnail URL", draft.image,
              'maxlength="2048" placeholder="https://…/art.webp or /assets/img/art.webp" spellcheck="false"') +
            '<div class="path-admin-preview" data-path-preview>' +
              collectionThumb(draft.image, draft.icon) +
              "<span>Drawn borderless — use transparent art.</span>" +
            "</div>" +
          "</div>" +
          '<fieldset class="path-lab-picker"><legend>Labs in this ' + (isTrack ? "track" : "path") + "</legend>" +
            '<div class="check-grid">' + collectionLabChecks(draft.labIds) + "</div>" +
          "</fieldset>" +
        "</div>" +
        '<div class="form-msg" data-path-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-path-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-path-save>' +
            (editing ? "Save" : "Create") + "</button>" +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = form.querySelector("[data-path-msg]");
    const saveBtn = form.querySelector("[data-path-save]");
    const preview = form.querySelector("[data-path-preview]");
    const imageInput = form.querySelector('input[name="image"]');
    const iconInput = form.querySelector('input[name="icon"]');

    function refreshPreview() {
      preview.innerHTML = collectionThumb(
        (imageInput.value || "").trim(), (iconInput.value || "").trim() || draft.icon
      ) + "<span>Drawn borderless — use transparent art.</span>";
    }
    if (imageInput) imageInput.addEventListener("input", refreshPreview);
    if (iconInput) iconInput.addEventListener("input", refreshPreview);

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-path-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        slug: fieldValue(form, "slug").trim(),
        title: fieldValue(form, "title").trim(),
        tagline: fieldValue(form, "tagline").trim(),
        description: fieldValue(form, "description").trim(),
        difficulty: fieldValue(form, "difficulty"),
        accent: fieldValue(form, "accent"),
        icon: fieldValue(form, "icon").trim(),
        sortOrder: parseInt(fieldValue(form, "sortOrder"), 10) || 0,
        image: fieldValue(form, "image").trim(),
        labIds: Array.prototype.map.call(
          form.querySelectorAll('input[name="lab"]:checked'),
          function (input) { return input.value; }
        ),
      };

      if (!payload.slug || !payload.title) {
        setMsg(msg, "Slug and title are required.", "bad");
        return;
      }
      if (payload.image && !/^(https?:\/\/|\/)/.test(payload.image)) {
        setMsg(msg, "Use an http(s) image URL or a site path starting with /.", "bad");
        return;
      }

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        if (editing) {
          await adminApi("/api/admin/" + kind + "/" + encodeURIComponent(item.id), {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await adminApi("/api/admin/" + kind, {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        close();
        S.toast((isTrack ? "Track" : "Path") + (editing ? " updated." : " created."), "ok");
        await loadPathsAdmin();
        await load();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message, "bad");
      }
    });

    const first = form.querySelector('input[name="slug"]');
    if (first) first.focus();
  }

  async function deleteCollection(kind, item) {
    if (!window.confirm('Delete "' + item.title + '"? Lab membership is removed, labs stay in the catalog.')) {
      return;
    }
    try {
      await adminApi("/api/admin/" + kind + "/" + encodeURIComponent(item.id), { method: "DELETE" });
      S.toast((kind === "tracks" ? "Track" : "Path") + " deleted.", "ok");
      await loadPathsAdmin();
      await load();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  function slideById(id) {
    return state.slides.filter(function (slide) { return slide.id === id; })[0];
  }

  function labOptions(selected) {
    let html = '<option value="">No lab link</option>';
    state.labs
      .slice()
      .sort(function (a, b) { return String(a.title).localeCompare(String(b.title)); })
      .forEach(function (lab) {
        html += '<option value="' + S.escape(lab.slug) + '"' +
          (lab.slug === selected ? " selected" : "") + ">" + S.escape(lab.title) + "</option>";
      });
    return '<label class="field"><span class="field-label">Linked lab</span>' +
      '<select name="labSlug">' + html + "</select></label>";
  }

  function openSlideDialog(slide) {
    const editing = !!slide;
    const draft = slide || {
      labSlug: "",
      eyebrow: "Recommended",
      title: "",
      body: "",
      imageUrl: "",
      imageAlt: "",
      ctaLabel: "Open lab",
      isActive: true,
    };

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide path-form" role="dialog" aria-modal="true" ' +
          'aria-labelledby="slide-dialog-title" novalidate>' +
        '<span class="eyebrow">' + (editing ? "Edit slide" : "New slide") + "</span>" +
        '<h3 id="slide-dialog-title">' +
          (editing ? S.escape(collectionClamp(draft.title, 60)) : "Add a dashboard slide") + "</h3>" +
        '<div class="modal-form">' +
          '<div class="field-row">' +
            labOptions(draft.labSlug) +
            inputField("position", "Order", editing ? draft.position : "",
              'type="number" min="0" max="10000" step="1" placeholder="End of rotation"') +
          "</div>" +
          '<div class="field-row">' +
            inputField("eyebrow", "Eyebrow", draft.eyebrow, 'maxlength="60" placeholder="Recommended · Web"') +
            inputField("ctaLabel", "Button label", draft.ctaLabel, 'maxlength="40" placeholder="Open lab"') +
          "</div>" +
          inputField("title", "Title", draft.title, 'maxlength="120" placeholder="Start where the shell lands."') +
          '<label class="field"><span class="field-label">Copy</span>' +
            '<textarea name="body" rows="3" maxlength="400" placeholder="Two lines on why this lab is worth the next hour.">' +
              S.escape(draft.body) + "</textarea></label>" +
          '<div class="field-row">' +
            inputField("imageUrl", "Image link · 1920 × 600", draft.imageUrl,
              'maxlength="2048" placeholder="https://…/banner.webp or /assets/img/slides/lab.webp" spellcheck="false"') +
            inputField("imageAlt", "Image alt text", draft.imageAlt,
              'maxlength="200" placeholder="Skully holding a lab machine"') +
          "</div>" +
          '<div class="path-admin-preview is-banner" data-slide-preview>' +
            slideBannerPreview(draft.imageUrl, "") +
          "</div>" +
          checkField("isActive", "Show in the dashboard carousel", draft.isActive) +
        "</div>" +
        '<div class="form-msg" data-slide-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-slide-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-slide-save>' +
            (editing ? "Save slide" : "Create slide") + "</button>" +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = form.querySelector("[data-slide-msg]");
    const saveBtn = form.querySelector("[data-slide-save]");
    const preview = form.querySelector("[data-slide-preview]");
    const imageInput = form.querySelector('input[name="imageUrl"]');
    const previewHelp = "Paste a direct image link. 1920 × 600 fills the slider exactly; other sizes are shown whole, never cropped.";
    let previewProbe = null;

    function refreshSlidePreview() {
      if (!imageInput || !preview) return;
      const url = imageInput.value.trim();
      if (!url) {
        preview.innerHTML = slideBannerPreview("", previewHelp);
        return;
      }
      if (url.indexOf("http://") === 0 && window.location.protocol === "https:") {
        preview.innerHTML = slideBannerPreview("",
          "Use https:// instead of http:// — browsers block insecure images on the live site.");
        return;
      }
      preview.innerHTML = slideBannerPreview(url, "Checking image size…");
      if (previewProbe) {
        previewProbe.onload = null;
        previewProbe.onerror = null;
      }
      const probe = new Image();
      previewProbe = probe;
      probe.onload = function () {
        if (previewProbe !== probe) return;
        const width = probe.naturalWidth;
        const height = probe.naturalHeight;
        let note;
        if (width === 1920 && height === 600) {
          note = "1920 × 600 — perfect fit, edge to edge.";
        } else {
          const ratio = height ? (width / height).toFixed(2) : "?";
          note = width + " × " + height + " (" + ratio + ":1) — the whole image is shown and letterboxed. Use 1920 × 600 (16:5) to fill the slide.";
        }
        preview.innerHTML = slideBannerPreview(url, note);
      };
      probe.onerror = function () {
        if (previewProbe !== probe) return;
        preview.innerHTML = slideBannerPreview("",
          "That link did not load. Use a direct image URL ending in .webp, .png, .jpg or .jpeg.");
      };
      probe.src = url;
    }

    if (imageInput) {
      imageInput.addEventListener("input", refreshSlidePreview);
      imageInput.addEventListener("change", refreshSlidePreview);
      refreshSlidePreview();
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
      if (event.target === scrim || event.target.closest("[data-slide-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const positionRaw = fieldValue(form, "position").trim();
      const payload = {
        position: positionRaw === "" ? null : parseInt(positionRaw, 10),
        labSlug: fieldValue(form, "labSlug").trim(),
        eyebrow: fieldValue(form, "eyebrow").trim(),
        title: fieldValue(form, "title").trim(),
        body: fieldValue(form, "body").trim(),
        imageUrl: fieldValue(form, "imageUrl").trim(),
        imageAlt: fieldValue(form, "imageAlt").trim(),
        ctaLabel: fieldValue(form, "ctaLabel").trim(),
        isActive: isChecked(form, "isActive"),
      };

      if (!payload.title) {
        setMsg(msg, "Give the slide a title.", "bad");
        return;
      }
      if (payload.imageUrl && !/^(https?:\/\/|\/)/.test(payload.imageUrl)) {
        setMsg(msg, "Use an http(s) image URL or a site path starting with /.", "bad");
        return;
      }
      if (payload.position !== null && (isNaN(payload.position) || payload.position < 0)) {
        setMsg(msg, "Order must be a number of 0 or more.", "bad");
        return;
      }

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        if (editing) {
          await adminApi("/api/admin/recommended/" + encodeURIComponent(slide.id), {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await adminApi("/api/admin/recommended", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        close();
        S.toast(editing ? "Slide updated." : "Slide created.", "ok");
        await loadPathsAdmin();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message, "bad");
      }
    });

    const titleInput = form.querySelector('input[name="title"]');
    if (titleInput) titleInput.focus();
  }

  async function toggleSlide(slide) {
    const payload = {
      position: null,
      labSlug: slide.labSlug,
      eyebrow: slide.eyebrow,
      title: slide.title,
      body: slide.body,
      imageUrl: slide.imageUrl,
      imageAlt: slide.imageAlt,
      ctaLabel: slide.ctaLabel,
      isActive: !slide.isActive,
    };
    try {
      await adminApi("/api/admin/recommended/" + encodeURIComponent(slide.id), {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      await loadPathsAdmin();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function deleteSlide(slide) {
    if (!window.confirm('Delete the slide "' + slide.title + '"?')) return;
    try {
      await adminApi("/api/admin/recommended/" + encodeURIComponent(slide.id), { method: "DELETE" });
      S.toast("Slide deleted.", "ok");
      await loadPathsAdmin();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  function wirePathAdmin() {
    if (tracksAdminEl) {
      tracksAdminEl.addEventListener("click", function (event) {
        const edit = event.target.closest("[data-collection-edit]");
        if (edit) {
          const item = collectionById(edit.getAttribute("data-kind"), edit.getAttribute("data-id"));
          if (item) openCollectionDialog(edit.getAttribute("data-kind"), item);
          return;
        }
        const remove = event.target.closest("[data-collection-delete]");
        if (remove) {
          const item = collectionById(remove.getAttribute("data-kind"), remove.getAttribute("data-id"));
          if (item) deleteCollection(remove.getAttribute("data-kind"), item);
        }
      });
    }
    if (pathsAdminEl) {
      pathsAdminEl.addEventListener("click", function (event) {
        const edit = event.target.closest("[data-collection-edit]");
        if (edit) {
          const item = collectionById(edit.getAttribute("data-kind"), edit.getAttribute("data-id"));
          if (item) openCollectionDialog(edit.getAttribute("data-kind"), item);
          return;
        }
        const remove = event.target.closest("[data-collection-delete]");
        if (remove) {
          const item = collectionById(remove.getAttribute("data-kind"), remove.getAttribute("data-id"));
          if (item) deleteCollection(remove.getAttribute("data-kind"), item);
        }
      });
    }
    if (slidesAdminEl) {
      slidesAdminEl.addEventListener("click", function (event) {
        const toggle = event.target.closest("[data-slide-toggle]");
        if (toggle) {
          const slide = slideById(toggle.getAttribute("data-id"));
          if (slide) toggleSlide(slide);
          return;
        }
        const edit = event.target.closest("[data-slide-edit]");
        if (edit) {
          const slide = slideById(edit.getAttribute("data-id"));
          if (slide) openSlideDialog(slide);
          return;
        }
        const remove = event.target.closest("[data-slide-delete]");
        if (remove) {
          const slide = slideById(remove.getAttribute("data-id"));
          if (slide) deleteSlide(slide);
        }
      });
    }
    if (trackNewBtn) trackNewBtn.addEventListener("click", function () { openCollectionDialog("tracks", null); });
    if (pathNewBtn) pathNewBtn.addEventListener("click", function () { openCollectionDialog("paths", null); });
    if (slideNewBtn) slideNewBtn.addEventListener("click", function () { openSlideDialog(null); });
  }

  wirePathAdmin();

  /* --------------------------------------------------- universities & seats */

  function organizationById(id) {
    return state.orgs.filter(function (org) { return org.id === id; })[0];
  }

  function organizationGlyph(org) {
    if (org.logoUrl) {
      return '<span class="path-admin-thumb"><img src="' + S.escape(org.logoUrl) +
        '" alt="" loading="lazy" decoding="async"></span>';
    }
    return '<span class="path-admin-thumb is-glyph">' +
      S.icon(org.kind === "company" ? "building" : "cap") + "</span>";
  }

  function organizationVisibility(org) {
    if (!org.isActive) return '<span class="admin-status">Inactive</span>';
    if (!org.isPublic) return '<span class="admin-status">Unlisted</span>';
    return '<span class="admin-status is-live">Public</span>';
  }

  function renderOrganizations() {
    if (!orgsEl) return;
    if (orgsCountEl) orgsCountEl.textContent = state.orgs.length ? state.orgs.length + " total" : "";
    if (!state.orgs.length) {
      orgsEl.innerHTML = '<p class="muted">No organizations yet. Approve a seat request or create one directly.</p>';
      return;
    }
    orgsEl.innerHTML = state.orgs.map(function (org) {
      const domains = (org.domains || []).join(", ") || "no domains";
      const staff = org.staff || [];
      const staffText = staff.length
        ? staff.map(function (m) {
            return S.escape(m.handle) + " (" + (m.role === "admin" ? "admin" : "teacher") + ")";
          }).join(", ")
        : "no staff appointed";
      return (
        '<article class="path-admin-item">' +
          organizationGlyph(org) +
          '<div class="path-admin-copy">' +
            "<strong>" + S.escape(org.name) + "</strong>" +
            '<span class="path-admin-meta">' + S.escape(org.slug) + " · " +
              (org.kind === "company" ? "Company" : "University") +
              (org.country ? " · " + S.escape(org.country) : "") +
              " · " + S.formatCount(org.seats) + " " + S.plural(org.seats, "seat") +
              " · " + S.formatCount(org.classes || 0) + " " +
              S.plural(org.classes || 0, "batch", "batches") + "</span>" +
            '<span class="path-admin-desc">' + S.escape(domains) + " · " +
              S.formatCount(org.members) + " " + S.plural(org.members, "member") + " · " +
              S.formatCount(org.respects) + " respects</span>" +
            '<span class="path-admin-desc">Staff: ' + staffText + "</span>" +
          "</div>" +
          '<div class="path-admin-actions">' +
            organizationVisibility(org) +
            '<button class="btn btn-sm" type="button" data-org-staff data-id="' +
              S.escape(org.id) + '">Staff</button>' +
            '<button class="btn btn-sm" type="button" data-org-edit data-id="' +
              S.escape(org.id) + '">Edit</button>' +
            '<button class="btn btn-sm btn-danger" type="button" data-org-delete data-id="' +
              S.escape(org.id) + '">Delete</button>' +
          "</div>" +
        "</article>"
      );
    }).join("");
  }

  function appStatusChip(status) {
    const labels = { new: "New", contacted: "Contacted", approved: "Approved", declined: "Declined" };
    const live = status === "new" || status === "approved";
    return '<span class="admin-status' + (live ? " is-live" : "") + '">' +
      (labels[status] || status) + "</span>";
  }

  function renderOrganizationApps() {
    if (!appsEl) return;
    const pending = state.orgApps.filter(function (app) { return app.status === "new"; }).length;
    if (appsCountEl) {
      appsCountEl.textContent = state.orgApps.length
        ? pending + " new · " + state.orgApps.length + " total"
        : "";
    }
    if (!state.orgApps.length) {
      appsEl.innerHTML = '<p class="muted">No seat requests yet. The public form writes to this list.</p>';
      return;
    }
    appsEl.innerHTML = state.orgApps.map(function (app) {
      const meta = [
        app.kind === "company" ? "Company" : "University",
        app.domain,
        S.formatCount(app.seats) + " requested " + S.plural(app.seats, "seat"),
      ];
      if (app.country) meta.push(app.country);
      const contact = [app.contactName, app.contactEmail].filter(Boolean).join(" · ");
      const actions = [appStatusChip(app.status)];
      if (app.status !== "approved") {
        actions.push('<button class="btn btn-sm btn-primary" type="button" data-app-approve data-id="' +
          S.escape(app.id) + '">Approve</button>');
      }
      if (app.status === "new") {
        actions.push('<button class="btn btn-sm" type="button" data-app-contact data-id="' +
          S.escape(app.id) + '">Mark contacted</button>');
      }
      if (app.status !== "declined" && app.status !== "approved") {
        actions.push('<button class="btn btn-sm" type="button" data-app-decline data-id="' +
          S.escape(app.id) + '">Decline</button>');
      }
      actions.push('<button class="btn btn-sm btn-danger" type="button" data-app-delete data-id="' +
        S.escape(app.id) + '">Delete</button>');
      return (
        '<article class="path-admin-item">' +
          '<span class="path-admin-thumb is-glyph">' +
            S.icon(app.kind === "company" ? "building" : "cap") + "</span>" +
          '<div class="path-admin-copy">' +
            "<strong>" + S.escape(app.name) + "</strong>" +
            '<span class="path-admin-meta">' + S.escape(meta.join(" · ")) + "</span>" +
            (contact ? '<span class="path-admin-desc">' + S.escape(contact) + "</span>" : "") +
            (app.message
              ? '<span class="path-admin-desc">' + S.escape(collectionClamp(app.message, 180)) + "</span>"
              : "") +
          "</div>" +
          '<div class="path-admin-actions">' + actions.join("") + "</div>" +
        "</article>"
      );
    }).join("");
  }

  async function loadUniversitiesAdmin() {
    if (!orgsEl && !appsEl) return;
    try {
      const results = await Promise.all([
        adminApi("/api/admin/organizations"),
        adminApi("/api/admin/organization-applications"),
      ]);
      state.orgs = results[0].items || [];
      state.orgApps = results[1].items || [];
      state.orgsLoaded = true;
      renderOrganizations();
      renderOrganizationApps();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      const message = '<p class="muted">Seat programs unavailable. ' + S.escape(err.message || "") + "</p>";
      if (orgsEl) orgsEl.innerHTML = message;
      if (appsEl) appsEl.innerHTML = message;
    }
  }

  function normalizeDomainInput(raw) {
    let d = String(raw || "").trim().toLowerCase();
    d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    const cut = d.search(/[/?#]/);
    if (cut !== -1) d = d.slice(0, cut);
    const at = d.lastIndexOf("@");
    if (at !== -1) d = d.slice(at + 1);
    d = d.replace(/^\*\./, "");
    d = d.replace(/^www\./, "");
    d = d.replace(/\.+$/, "");
    const colon = d.indexOf(":");
    if (colon !== -1) d = d.slice(0, colon);
    return d.trim();
  }

  function domainRowHTML(value) {
    return (
      '<div class="domain-row">' +
        '<input data-domain-input value="' + S.escape(value || "") + '" ' +
          'maxlength="120" placeholder="nust.edu.pk" spellcheck="false" autocomplete="off" ' +
          'aria-label="Email domain">' +
        '<button type="button" class="icon-btn" data-domain-remove aria-label="Remove domain">' +
          S.icon("x") + "</button>" +
      "</div>"
    );
  }

  function openOrganizationDialog(org) {
    const editing = !!org;
    const draft = org || {
      slug: "",
      name: "",
      kind: "university",
      country: "",
      websiteUrl: "",
      logoUrl: "",
      about: "",
      seats: 0,
      seatPricePkr: 0,
      seatPeriodDays: 365,
      billingEmail: "",
      isPublic: true,
      isActive: true,
      domains: [],
    };

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide path-form" role="dialog" aria-modal="true" ' +
          'aria-labelledby="org-dialog-title" novalidate>' +
        '<span class="eyebrow">' + (editing ? "Edit organization" : "New organization") + "</span>" +
        '<h3 id="org-dialog-title">' +
          (editing ? S.escape(collectionClamp(draft.name, 60)) : "Open a seat program") + "</h3>" +
        '<div class="modal-form">' +
          '<div class="field-row">' +
            inputField("slug", "Slug", draft.slug, 'maxlength="80" placeholder="nust-pk" spellcheck="false"') +
            inputField("name", "Name", draft.name, 'maxlength="120" placeholder="NUST"') +
          "</div>" +
          '<div class="field-row">' +
            selectField("kind", "Type", draft.kind, [["university", "University"], ["company", "Company"]]) +
            inputField("country", "Country", draft.country, 'maxlength="80" placeholder="Pakistan"') +
          "</div>" +
          '<div class="field">' +
            '<span class="field-label">Email domains</span>' +
            '<div class="domain-editor" data-org-domains>' +
              ((draft.domains || []).length ? draft.domains : [""]).map(domainRowHTML).join("") +
            "</div>" +
            '<button type="button" class="btn btn-sm btn-ghost domain-add" data-org-domain-add>Add domain</button>' +
            '<span class="field-help">One domain per field. Existing accounts on these domains attach immediately; new sign-ups group automatically.</span>' +
          "</div>" +
          '<div class="field-row three">' +
            inputField("seats", "Seats", draft.seats, 'type="number" min="0" max="100000" step="1"') +
            inputField("seatPricePkr", "Price / seat (PKR)", draft.seatPricePkr, 'type="number" min="0" max="100000000" step="1"') +
            inputField("seatPeriodDays", "Term (days)", draft.seatPeriodDays, 'type="number" min="1" max="3650" step="1"') +
          "</div>" +
          '<div class="field-row">' +
            inputField("billingEmail", "Billing email", draft.billingEmail, 'maxlength="200" placeholder="billing@nust.edu.pk" spellcheck="false"') +
            inputField("websiteUrl", "Website URL", draft.websiteUrl, 'maxlength="500" placeholder="https://nust.edu.pk" spellcheck="false"') +
          "</div>" +
          inputField("logoUrl", "Logo URL", draft.logoUrl, 'maxlength="500" placeholder="https://…/logo.webp or /assets/img/logo.webp" spellcheck="false"') +
          '<label class="field"><span class="field-label">About</span>' +
            '<textarea name="about" rows="3" maxlength="1000" placeholder="One or two lines for the public board.">' +
              S.escape(draft.about) + "</textarea></label>" +
          '<div class="field-row">' +
            checkField("isPublic", "List on the public board", draft.isPublic) +
            checkField("isActive", "Attribute accounts from these domains", draft.isActive) +
          "</div>" +
        "</div>" +
        '<div class="form-msg" data-org-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-org-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-org-save>' +
            (editing ? "Save" : "Create") + "</button>" +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = form.querySelector("[data-org-msg]");
    const saveBtn = form.querySelector("[data-org-save]");
    const domainWrap = form.querySelector("[data-org-domains]");
    const addDomainBtn = form.querySelector("[data-org-domain-add]");

    function syncDomainRows() {
      const rows = domainWrap.querySelectorAll(".domain-row");
      Array.prototype.forEach.call(rows, function (row) {
        const remove = row.querySelector("[data-domain-remove]");
        if (remove) remove.hidden = rows.length <= 1;
      });
      addDomainBtn.disabled = rows.length >= MAX_DOMAINS;
    }

    addDomainBtn.addEventListener("click", function () {
      if (domainWrap.querySelectorAll(".domain-row").length >= MAX_DOMAINS) return;
      domainWrap.insertAdjacentHTML("beforeend", domainRowHTML(""));
      syncDomainRows();
      const inputs = domainWrap.querySelectorAll("[data-domain-input]");
      inputs[inputs.length - 1].focus();
    });
    domainWrap.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-domain-remove]");
      if (!btn) return;
      const row = btn.closest(".domain-row");
      if (domainWrap.querySelectorAll(".domain-row").length <= 1) return;
      row.remove();
      syncDomainRows();
    });
    domainWrap.addEventListener("focusout", function (event) {
      const input = event.target.closest("[data-domain-input]");
      if (!input) return;
      if (input.value.trim()) input.value = normalizeDomainInput(input.value);
    });
    domainWrap.addEventListener("input", function (event) {
      const input = event.target.closest("[data-domain-input]");
      if (input) input.removeAttribute("aria-invalid");
    });
    syncDomainRows();

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-org-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const domains = [];
      const seenDomains = {};
      let invalidDomain = null;
      Array.prototype.forEach.call(domainWrap.querySelectorAll("[data-domain-input]"), function (input) {
        input.removeAttribute("aria-invalid");
        if (!input.value.trim()) return;
        input.value = normalizeDomainInput(input.value);
        const domain = input.value;
        if (domain.length > 120 || !DOMAIN_RE.test(domain)) {
          if (!invalidDomain) invalidDomain = { input: input, value: domain };
          return;
        }
        if (seenDomains[domain]) return;
        seenDomains[domain] = true;
        domains.push(domain);
      });

      const payload = {
        slug: fieldValue(form, "slug").trim().toLowerCase(),
        name: fieldValue(form, "name").trim(),
        kind: fieldValue(form, "kind"),
        country: fieldValue(form, "country").trim(),
        domains: domains,
        seats: parseInt(fieldValue(form, "seats"), 10) || 0,
        seatPricePkr: parseInt(fieldValue(form, "seatPricePkr"), 10) || 0,
        seatPeriodDays: parseInt(fieldValue(form, "seatPeriodDays"), 10) || 365,
        billingEmail: fieldValue(form, "billingEmail").trim(),
        websiteUrl: fieldValue(form, "websiteUrl").trim(),
        logoUrl: fieldValue(form, "logoUrl").trim(),
        about: fieldValue(form, "about").trim(),
        isPublic: isChecked(form, "isPublic"),
        isActive: isChecked(form, "isActive"),
      };

      if (!SLUG_RE.test(payload.slug)) {
        setMsg(msg, "Slug must be lowercase letters, numbers and dashes.", "bad");
        return;
      }
      if (payload.name.length < 2) {
        setMsg(msg, "A name is required.", "bad");
        return;
      }
      if (invalidDomain) {
        invalidDomain.input.setAttribute("aria-invalid", "true");
        invalidDomain.input.focus();
        setMsg(msg, '"' + collectionClamp(invalidDomain.value, 80) +
          '" is not a valid email domain. Enter the part after @ in an email, like nust.edu.pk.', "bad");
        return;
      }
      if (!payload.domains.length) {
        setMsg(msg, "Add at least one email domain.", "bad");
        return;
      }
      if (payload.websiteUrl && !/^https?:\/\//.test(payload.websiteUrl)) {
        setMsg(msg, "Website must start with http:// or https://.", "bad");
        return;
      }
      if (payload.logoUrl && !/^(https?:\/\/|\/)/.test(payload.logoUrl)) {
        setMsg(msg, "Logo must be an http(s) URL or a site path starting with /.", "bad");
        return;
      }

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        if (editing) {
          await adminApi("/api/admin/organizations/" + encodeURIComponent(org.id), {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await adminApi("/api/admin/organizations", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        close();
        S.toast("Organization " + (editing ? "updated." : "created."), "ok");
        await loadUniversitiesAdmin();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message, "bad");
        const text = String(err.message || "").toLowerCase();
        let conflicting = null;
        Array.prototype.forEach.call(domainWrap.querySelectorAll("[data-domain-input]"), function (input) {
          const value = input.value.trim().toLowerCase();
          if (value && text.indexOf(value) !== -1) {
            input.setAttribute("aria-invalid", "true");
            if (!conflicting) conflicting = input;
          }
        });
        if (conflicting) conflicting.focus();
      }
    });

    const first = form.querySelector('input[name="slug"]');
    if (first) first.focus();
  }

  function staffRoleLabel(role) {
    return role === "admin" ? "University admin" : "Teacher";
  }

  function openStaffDialog(org) {
    const base = "/api/admin/organizations/" + encodeURIComponent(org.id) + "/staff";
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide path-form" role="dialog" aria-modal="true" ' +
          'aria-labelledby="org-staff-title" novalidate>' +
        '<span class="eyebrow">University staff</span>' +
        '<h3 id="org-staff-title">' + S.escape(collectionClamp(org.name, 60)) + "</h3>" +
        '<p class="admin-note">University admins create batches, manage every batch in the ' +
          "organization and grant the teacher attribute. Teachers create batches and manage the " +
          "batches they own. Only active accounts on this organization's email domains can hold a " +
          "staff role.</p>" +
        '<div class="path-admin-list" data-staff-list><p class="muted">Loading staff…</p></div>' +
        '<div class="field-row">' +
          '<label class="field"><span class="field-label">Account email</span>' +
            '<input name="email" type="email" maxlength="200" placeholder="teacher@university.edu" ' +
              'autocomplete="off" spellcheck="false">' +
            '<span class="field-help">Existing account on one of the organization\'s domains.</span>' +
          "</label>" +
          selectField("role", "Role", "teacher", [["teacher", "Teacher"], ["admin", "University admin"]]) +
        "</div>" +
        '<div class="form-msg" data-staff-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-staff-cancel>Close</button>' +
          '<button type="submit" class="btn btn-primary" data-staff-add>Appoint</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const listEl = form.querySelector("[data-staff-list]");
    const msg = form.querySelector("[data-staff-msg]");
    const addBtn = form.querySelector("[data-staff-add]");

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-staff-cancel]")) close();
    });

    async function refresh() {
      try {
        const data = await adminApi(base);
        const items = data.items || [];
        if (!items.length) {
          listEl.innerHTML = '<p class="muted">No staff yet. Appoint the first university admin below.</p>';
          return;
        }
        listEl.innerHTML = items.map(function (m) {
          return (
            '<article class="path-admin-item">' +
              '<span class="path-admin-thumb is-glyph">' +
                S.icon(m.role === "admin" ? "shield" : "cap") + "</span>" +
              '<div class="path-admin-copy">' +
                "<strong>" + S.escape(m.handle) + "</strong>" +
                '<span class="path-admin-meta">' + S.escape(m.email) + " · " +
                  staffRoleLabel(m.role) + "</span>" +
                '<span class="path-admin-desc">' + S.formatCount(m.classCount || 0) + " " +
                  S.plural(m.classCount || 0, "batch", "batches") + " owned</span>" +
              "</div>" +
              '<div class="path-admin-actions">' +
                '<span class="admin-status is-live">' + staffRoleLabel(m.role) + "</span>" +
                '<button class="btn btn-sm btn-danger" type="button" data-staff-remove data-id="' +
                  S.escape(m.userId) + '" data-handle="' + S.escape(m.handle) + '">Remove</button>' +
              "</div>" +
            "</article>"
          );
        }).join("");
      } catch (err) {
        if (authExpired(err)) return;
        listEl.innerHTML = '<p class="muted">Staff list unavailable. ' + S.escape(err.message || "") + "</p>";
      }
    }

    listEl.addEventListener("click", async function (event) {
      const remove = event.target.closest("[data-staff-remove]");
      if (!remove) return;
      const handle = remove.getAttribute("data-handle") || "this account";
      if (!window.confirm('Remove "' + handle + '" from ' + org.name + " staff? Batches they teach stay in the organization and become unassigned.")) {
        return;
      }
      remove.disabled = true;
      try {
        await adminApi(base + "/" + encodeURIComponent(remove.getAttribute("data-id")), {
          method: "DELETE",
        });
        S.toast("Staff role removed.", "ok");
        await refresh();
        await loadUniversitiesAdmin();
      } catch (err) {
        remove.disabled = false;
        if (authExpired(err)) return;
        S.toast(err.message || "Could not remove staff.", "warn");
      }
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const email = fieldValue(form, "email").trim().toLowerCase();
      const role = fieldValue(form, "role") || "teacher";
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
        setMsg(msg, "Enter a valid account email on the university domains.", "bad");
        return;
      }
      addBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        await adminApi(base, {
          method: "POST",
          body: JSON.stringify({ email: email, role: role }),
        });
        form.reset();
        S.toast(staffRoleLabel(role) + " appointed.", "ok");
        await refresh();
        await loadUniversitiesAdmin();
      } catch (err) {
        if (authExpired(err)) return;
        setMsg(msg, err.message || "Could not appoint staff.", "bad");
      } finally {
        addBtn.disabled = false;
      }
    });

    refresh();
  }

  async function deleteOrganization(org) {
    if (!window.confirm('Delete "' + org.name + '"? Domains stop attributing and the public listing disappears. Accounts are not touched.')) {
      return;
    }
    try {
      await adminApi("/api/admin/organizations/" + encodeURIComponent(org.id), { method: "DELETE" });
      S.toast("Organization deleted.", "ok");
      await loadUniversitiesAdmin();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function approveOrganizationApp(app) {
    if (!window.confirm('Approve "' + app.name + '"? This creates the organization with ' +
        app.seats + " seats and activates " + app.domain +
        ". Existing accounts on that domain attach immediately.")) {
      return;
    }
    try {
      await adminApi("/api/admin/organization-applications/" + encodeURIComponent(app.id) + "/approve", {
        method: "POST",
      });
      S.toast("Organization created from request.", "ok");
      await loadUniversitiesAdmin();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function setOrganizationAppStatus(app, status) {
    try {
      await adminApi("/api/admin/organization-applications/" + encodeURIComponent(app.id), {
        method: "PATCH",
        body: JSON.stringify({ status: status }),
      });
      S.toast("Request marked " + status + ".", "ok");
      await loadUniversitiesAdmin();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function deleteOrganizationApp(app) {
    if (!window.confirm('Delete the seat request from "' + app.name + '"? This cannot be undone.')) {
      return;
    }
    try {
      await adminApi("/api/admin/organization-applications/" + encodeURIComponent(app.id), {
        method: "DELETE",
      });
      S.toast("Request deleted.", "ok");
      await loadUniversitiesAdmin();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  function wireUniversityAdmin() {
    if (orgsEl) {
      orgsEl.addEventListener("click", function (event) {
        const edit = event.target.closest("[data-org-edit]");
        if (edit) {
          const org = organizationById(edit.getAttribute("data-id"));
          if (org) openOrganizationDialog(org);
          return;
        }
        const staff = event.target.closest("[data-org-staff]");
        if (staff) {
          const org = organizationById(staff.getAttribute("data-id"));
          if (org) openStaffDialog(org);
          return;
        }
        const remove = event.target.closest("[data-org-delete]");
        if (remove) {
          const org = organizationById(remove.getAttribute("data-id"));
          if (org) deleteOrganization(org);
        }
      });
    }
    if (appsEl) {
      appsEl.addEventListener("click", function (event) {
        const appById = function (id) {
          return state.orgApps.filter(function (app) { return app.id === id; })[0];
        };
        const approve = event.target.closest("[data-app-approve]");
        if (approve) {
          const app = appById(approve.getAttribute("data-id"));
          if (app) approveOrganizationApp(app);
          return;
        }
        const contact = event.target.closest("[data-app-contact]");
        if (contact) {
          const app = appById(contact.getAttribute("data-id"));
          if (app) setOrganizationAppStatus(app, "contacted");
          return;
        }
        const decline = event.target.closest("[data-app-decline]");
        if (decline) {
          const app = appById(decline.getAttribute("data-id"));
          if (app) setOrganizationAppStatus(app, "declined");
          return;
        }
        const remove = event.target.closest("[data-app-delete]");
        if (remove) {
          const app = appById(remove.getAttribute("data-id"));
          if (app) deleteOrganizationApp(app);
        }
      });
    }
    if (orgNewBtn) orgNewBtn.addEventListener("click", function () { openOrganizationDialog(null); });
    if (appsRefreshBtn) appsRefreshBtn.addEventListener("click", loadUniversitiesAdmin);
  }

  wireUniversityAdmin();

  /* -------------------------------------------------------------- onboarding */

  function onboardingById(id) {
    return state.onboarding.filter(function (card) {
      return card.id === id;
    })[0];
  }

  function onboardingClamp(text, limit) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length <= limit) return clean;
    return clean.slice(0, limit - 1).trim() + "…";
  }

  function onboardingThumb(card) {
    return card.imageUrl
      ? '<span class="guide-admin-thumb"><img src="' + S.escape(card.imageUrl) +
          '" alt="" loading="lazy" decoding="async"></span>'
      : '<span class="guide-admin-thumb is-empty">' + S.icon("server") + "</span>";
  }

  function renderOnboarding() {
    if (!onboardingEl) return;
    const cards = state.onboarding;
    const live = cards.filter(function (card) { return card.isActive; }).length;
    if (onboardingCountEl) {
      onboardingCountEl.textContent = cards.length
        ? live + " live · " + cards.length + " total"
        : "";
    }

    if (!cards.length) {
      onboardingEl.innerHTML =
        '<p class="muted">No cards yet. Create the first one to start the deck on ' +
        '<code>onboarding.html</code>.</p>';
      return;
    }

    onboardingEl.innerHTML = cards
      .map(function (card, i) {
        const cta = card.ctaLabel
          ? '<span class="mono">Button: ' + S.escape(card.ctaLabel) + "</span>"
          : '<span class="mono">No button</span>';
        const meta = (card.imageUrl ? "Image set" : "Text only") + " · " + cta;
        return (
          '<article class="guide-admin-item' + (card.isActive ? "" : " is-retired") + '">' +
            '<span class="guide-admin-order">' + (i + 1 < 10 ? "0" : "") + (i + 1) + "</span>" +
            onboardingThumb(card) +
            '<div class="guide-admin-copy">' +
              "<strong>" + S.escape(card.title) + "</strong>" +
              '<span class="guide-admin-body">' + S.escape(onboardingClamp(card.body, 160)) + "</span>" +
              '<span class="guide-admin-meta">' + meta + "</span>" +
            "</div>" +
            '<div class="guide-admin-actions">' +
              '<span class="admin-status' + (card.isActive ? " is-live" : "") + '">' +
                (card.isActive ? "Live" : "Retired") + "</span>" +
              '<button class="btn btn-sm" type="button" data-onboarding-move="up" data-id="' +
                S.escape(card.id) + '" aria-label="Move card up"' + (i === 0 ? " disabled" : "") + ">↑</button>" +
              '<button class="btn btn-sm" type="button" data-onboarding-move="down" data-id="' +
                S.escape(card.id) + '" aria-label="Move card down"' +
                (i === cards.length - 1 ? " disabled" : "") + ">↓</button>" +
              '<button class="btn btn-sm" type="button" data-onboarding-toggle data-id="' +
                S.escape(card.id) + '">' + (card.isActive ? "Retire" : "Publish") + "</button>" +
              '<button class="btn btn-sm" type="button" data-onboarding-edit data-id="' +
                S.escape(card.id) + '">Edit</button>' +
              '<button class="btn btn-sm btn-danger" type="button" data-onboarding-delete data-id="' +
                S.escape(card.id) + '">Delete</button>' +
            "</div>" +
          "</article>"
        );
      })
      .join("");
  }

  async function loadOnboarding() {
    if (!onboardingEl) return;
    try {
      const data = await adminApi("/api/admin/onboarding");
      state.onboarding = data.items || [];
      state.onboardingLoaded = true;
      renderOnboarding();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      onboardingEl.innerHTML =
        '<p class="muted">Cards unavailable. ' + S.escape(err.message || "") + "</p>";
    }
  }

  function onboardingPayloadFromForm(form) {
    const positionRaw = fieldValue(form, "position").trim();
    return {
      position: positionRaw === "" ? null : parseInt(positionRaw, 10),
      title: fieldValue(form, "title").trim(),
      body: fieldValue(form, "body").trim(),
      imageUrl: fieldValue(form, "imageUrl").trim(),
      imageAlt: fieldValue(form, "imageAlt").trim(),
      ctaLabel: fieldValue(form, "ctaLabel").trim(),
      ctaUrl: fieldValue(form, "ctaUrl").trim(),
      isActive: isChecked(form, "isActive"),
    };
  }

  function openOnboardingDialog(card) {
    const editing = !!card;
    const draft = card || {
      title: "",
      body: "",
      imageUrl: "",
      imageAlt: "",
      ctaLabel: "",
      ctaUrl: "",
      isActive: true,
    };

    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide onboarding-form" role="dialog" aria-modal="true" ' +
          'aria-labelledby="onboarding-dialog-title" novalidate>' +
        '<span class="eyebrow">' + (editing ? "Edit card" : "New card") + "</span>" +
        '<h3 id="onboarding-dialog-title">' +
          (editing ? S.escape(onboardingClamp(draft.title, 60)) : "Add a flash card") + "</h3>" +
        '<div class="modal-form">' +
          inputField("title", "Title", draft.title,
            'maxlength="140" placeholder="Create the virtual machine"') +
          '<div class="field-row">' +
            inputField("imageUrl", "Image URL", draft.imageUrl,
              'placeholder="/assets/img/skully-explorer.webp or https://…" spellcheck="false"') +
            inputField("imageAlt", "Image alt text", draft.imageAlt,
              'maxlength="200" placeholder="Skully wiring a server rack"') +
          "</div>" +
          '<label class="field"><span class="field-label">Card text</span>' +
            '<textarea name="body" rows="8" maxlength="8000" placeholder="' +
              "Pick a hypervisor: VirtualBox, VMware Workstation or Hyper-V.&#10;&#10;" +
              "- Install the hypervisor&#10;- Allocate 4 GB RAM and 40 GB disk&#10;" +
              '- Attach the payload">' +
              S.escape(draft.body) + "</textarea></label>" +
          '<p class="form-hint">Blank line starts a new paragraph. Lines beginning with ' +
            '<code>- </code> become a bullet list and <code>1. </code> a numbered list.</p>' +
          '<div class="field-row">' +
            inputField("ctaLabel", "Button label (optional)", draft.ctaLabel,
              'maxlength="40" placeholder="Browse download labs"') +
            inputField("ctaUrl", "Button link (optional)", draft.ctaUrl,
              'placeholder="/labs?type=download" spellcheck="false"') +
          "</div>" +
          '<div class="field-row">' +
            inputField("position", "Order", editing ? draft.position : "",
              'type="number" min="0" max="10000" step="1" placeholder="End of deck"') +
            checkField("isActive", "Show in the public guide", draft.isActive) +
          "</div>" +
          '<div class="onboarding-preview" data-onboarding-preview>' +
            onboardingPreviewMarkup(draft.imageUrl) +
            "<span>Preview updates as you edit the image link.</span>" +
          "</div>" +
        "</div>" +
        '<div class="form-msg" data-onboarding-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-onboarding-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-onboarding-save>' +
            (editing ? "Save card" : "Create card") + "</button>" +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = form.querySelector("[data-onboarding-msg]");
    const saveBtn = form.querySelector("[data-onboarding-save]");
    const preview = form.querySelector("[data-onboarding-preview]");
    const urlInput = form.querySelector('input[name="imageUrl"]');

    if (urlInput) {
      urlInput.addEventListener("input", function () {
        preview.innerHTML = onboardingPreviewMarkup(urlInput.value.trim()) +
          "<span>Preview updates as you edit the image link.</span>";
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
      if (event.target === scrim || event.target.closest("[data-onboarding-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = onboardingPayloadFromForm(form);

      if (!payload.title) {
        setMsg(msg, "Give the card a title.", "bad");
        form.querySelector('input[name="title"]').focus();
        return;
      }
      if (payload.imageUrl && !/^(https?:\/\/|\/)/.test(payload.imageUrl)) {
        setMsg(msg, "Use an http(s) image URL or a site path starting with /.", "bad");
        return;
      }
      if (payload.ctaUrl && !/^(https?:\/\/|\/)/.test(payload.ctaUrl)) {
        setMsg(msg, "Use an http(s) link or a site path starting with /.", "bad");
        return;
      }
      if (!!payload.ctaLabel !== !!payload.ctaUrl) {
        setMsg(msg, "The button needs both a label and a link, or neither.", "bad");
        return;
      }
      if (payload.position !== null && (isNaN(payload.position) || payload.position < 0)) {
        setMsg(msg, "Order must be a number of 0 or more.", "bad");
        return;
      }

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        if (editing) {
          await adminApi("/api/admin/onboarding/" + encodeURIComponent(card.id), {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await adminApi("/api/admin/onboarding", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        close();
        S.toast(editing ? "Card updated." : "Card created.", "ok");
        await loadOnboarding();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message, "bad");
      }
    });

    const titleInput = form.querySelector('input[name="title"]');
    if (titleInput) titleInput.focus();
  }

  function onboardingPreviewMarkup(url) {
    const value = String(url || "").trim();
    if (!value) return '<span class="guide-admin-thumb is-empty">' + S.icon("server") + "</span>";
    return '<span class="guide-admin-thumb"><img src="' + S.escape(value) + '" alt=""></span>';
  }

  async function moveOnboarding(card, direction) {
    try {
      const data = await adminApi("/api/admin/onboarding/" + encodeURIComponent(card.id) + "/move", {
        method: "POST",
        body: JSON.stringify({ direction: direction }),
      });
      state.onboarding = (data && data.items) || state.onboarding;
      renderOnboarding();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function toggleOnboarding(card) {
    try {
      await adminApi("/api/admin/onboarding/" + encodeURIComponent(card.id), {
        method: "PUT",
        body: JSON.stringify({
          position: card.position,
          title: card.title,
          body: card.body,
          imageUrl: card.imageUrl,
          imageAlt: card.imageAlt,
          ctaLabel: card.ctaLabel,
          ctaUrl: card.ctaUrl,
          isActive: !card.isActive,
        }),
      });
      S.toast(card.isActive ? "Card retired." : "Card published.", "ok");
      await loadOnboarding();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  async function deleteOnboarding(card) {
    const ok = await confirmDialog({
      title: "Delete this card?",
      body: "<strong>" + S.escape(card.title) + "</strong> will leave the guide deck. " +
        "Retire it instead to keep the copy for later.",
      confirm: "Delete card",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/onboarding/" + encodeURIComponent(card.id), { method: "DELETE" });
      S.toast("Card deleted.", "ok");
      await loadOnboarding();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message, "warn");
    }
  }

  if (onboardingEl) {
    onboardingEl.addEventListener("click", function (event) {
      const move = event.target.closest("[data-onboarding-move]");
      if (move) {
        const card = onboardingById(move.getAttribute("data-id"));
        if (card) moveOnboarding(card, move.getAttribute("data-onboarding-move"));
        return;
      }
      const toggle = event.target.closest("[data-onboarding-toggle]");
      if (toggle) {
        const card = onboardingById(toggle.getAttribute("data-id"));
        if (card) toggleOnboarding(card);
        return;
      }
      const edit = event.target.closest("[data-onboarding-edit]");
      if (edit) {
        const card = onboardingById(edit.getAttribute("data-id"));
        if (card) openOnboardingDialog(card);
        return;
      }
      const remove = event.target.closest("[data-onboarding-delete]");
      if (remove) {
        const card = onboardingById(remove.getAttribute("data-id"));
        if (card) deleteOnboarding(card);
      }
    });
  }

  if (onboardingNewBtn) {
    onboardingNewBtn.addEventListener("click", function () {
      openOnboardingDialog(null);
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

  function flagNote(lab) {
    if (lab.labType === "challenge") {
      return lab.flagSet
        ? { text: "Single flag set", ready: true }
        : { text: "Flag missing", ready: false };
    }
    if (lab.userFlagSet && lab.rootFlagSet) return { text: "User + root set", ready: true };
    if (lab.userFlagSet) return { text: "Root flag missing", ready: false };
    if (lab.rootFlagSet) return { text: "User flag missing", ready: false };
    return { text: "Both flags missing", ready: false };
  }

  function labMonthLabel(lab) {
    if (!lab || !lab.releaseAt) return "";
    const d = new Date(lab.releaseAt);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  }

  function rowHTML(lab) {
    const meta = S.typeMeta(lab.labType);
    const diff = lab.difficulty || "medium";
    const diffCls = "diff diff-" + diff.replace(/[^a-z-]/g, "");
    const status = lab.isActive
      ? '<span class="admin-status is-live">Live</span>'
      : '<span class="admin-status is-draft">Draft</span>';
    const openPill = lab.publicOpen
      ? '<span class="access-pill is-open" style="margin-left:6px">Open now</span>'
      : "";
    const toggle = lab.isActive ? "Unpublish" : "Publish";
    const thumb = lab.thumbnail
      ? '<span class="admin-thumb" style="' + S.thumbStyle(lab.thumbnail) + '" aria-hidden="true"></span>'
      : "";
    const flags = flagNote(lab);
    return (
      "<tr>" +
        "<td>" +
          '<a class="admin-name" href="lab.html?slug=' + encodeURIComponent(lab.slug) + '" target="_blank" rel="noopener">' +
            thumb + S.escape(lab.title) +
          "</a>" +
          '<span class="admin-sub">' + S.escape(lab.slug) + " · " + S.escape(lab.category || "General") +
            (labMonthLabel(lab) ? " · " + S.escape(labMonthLabel(lab)) : "") +
            (lab.isDemo ? " · demo" : "") + "</span>" +
        "</td>" +
        '<td><span class="admin-type">' + S.icon(meta.icon) + S.escape(meta.label) + "</span>" +
          (lab.accessTier === "premium"
            ? '<span class="access-pill" style="margin-left:6px">Premium</span>'
            : "") +
          '<span class="admin-flag-state' + (flags.ready ? " is-set" : "") + '">' +
            S.escape(flags.text) + "</span></td>" +
        '<td class="hide-sm"><span class="' + diffCls + '">' + S.escape(S.diffLabel(diff)) + "</span></td>" +
        "<td>" + status + openPill + "</td>" +
        '<td class="mono hide-sm">' + S.formatCount(lab.points) + "</td>" +
        '<td class="mono hide-sm">' + S.formatCount(lab.solves) + "</td>" +
        '<td class="mono hide-sm">' + (lab.tracks || []).length + "</td>" +
        '<td class="admin-sub hide-sm">' + S.escape(S.timeAgo(lab.updatedAt)) + "</td>" +
        '<td><div class="admin-row-actions">' +
          '<button class="btn" type="button" data-action="edit" data-id="' + S.escape(lab.id) + '">Edit</button>' +
          '<button class="btn" type="button" data-action="open" data-id="' + S.escape(lab.id) + '">' +
            (lab.publicOpen ? "On schedule" : "Open now") + "</button>" +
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
    else if (action === "open") toggleOpen(lab);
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

  refreshBtn.addEventListener("click", async function () {
    refreshBtn.disabled = true;
    try {
      await Promise.all([load(), loadUsers(), loadAvatars(), loadPlans(), loadSubscriptions(), loadBilling(), loadSettings(), loadRanks(), loadOnboarding(), loadPathsAdmin(), loadUniversitiesAdmin(), loadCommunity(), loadExams(), loadHunts(), loadTrust()]);
      S.toast("Admin data reloaded.", "ok");
    } finally {
      refreshBtn.disabled = false;
    }
  });
  newBtn.addEventListener("click", function () {
    navigate("labs");
    openDrawer(null);
  });

  /* --------------------------------------------------------------- mutations */

  function toPayload(lab, overrides) {
    const base = {
      slug: lab.slug || "",
      title: lab.title || "",
      tagline: lab.tagline || "",
      description: lab.description || "",
      narrative: lab.narrative || "",
      objective: lab.objective || "",
      thumbnail: lab.thumbnail || "",
      labType: lab.labType || "challenge",
      difficulty: lab.difficulty || "medium",
      os: lab.os || "web",
      category: lab.category || "Web",
      points: Number(lab.points) || 0,
      rating: Number(lab.rating) || 0,
      badge: lab.badge || "",
      releaseDate: lab.releaseDate || "",
      releaseAt: lab.releaseAt || "",
      accessTier: lab.accessTier || "free",
      featured: !!lab.featured,
      isActive: !!lab.isActive,
      isDemo: !!lab.isDemo,
      publicOpen: !!lab.publicOpen,
      downloadUrl: lab.downloadUrl || "",
      downloadFormat: lab.downloadFormat || "",
      downloadSizeMb: Number(lab.downloadSizeMb) || 0,
      downloadSha256: lab.downloadSha256 || "",
      downloadKey: lab.downloadKey || "",
      hostedUrl: lab.hostedUrl || "",
      hostedProvider: lab.hostedProvider || "",
      flag: "",
      userFlag: "",
      rootFlag: "",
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

  async function toggleOpen(lab) {
    const payload = toPayload(lab, { publicOpen: !lab.publicOpen });
    try {
      await adminApi("/api/admin/labs/" + lab.id, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      S.toast(
        lab.publicOpen
          ? "Lab returned to its release schedule."
          : !lab.isActive
            ? "Lab will open the moment it is published."
            : lab.accessTier === "premium"
              ? "Premium lab opened to Pro subscribers now."
              : "Lab opened to every signed-in user.",
        "ok"
      );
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
      narrative: "",
      objective: "",
      thumbnail: "",
      // New labs open on the appliance flow so the payload upload is visible
      // immediately. Challenge and hosted creators switch the Delivery select.
      labType: "download",
      difficulty: "medium",
      os: "web",
      category: "Web",
      points: 100,
      rating: 0,
      badge: "",
      releaseDate: todayISO(),
      releaseAt: "",
      accessTier: "free",
      featured: false,
      isActive: true,
      isDemo: false,
      publicOpen: false,
      downloadUrl: "",
      downloadFormat: "",
      downloadSizeMb: 0,
      downloadSha256: "",
      downloadKey: "",
      hostedUrl: "",
      hostedProvider: "",
      flag: "",
      userFlag: "",
      rootFlag: "",
      flagSet: false,
      userFlagSet: false,
      rootFlagSet: false,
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
      narrative: lab.narrative || "",
      objective: lab.objective || "",
      thumbnail: lab.thumbnail || "",
      labType: lab.labType || "challenge",
      difficulty: lab.difficulty || "medium",
      os: lab.os || "web",
      category: lab.category || "Web",
      points: Number(lab.points) || 0,
      rating: Number(lab.rating) || 0,
      badge: lab.badge || "",
      releaseDate: lab.releaseDate || todayISO(),
      releaseAt: lab.releaseAt ? String(lab.releaseAt).slice(0, 16) : "",
      accessTier: lab.accessTier || "free",
      featured: !!lab.featured,
      isActive: !!lab.isActive,
      isDemo: !!lab.isDemo,
      publicOpen: !!lab.publicOpen,
      downloadUrl: lab.downloadUrl || "",
      downloadFormat: lab.downloadFormat || "",
      downloadSizeMb: Number(lab.downloadSizeMb) || 0,
      downloadSha256: lab.downloadSha256 || "",
      downloadKey: lab.downloadKey || "",
      hostedUrl: lab.hostedUrl || "",
      hostedProvider: lab.hostedProvider || "",
      flagSet: !!lab.flagSet,
      userFlagSet: !!lab.userFlagSet,
      rootFlagSet: !!lab.rootFlagSet,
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

  function flagStateChip(isSet) {
    return isSet
      ? '<span class="admin-flag-state is-set">Stored</span>'
      : '<span class="admin-flag-state">Not set</span>';
  }

  function dualFlagFields(d) {
    return (
      '<div class="flag-editor">' +
        '<div class="field-row">' +
          '<label class="field"><span class="field-label">User flag ' + flagStateChip(d.userFlagSet) + "</span>" +
            '<input name="userFlag" type="text" autocomplete="off" spellcheck="false" value="" placeholder="' +
            (d.userFlagSet ? "Blank keeps the stored hash" : "SKLER{user_…}") + '">' +
          "</label>" +
          '<label class="field"><span class="field-label">Root flag ' + flagStateChip(d.rootFlagSet) + "</span>" +
            '<input name="rootFlag" type="text" autocomplete="off" spellcheck="false" value="" placeholder="' +
            (d.rootFlagSet ? "Blank keeps the stored hash" : "SKLER{root_…}") + '">' +
          "</label>" +
        "</div>" +
        '<p class="form-hint">Both stages are required on creation. The user flag unlocks the root ' +
          "stage; the root flag closes the lab and records the solve. Flags are hashed before " +
          "storage and never returned by the API.</p>" +
      "</div>"
    );
  }

  function payloadName(key) {
    const parts = String(key || "").split("/");
    let name = parts[parts.length - 1] || "";
    name = name.replace(/^\d{10,16}-/, "");
    return name || key;
  }

  function payloadBlockHTML(d) {
    const stored = !!d.downloadKey;
    const size = Number(d.downloadSizeMb) > 0 ? d.downloadSizeMb + " MB" : "size unknown";
    const current = stored
      ? '<div class="payload-current">' +
          '<span class="payload-glyph">' + S.icon("box") + "</span>" +
          '<div class="payload-meta">' +
            "<strong>" + S.escape(payloadName(d.downloadKey)) + "</strong>" +
            "<span>Private R2 object · " + S.escape(size) + "</span>" +
          "</div>" +
          '<div class="payload-actions">' +
            '<button type="button" class="btn btn-sm btn-ghost" data-payload-download>Download</button>' +
            '<button type="button" class="btn btn-sm btn-ghost" data-payload-pick>Replace</button>' +
            '<button type="button" class="btn btn-sm btn-ghost is-danger" data-payload-remove>Remove</button>' +
          "</div>" +
        "</div>"
      : '<div class="payload-current is-empty">' +
          '<span class="payload-glyph">' + S.icon("download") + "</span>" +
          '<div class="payload-meta">' +
            "<strong>No payload uploaded</strong>" +
            "<span>Stream a file up to 5 GB straight to private storage.</span>" +
          "</div>" +
          '<button type="button" class="btn btn-sm btn-primary" data-payload-pick>Upload payload</button>' +
        "</div>";

    return (
      '<div class="payload-upload" data-payload>' +
        '<div class="field-label">Payload file</div>' +
        current +
        '<input type="file" name="payloadFile" data-payload-file hidden ' +
          'accept=".ova,.ovf,.iso,.zip,.tar.gz,.tgz,.7z,.qcow2,.vmdk,.vhd,.raw">' +
        '<div class="payload-progress" data-payload-progress hidden>' +
          '<div class="payload-progress-track"><div class="payload-progress-bar" data-payload-bar></div></div>' +
          '<span data-payload-status>Starting…</span>' +
        "</div>" +
        '<p class="form-hint">Downloads are signed for ten minutes after the plan and ticket checks pass. ' +
          "The bucket stays private; direct object links do not work.</p>" +
      "</div>"
    );
  }

  function deliveryHTML(type, d) {
    if (type === "download") {
      return (
        payloadBlockHTML(d) +
        '<div class="field-row">' +
          inputField("downloadFormat", "Format", d.downloadFormat, 'placeholder="OVA, Docker Compose, ISO"') +
          inputField("downloadSizeMb", "Size (MB)", d.downloadSizeMb, 'type="number" min="0" max="1048576" step="1"') +
        "</div>" +
        inputField("downloadUrl", "External URL", d.downloadUrl, 'placeholder="https://… or demo:appliance" spellcheck="false"') +
        '<p class="form-hint">Leave the external URL empty when the file lives in R2. Clear the upload to switch back to an external host.</p>' +
        inputField("downloadSha256", "SHA-256 checksum", d.downloadSha256, 'placeholder="optional" spellcheck="false"') +
        dualFlagFields(d)
      );
    }

    // Hosted and challenge labs do not take an appliance. Keep the upload
    // affordance visible anyway and let one click switch the delivery type,
    // since "where is the upload button" was the obvious first question.
    const uploadSwitch =
      '<div class="payload-current is-empty">' +
        '<span class="payload-glyph">' + S.icon("download") + "</span>" +
        '<div class="payload-meta">' +
          "<strong>Attach an appliance payload</strong>" +
          "<span>Uploads belong to Download labs. Switch the delivery type to add one.</span>" +
        "</div>" +
        '<div class="payload-actions">' +
          '<button type="button" class="btn btn-sm btn-ghost" data-use-download>Switch to Download</button>' +
        "</div>" +
      "</div>";

    if (type === "hosted") {
      return (
        uploadSwitch +
        inputField("hostedUrl", "Launch URL", d.hostedUrl, 'placeholder="https://target.example.com" spellcheck="false"') +
        inputField("hostedProvider", "Provider", d.hostedProvider, 'placeholder="Self-hosted, cloud range, fly, northflank"') +
        (isSessionHosted(d)
          ? '<p class="form-hint">Session runtimes (<code>fly</code>, <code>northflank</code>) build a disposable ' +
            "container per operator, so the launch URL and static flags are optional.</p>"
          : dualFlagFields(d))
      );
    }
    return (
      uploadSwitch +
      '<div class="field-row">' +
        '<label class="field"><span class="field-label">Flag ' + flagStateChip(d.flagSet) + "</span>" +
          '<input name="flag" type="text" autocomplete="off" spellcheck="false" value="" placeholder="' +
          (d.flagSet ? "Leave blank to keep the stored flag" : "SKLER{...}") + '">' +
        "</label>" +
      "</div>" +
      '<p class="form-hint">Challenges use one flag. It is hashed before storage and never ' +
        "returned by the API. Submitting a blank flag on an existing challenge keeps the current hash.</p>"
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
          '<label class="field"><span class="field-label">Narrative</span>' +
            '<textarea name="narrative" placeholder="Why the machine exists — one short paragraph of story." maxlength="4000">' +
            S.escape(d.narrative) + "</textarea></label>" +
          '<label class="field"><span class="field-label">Objective</span>' +
            '<textarea name="objective" placeholder="The single outcome the operator must prove." maxlength="800">' +
            S.escape(d.objective) + "</textarea></label>" +
        "</div>" +
        '<div class="field-group">' +
          '<div class="field-group-title">Presentation</div>' +
          inputField("thumbnail", "Icon image URL", d.thumbnail,
            'placeholder="https://… or /assets/img/icons/lab.svg" spellcheck="false" maxlength="2048"') +
          '<div class="thumb-preview is-lab" data-thumb-preview></div>' +
          '<p class="form-hint">Square transparent PNG or SVG works best. Shown borderless on cards, lists and the lab page — the delivery glyph is used when empty.</p>' +
        "</div>" +
        '<div class="field-group">' +
          '<div class="field-group-title">Classification</div>' +
          '<div class="field-row three">' +
            selectField("labType", "Delivery", d.labType, TYPES) +
            selectField("difficulty", "Difficulty", d.difficulty, DIFFS) +
            selectField("os", "Platform", d.os, SYSTEMS) +
          "</div>" +
          '<div class="field-row">' +
            selectField("category", "Category", d.category, CATEGORIES) +
            inputField("badge", "Badge", d.badge, 'placeholder="optional" maxlength="40"') +
          "</div>" +
          '<div class="field-row three">' +
            inputField("points", "Points", d.points, 'type="number" min="0" max="100000" step="1"') +
            inputField("rating", "Rating", d.rating, 'type="number" min="0" max="5" step="0.1"') +
            inputField("releaseDate", "Release date", d.releaseDate, 'type="date"') +
          "</div>" +
          '<div class="field-row">' +
            selectField("accessTier", "Access", d.accessTier, [
              ["free", "Free · Monday drop"],
              ["premium", "Premium · subscribers"],
            ]) +
            inputField("releaseAt", "Release time", d.releaseAt, 'type="datetime-local"') +
          "</div>" +
          '<p class="form-hint">Subscribers open this lab at the release time; free accounts unlock it on the following Monday drop. The release time also stamps the month and roadmap position. Premium labs never open to free accounts.</p>' +
          '<div class="check-grid">' +
            checkField("featured", "Featured", d.featured) +
            checkField("isActive", "Published", d.isActive) +
            checkField("isDemo", "Demo entry", d.isDemo) +
            checkField("publicOpen", "Open now (skip schedule)", d.publicOpen) +
          "</div>" +
          '<p class="form-hint">Open now releases the lab ahead of its release time and the Monday drop window. Premium labs still open to Pro subscribers only — switch Access to Free to let everyone in. Untick to put it back on schedule.</p>' +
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
    form.addEventListener("change", function (event) {
      if (event.target.matches("[data-payload-file]")) {
        const file = event.target.files && event.target.files[0];
        if (file) uploadPayload(file);
      }
    });
    form.addEventListener("click", function (event) {
      if (event.target.closest("[data-use-download]")) {
        state.drawer.labType = "download";
        const typeSelect = form.querySelector('[name="labType"]');
        if (typeSelect) typeSelect.value = "download";
        renderDelivery();
        return;
      }
      if (event.target.closest("[data-payload-pick]")) {
        const picker = form.querySelector("[data-payload-file]");
        if (picker) picker.click();
        return;
      }
      if (event.target.closest("[data-payload-download]")) {
        downloadStoredPayload(event.target.closest("[data-payload-download]"));
        return;
      }
      if (event.target.closest("[data-payload-remove]")) {
        state.drawer.downloadKey = "";
        renderDelivery();
        S.toast("Payload detached. Save the lab to apply.");
      }
    });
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

  function syncDeliveryFields(form) {
    if (!state.drawer) return;
    state.drawer.downloadUrl = fieldValue(form, "downloadUrl").trim();
    state.drawer.downloadFormat = fieldValue(form, "downloadFormat").trim();
    state.drawer.downloadSizeMb = parseInt(fieldValue(form, "downloadSizeMb"), 10) || 0;
    state.drawer.downloadSha256 = fieldValue(form, "downloadSha256").trim();
  }

  function formatFromFilename(name) {
    const lower = String(name || "").toLowerCase();
    const known = {
      ova: "OVA", ovf: "OVF", iso: "ISO", qcow2: "QCOW2", vmdk: "VMDK", vdi: "VDI",
      vhd: "VHD", vhdx: "VHDX", img: "IMG", raw: "RAW", zip: "ZIP", tar: "TAR",
      tgz: "TGZ", gz: "GZ", pkg: "PKG", box: "VAGRANT BOX", docker: "Docker Compose",
    };
    if (lower.endsWith(".tar.gz")) return "TAR.GZ";
    const ext = lower.indexOf(".") === -1 ? "" : lower.slice(lower.lastIndexOf(".") + 1);
    if (known[ext]) return known[ext];
    return ext && ext.length <= 12 ? ext.toUpperCase() : "";
  }

  function uploadProgress(form) {
    const wrap = form.querySelector("[data-payload-progress]");
    const bar = form.querySelector("[data-payload-bar]");
    const status = form.querySelector("[data-payload-status]");
    return {
      show: function (text) {
        if (wrap) wrap.hidden = false;
        if (status && text) status.textContent = text;
      },
      set: function (pct) {
        if (bar) bar.style.width = Math.max(0, Math.min(100, pct)) + "%";
      },
      fail: function (text) {
        if (wrap) wrap.hidden = false;
        if (wrap) wrap.classList.add("is-error");
        if (status) status.textContent = text;
      },
    };
  }

  function putToStorage(url, file, contentType, onPct) {
    return new Promise(function (resolve, reject) {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url, true);
      if (contentType) xhr.setRequestHeader("Content-Type", contentType);
      xhr.upload.onprogress = function (event) {
        if (event.lengthComputable) onPct(event.loaded / event.total);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
          return;
        }
        reject(new Error("Storage rejected the upload (" + xhr.status + "). Check the bucket CORS rule."));
      };
      xhr.onerror = function () {
        reject(new Error("Upload blocked. The bucket CORS rule must allow PUT from this site."));
      };
      xhr.send(file);
    });
  }

  async function uploadPayload(file) {
    const form = document.querySelector("[data-drawer]");
    if (!form || !state.drawer) return;

    const slug = fieldValue(form, "slug").trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      S.toast("Set a valid slug before uploading the payload.", "warn");
      return;
    }
    if (file.size > 5 * 1024 * 1024 * 1024) {
      S.toast("Payloads are limited to 5 GB per file.", "warn");
      return;
    }

    syncDeliveryFields(form);
    const ui = uploadProgress(form);
    ui.show("Requesting a signed upload…");
    ui.set(0);

    try {
      const grant = await adminApi("/api/admin/storage/presign", {
        method: "POST",
        body: JSON.stringify({
          slug: slug,
          filename: file.name,
          sizeBytes: file.size,
          contentType: file.type || "application/octet-stream",
        }),
      });
      ui.show("Uploading " + file.name + "…");
      await putToStorage(grant.uploadUrl, file, grant.contentType, function (ratio) {
        ui.set(ratio * 100);
        ui.show("Uploading " + file.name + " · " + Math.round(ratio * 100) + "%");
      });

      state.drawer.downloadKey = grant.key;
      state.drawer.downloadUrl = "";
      state.drawer.downloadSizeMb = Math.max(1, Math.ceil(file.size / 1048576));
      state.drawer.downloadSha256 = "";
      if (!state.drawer.downloadFormat) state.drawer.downloadFormat = formatFromFilename(file.name);
      renderDelivery();
      S.toast("Payload uploaded. Save the lab to publish it.", "ok");
    } catch (err) {
      if (authExpired(err)) return;
      ui.fail(err.message || "Upload failed.");
      S.toast(err.message || "Upload failed.", "warn");
      const picker = form.querySelector("[data-payload-file]");
      if (picker) picker.value = "";
    }
  }

  // Admins can pull the stored payload back without the subscriber ticket
  // flow. The URL is signed for ten minutes and points at the private bucket,
  // so the response downloads as an attachment and never renders in the tab.
  async function downloadStoredPayload(button) {
    const saved = state.original;
    if (!saved || !saved.slug) {
      S.toast("Save the lab before downloading its payload.", "warn");
      return;
    }
    if (state.drawer.downloadKey && state.drawer.downloadKey !== saved.downloadKey) {
      S.toast("Save the lab before downloading the new payload.", "warn");
      return;
    }

    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "Signing…";
    try {
      const grant = await adminApi(
        "/api/admin/labs/" + encodeURIComponent(saved.slug) + "/payload"
      );
      if (!grant || !grant.url) throw new Error("The API did not return a download link.");
      S.toast(
        "Signed download for " + (grant.filename || "the payload") + " · valid 10 minutes.",
        "ok"
      );
      window.location.assign(grant.url);
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not prepare the download.", "warn");
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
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
      host.textContent = "No icon. Cards fall back to the delivery glyph.";
      return;
    }

    host.textContent = "Loading icon…";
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
    if (el.name === "payloadFile") return;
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
    const externalUrl = fieldValue(form, "downloadUrl").trim();
    const payload = {
      slug: fieldValue(form, "slug").trim().toLowerCase(),
      title: fieldValue(form, "title").trim(),
      tagline: fieldValue(form, "tagline").trim(),
      description: fieldValue(form, "description").trim(),
      narrative: fieldValue(form, "narrative").trim(),
      objective: fieldValue(form, "objective").trim(),
      thumbnail: fieldValue(form, "thumbnail").trim(),
      labType: labType,
      difficulty: fieldValue(form, "difficulty"),
      os: fieldValue(form, "os"),
      category: fieldValue(form, "category") || "Web",
      points: parseInt(fieldValue(form, "points"), 10) || 0,
      rating: parseFloat(fieldValue(form, "rating")) || 0,
      badge: fieldValue(form, "badge").trim(),
      releaseDate: fieldValue(form, "releaseDate"),
      releaseAt: fieldValue(form, "releaseAt"),
      accessTier: fieldValue(form, "accessTier") || "free",
      featured: isChecked(form, "featured"),
      isActive: isChecked(form, "isActive"),
      isDemo: isChecked(form, "isDemo"),
      publicOpen: isChecked(form, "publicOpen"),
      downloadUrl: externalUrl,
      downloadFormat: fieldValue(form, "downloadFormat").trim(),
      downloadSizeMb: parseInt(fieldValue(form, "downloadSizeMb"), 10) || 0,
      downloadSha256: fieldValue(form, "downloadSha256").trim(),
      downloadKey: externalUrl ? "" : state.drawer.downloadKey || "",
      hostedUrl: fieldValue(form, "hostedUrl").trim(),
      hostedProvider: fieldValue(form, "hostedProvider").trim(),
      flag: labType === "challenge" ? flagValue : "",
      userFlag: labType === "challenge" ? "" : fieldValue(form, "userFlag").trim(),
      rootFlag: labType === "challenge" ? "" : fieldValue(form, "rootFlag").trim(),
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

  function isSessionHosted(p) {
    return p.labType === "hosted" && (p.hostedProvider === "fly" || p.hostedProvider === "northflank");
  }

  function validatePayload(p, editing) {
    if (!SLUG_RE.test(p.slug)) {
      return "Slug must be 2–81 lowercase letters, digits or hyphens and start with a letter or digit.";
    }
    if (!p.title) return "Title is required.";
    if (p.thumbnail && !/^(https?:\/\/|\/[^\/])/.test(p.thumbnail)) {
      return "Icon must be an http(s) URL or a site path starting with /.";
    }
    if (p.labType === "download" && !p.downloadFormat) {
      return "Download labs need a format (for example OVA or Docker Compose).";
    }
    if (p.labType === "hosted" && !isSessionHosted(p) && !/^https?:\/\//.test(p.hostedUrl)) {
      return "Hosted labs need an http(s) launch URL unless the provider is fly or northflank.";
    }
    if (p.labType === "challenge" && !editing && !p.flag) {
      return "A challenge needs a flag on creation.";
    }
    if (p.labType !== "challenge" && !isSessionHosted(p) && !editing && (!p.userFlag || !p.rootFlag)) {
      return "Download and hosted labs need a user flag and a root flag on creation.";
    }
    return "";
  }

  /* ------------------------------------------------------------------ billing */

  const proofImages = {};

  function methodLabel(method) {
    if (method === "qr") return "QR";
    if (method === "till") return "Till";
    if (method === "transfer") return "Bank transfer";
    if (method === "voucher") return "Voucher";
    return "Other";
  }

  function proofStatus(status) {
    if (status === "approved") return '<span class="admin-status is-live">Approved</span>';
    if (status === "rejected") return '<span class="admin-status is-muted">Rejected</span>';
    return '<span class="admin-status is-draft">Pending</span>';
  }

  function releaseProofImages() {
    Object.keys(proofImages).forEach(function (key) {
      try {
        URL.revokeObjectURL(proofImages[key]);
      } catch (err) {
        /* ignore */
      }
      delete proofImages[key];
    });
  }

  function fetchProofImage(id) {
    if (proofImages[id]) return Promise.resolve(proofImages[id]);
    const headers = new Headers();
    headers.set("X-Client-Id", S.clientId());
    const token = state.token || S.authToken();
    if (token) headers.set("Authorization", "Bearer " + token);
    return fetch(S.apiBase + "/api/admin/payments/" + encodeURIComponent(id) + "/image", {
      headers: headers,
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Receipt unavailable.");
        return res.blob();
      })
      .then(function (blob) {
        const url = URL.createObjectURL(blob);
        proofImages[id] = url;
        return url;
      });
  }

  function paintProofThumbs() {
    document.querySelectorAll("[data-proof-img]").forEach(function (host) {
      const id = host.getAttribute("data-proof-img");
      const proof = proofById(id);
      // A purged proof has no bytes left, so asking for the image would only
      // log a 404 in the console. Render the deleted state directly.
      if (proof && proof.purgedAt) {
        host.classList.add("is-missing");
        host.innerHTML = S.icon("receipt");
        host.title = "Screenshot deleted after the 3-business-day retention window.";
        return;
      }
      fetchProofImage(id)
        .then(function (url) {
          host.innerHTML = '<img src="' + url + '" alt="" loading="lazy" decoding="async">';
          host.classList.add("has-img");
        })
        .catch(function () {
          host.classList.add("is-missing");
          host.innerHTML = S.icon("receipt");
        });
    });
  }

  function paymentRow(proof) {
    const pending = proof.status === "pending";
    const reference = proof.reference
      ? '<span class="admin-sub">' + S.escape(proof.reference) + "</span>"
      : "";
    const reviewNote = proof.status === "rejected" && proof.reviewNote
      ? '<span class="admin-sub">' + S.escape(proof.reviewNote) + "</span>"
      : "";
    const receiptNote = proof.purgedAt
      ? '<span class="admin-sub">Shot deleted</span>'
      : '<span class="admin-sub">Until ' + S.escape(S.shortDate(proof.purgeAfter)) + "</span>";
    const refundNote = '<span class="admin-sub">' +
      (proof.refundOpen ? "Refund open" : "Refund closed") + "</span>";
    return (
      "<tr>" +
        '<td><button class="proof-thumb" type="button" data-proof-open data-id="' + S.escape(proof.id) +
          '" aria-label="Open receipt for ' + S.escape(proof.email || proof.handle) + '">' +
          '<span data-proof-img="' + S.escape(proof.id) + '">' + S.icon("receipt") + "</span>" +
        "</button>" + receiptNote + "</td>" +
        '<td><span class="admin-name">' + S.escape(proof.email || proof.handle) + "</span>" +
          '<span class="admin-sub">' + S.escape(proof.handle || "") + "</span></td>" +
        "<td>" + S.escape(proof.planSlug || "pro") +
          '<span class="admin-sub">' + proof.months + " " + S.plural(proof.months, "month") + "</span></td>" +
        '<td class="mono">' + S.escape("PKR " + S.formatCount(proof.amountPkr)) + "</td>" +
        '<td class="hide-sm">' + S.escape(methodLabel(proof.method)) + reference + "</td>" +
        "<td>" + proofStatus(proof.status) + refundNote + reviewNote + "</td>" +
        '<td class="admin-sub hide-sm">' + S.escape(S.timeAgo(proof.createdAt)) + "</td>" +
        '<td><div class="admin-row-actions">' +
          '<button class="btn btn-sm" type="button" data-proof-open data-id="' + S.escape(proof.id) + '">Open</button>' +
          (pending
            ? '<button class="btn btn-sm" type="button" data-proof-approve data-id="' + S.escape(proof.id) + '">Approve</button>' +
              '<button class="btn btn-sm btn-danger" type="button" data-proof-reject data-id="' + S.escape(proof.id) + '">Reject</button>'
            : "") +
        "</div></td>" +
      "</tr>"
    );
  }

  function renderPayments() {
    if (!paymentsEl) return;
    releaseProofImages();
    const pending = state.payments.filter(function (p) { return p.status === "pending"; }).length;
    if (paymentsCountEl) {
      paymentsCountEl.textContent = state.payments.length
        ? pending + " pending · " + state.payments.length + " total"
        : "No receipts";
    }
    if (!state.payments.length) {
      paymentsEl.innerHTML = "";
      if (paymentsEmptyEl) {
        paymentsEmptyEl.hidden = false;
        paymentsEmptyEl.textContent = "No payment proofs yet. Receipts uploaded from the upgrade page land here.";
      }
      return;
    }
    if (paymentsEmptyEl) paymentsEmptyEl.hidden = true;
    paymentsEl.innerHTML = state.payments.map(paymentRow).join("");
    paintProofThumbs();
  }

  /* ---------------------------------------------------- upgrade requests */

  function fetchUpgradeImage(id) {
    if (state.upgradeShots[id]) return Promise.resolve(state.upgradeShots[id]);
    const headers = new Headers();
    headers.set("X-Client-Id", S.clientId());
    const token = state.token || S.authToken();
    if (token) headers.set("Authorization", "Bearer " + token);
    return fetch(S.apiBase + "/api/admin/subscription-requests/" + encodeURIComponent(id) + "/image", {
      headers: headers,
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Screenshot unavailable.");
        return res.blob();
      })
      .then(function (blob) {
        const url = URL.createObjectURL(blob);
        state.upgradeShots[id] = url;
        return url;
      });
  }

  function upgradeTierLabel(tier) {
    if (tier === "advance") return "Advance Labs";
    if (tier === "squad") return "Squad";
    if (tier === "pro") return "Pro";
    return "Free";
  }

  function adminUserTier(user) {
    if (!user) return "free";
    if (user.planTier === "advance") return "advance";
    if (user.planTier === "squad") return "squad";
    if (user.planTier === "pro" || user.plan === "premium") return "pro";
    return "free";
  }

  function upgradeRow(item) {
    const pending = item.status === "pending";
    const tierClass = item.planTier === "advance"
      ? "is-advance"
      : item.planTier === "squad" ? "is-squad" : "is-pro";
    const codes = state.upgradeCodes[item.id] || [];
    return (
      '<article class="upgrade-queue-item">' +
        '<div class="upgrade-queue-shot" data-upgrade-shot="' + S.escape(item.id) + '">' +
          (item.purgedAt
            ? "<span>Shot deleted</span>"
            : '<span data-upgrade-shot-img="' + S.escape(item.id) + '">' + S.icon("receipt") + "</span>") +
        "</div>" +
        '<div class="upgrade-queue-body">' +
          '<div class="upgrade-queue-head">' +
            '<div class="upgrade-queue-who">' +
              "<strong>" + S.escape(item.handle || item.email) + "</strong>" +
              "<span>" + S.escape(item.email || "") + "</span>" +
            "</div>" +
            proofStatus(item.status) +
          "</div>" +
          '<div class="upgrade-queue-tags">' +
            '<span class="upgrade-queue-tag ' + tierClass + '">' + upgradeTierLabel(item.planTier) + "</span>" +
            '<span class="upgrade-queue-tag">' + item.months + " " + S.plural(item.months, "month") + "</span>" +
            '<span class="upgrade-queue-tag">PKR ' + S.formatCount(item.amountPkr) + "</span>" +
            '<span class="upgrade-queue-tag">' + S.escape(String(item.method || "qr").toUpperCase()) + "</span>" +
            '<span class="upgrade-queue-tag">' + S.escape(S.timeAgo(item.createdAt)) + "</span>" +
          "</div>" +
          (item.reference ? '<p class="upgrade-queue-note">Ref <code>' + S.escape(item.reference) + "</code></p>" : "") +
          (item.note ? '<p class="upgrade-queue-note">' + S.escape(item.note) + "</p>" : "") +
          (item.reviewNote ? '<p class="upgrade-queue-note">Review: ' + S.escape(item.reviewNote) + "</p>" : "") +
          (codes.length
            ? '<div class="upgrade-queue-codes">' +
                codes.map(function (code) { return "<code>" + S.escape(code) + "</code>"; }).join("") +
              "</div>"
            : "") +
          '<div class="upgrade-queue-actions">' +
            (pending
              ? '<button class="btn btn-sm btn-primary" type="button" data-upgrade-approve data-id="' +
                  S.escape(item.id) + '">Approve</button>' +
                '<button class="btn btn-sm btn-danger" type="button" data-upgrade-reject data-id="' +
                  S.escape(item.id) + '">Reject</button>'
              : "") +
            (item.hasScreenshot && !item.purgedAt
              ? '<button class="btn btn-sm btn-ghost" type="button" data-upgrade-open data-id="' +
                  S.escape(item.id) + '">View screenshot</button>'
              : "") +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function renderUpgrades() {
    if (!upgradesEl) return;
    const pending = state.upgrades.filter(function (u) { return u.status === "pending"; }).length;
    if (upgradesCountEl) {
      upgradesCountEl.textContent = state.upgrades.length
        ? pending + " pending · " + state.upgrades.length + " total"
        : "Queue clear";
    }
    if (!state.upgrades.length) {
      upgradesEl.innerHTML = '<p class="muted">No tier requests yet. Pro, Squad and Advance Labs receipts uploaded from the pricing page land here.</p>';
      return;
    }
    upgradesEl.innerHTML = state.upgrades.map(upgradeRow).join("");
    upgradesEl.querySelectorAll("[data-upgrade-shot-img]").forEach(function (host) {
      const id = host.getAttribute("data-upgrade-shot-img");
      fetchUpgradeImage(id)
        .then(function (url) {
          host.innerHTML = '<img src="' + url + '" alt="" loading="lazy" decoding="async">';
        })
        .catch(function () {
          host.innerHTML = S.icon("receipt");
        });
    });
  }

  function upgradeById(id) {
    return state.upgrades.filter(function (u) { return u.id === id; })[0];
  }

  async function approveUpgrade(item) {
    if (!item) return;
    if (!window.confirm("Approve " + upgradeTierLabel(item.planTier) + " for " +
        (item.handle || item.email) + " (" + item.months + " " +
        S.plural(item.months, "month") + ")?")) {
      return;
    }
    try {
      const data = await adminApi("/api/admin/approve-upgrade", {
        method: "POST",
        body: JSON.stringify({ requestId: item.id }),
      });
      const codes = (data && data.squadInvites) || [];
      if (codes.length) state.upgradeCodes[item.id] = codes;
      S.toast(codes.length
        ? "Upgrade approved — two squad codes minted."
        : "Upgrade approved.", "ok");
      await loadBilling();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not approve the upgrade.", "warn");
    }
  }

  async function rejectUpgrade(item) {
    if (!item) return;
    const note = window.prompt("Reason for rejecting this receipt? (optional)", "");
    if (note === null) return;
    try {
      await adminApi("/api/admin/subscription-requests/" + encodeURIComponent(item.id) + "/reject", {
        method: "POST",
        body: JSON.stringify({ note: note }),
      });
      S.toast("Upgrade request rejected.", "ok");
      await loadBilling();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not reject the request.", "warn");
    }
  }

  function openUpgradeShot(id) {
    const url = state.upgradeShots[id];
    if (!url) return;
    S.openDialog(
      '<div class="modal-head"><div><div class="eyebrow">Receipt <span class="slash">/</span> Screenshot</div>' +
        "<h3>Payment proof</h3></div></div>" +
      '<div class="upgrade-shot-full"><img src="' + url + '" alt="Payment receipt screenshot"></div>',
      { wide: true }
    );
  }

  function proofById(id) {
    return state.payments.filter(function (p) { return p.id === id; })[0];
  }

  function openProofDialog(proof) {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<div class="modal-card is-wide proof-modal" role="dialog" aria-modal="true" aria-labelledby="proof-dialog-title">' +
        '<span class="eyebrow">Payment proof · ' + S.escape(methodLabel(proof.method)) + "</span>" +
        '<h3 id="proof-dialog-title">' + S.escape(proof.email || proof.handle) + "</h3>" +
        '<div class="proof-facts">' +
          "<div><span>Amount</span><strong>PKR " + S.formatCount(proof.amountPkr) + "</strong></div>" +
          "<div><span>Months</span><strong>" + proof.months + "</strong></div>" +
          "<div><span>Reference</span><strong>" + S.escape(proof.reference || "—") + "</strong></div>" +
          "<div><span>Submitted</span><strong>" + S.escape(S.shortDate(proof.createdAt)) + "</strong></div>" +
          "<div><span>Screenshot</span><strong>" +
            (proof.purgedAt
              ? "Deleted " + S.escape(S.shortDate(proof.purgedAt))
              : "Deletes " + S.escape(S.shortDateTime(proof.purgeAfter))) +
          "</strong></div>" +
          "<div><span>Refund window</span><strong>" +
            (proof.refundOpen
              ? "Open until " + S.escape(S.shortDateTime(proof.refundDeadline))
              : "Closed · 48 hours passed") +
          "</strong></div>" +
        "</div>" +
        (proof.note ? '<p class="proof-note">' + S.escape(proof.note) + "</p>" : "") +
        '<div class="proof-shot" data-proof-shot><span class="proof-loading">Loading receipt…</span></div>' +
        (proof.status === "pending"
          ? '<div class="modal-actions proof-actions">' +
              '<button type="button" class="btn btn-ghost" data-proof-close>Close</button>' +
              '<button type="button" class="btn btn-danger" data-proof-reject data-id="' + S.escape(proof.id) + '">Reject</button>' +
              '<button type="button" class="btn btn-primary" data-proof-approve data-id="' + S.escape(proof.id) + '">Approve</button>' +
            "</div>"
          : '<div class="modal-actions">' +
              '<button type="button" class="btn btn-ghost" data-proof-close>Close</button>' +
            "</div>") +
      "</div>";
    document.body.appendChild(scrim);

    const shot = scrim.querySelector("[data-proof-shot]");
    if (proof.purgedAt) {
      shot.innerHTML = '<span class="proof-purged">Screenshot deleted after 3 business days. ' +
        "The payment record is kept for accounting and audit.</span>";
      shot.classList.add("is-purged");
    } else {
      fetchProofImage(proof.id)
        .then(function (url) {
          shot.innerHTML = '<img src="' + url + '" alt="Payment receipt">';
          shot.classList.add("has-img");
        })
        .catch(function () {
          shot.innerHTML = "<span>Receipt image could not be loaded.</span>";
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
      if (event.target === scrim || event.target.closest("[data-proof-close]")) {
        close();
        return;
      }
      const approve = event.target.closest("[data-proof-approve]");
      if (approve) {
        close();
        approvePayment(proof);
        return;
      }
      const reject = event.target.closest("[data-proof-reject]");
      if (reject) {
        close();
        openRejectDialog(proof);
      }
    });
  }

  async function approvePayment(proof) {
    const ok = await confirmDialog({
      title: "Approve this payment?",
      body:
        "Grant <strong>" + proof.months + " " + S.plural(proof.months, "month") +
        "</strong> of Pro to <strong>" + S.escape(proof.email || proof.handle) +
        "</strong>. Months stack on any remaining access.",
      confirm: "Approve and grant",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/payments/" + encodeURIComponent(proof.id) + "/approve", {
        method: "POST",
      });
      S.toast(proof.months + " " + S.plural(proof.months, "month") + " granted.", "ok");
      await loadBilling();
      await loadUsers();
      if (state.subsLoaded) await loadSubscriptions();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not approve the payment.", "warn");
    }
  }

  function openRejectDialog(proof) {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="reject-dialog-title" novalidate>' +
        '<span class="eyebrow">Payment review</span>' +
        '<h3 id="reject-dialog-title">Reject this receipt?</h3>' +
        '<p>' + S.escape(proof.email || proof.handle) + " · PKR " +
          S.formatCount(proof.amountPkr) + "</p>" +
        '<div class="modal-form">' +
          '<label class="field"><span class="field-label">Note for the operator</span>' +
            '<textarea name="note" maxlength="500" rows="3" placeholder="The receipt could not be verified."></textarea></label>' +
          '<p class="form-hint">Sent verbatim to the operator in the rejection email and shown in their payment history. ' +
            "Write it as a customer-facing explanation of what to fix, not an internal note.</p>" +
        "</div>" +
        '<div class="form-msg" data-reject-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-reject-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-danger" data-reject-save>Reject receipt</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = scrim.querySelector("[data-reject-msg]");
    const saveBtn = scrim.querySelector("[data-reject-save]");

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-reject-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        await adminApi("/api/admin/payments/" + encodeURIComponent(proof.id) + "/reject", {
          method: "POST",
          body: JSON.stringify({ note: fieldValue(form, "note").trim() }),
        });
        close();
        S.toast("Receipt rejected.", "ok");
        await loadBilling();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message || "Could not reject the receipt.", "bad");
      }
    });

    const noteInput = form.querySelector('textarea[name="note"]');
    if (noteInput) noteInput.focus();
  }

  function voucherState(voucher) {
    if (!voucher.isActive) return { key: "paused", label: "Paused" };
    if (voucher.expiresAt && new Date(voucher.expiresAt).getTime() < Date.now()) {
      return { key: "expired", label: "Expired" };
    }
    if (voucher.redeemed >= voucher.maxRedemptions) return { key: "spent", label: "Fully redeemed" };
    return { key: "live", label: "Redeemable" };
  }

  function voucherRow(voucher) {
    const stateInfo = voucherState(voucher);
    const limit = Math.max(voucher.maxRedemptions, 1);
    const percent = Math.min(100, Math.round((voucher.redeemed / limit) * 100));
    return (
      '<article class="voucher-item is-' + stateInfo.key + '">' +
        '<div class="voucher-main">' +
          '<div class="voucher-code">' +
            "<code>" + S.escape(voucher.code) + "</code>" +
            '<button class="icon-btn" type="button" data-voucher-copy="' + S.escape(voucher.code) +
              '" aria-label="Copy code">' + S.icon("copy") + "</button>" +
          "</div>" +
          '<div class="voucher-meta">' +
            "<span>" + S.escape(voucher.label || "Untitled") + "</span>" +
            "<span>" + voucher.months + " " + S.plural(voucher.months, "month") + "</span>" +
            "<span>" + voucher.redeemed + " / " + voucher.maxRedemptions + " redeemed</span>" +
            "<span>" + (voucher.expiresAt ? "Expires " + S.escape(S.shortDate(voucher.expiresAt)) : "No expiry") + "</span>" +
          "</div>" +
          '<div class="voucher-bar" aria-hidden="true"><span style="width:' + percent + '%"></span></div>' +
        "</div>" +
        '<div class="voucher-actions">' +
          '<span class="admin-status ' + (stateInfo.key === "live" ? "is-live" : "is-muted") + '">' +
            S.escape(stateInfo.label) + "</span>" +
          '<button class="btn btn-sm" type="button" data-voucher-toggle data-id="' +
            S.escape(voucher.id) + '" data-active="' + (voucher.isActive ? "false" : "true") + '">' +
            (voucher.isActive ? "Pause" : "Resume") + "</button>" +
          '<button class="btn btn-sm btn-danger" type="button" data-voucher-delete data-id="' +
            S.escape(voucher.id) + '">Delete</button>' +
        "</div>" +
      "</article>"
    );
  }

  function renderVouchers() {
    if (!vouchersEl) return;
    const redemptions = state.vouchers.reduce(function (sum, v) { return sum + (v.redeemed || 0); }, 0);
    if (vouchersCountEl) {
      vouchersCountEl.textContent = state.vouchers.length
        ? state.vouchers.length + " " + S.plural(state.vouchers.length, "code") + " · " +
          redemptions + " redeemed"
        : "No codes";
    }
    if (!state.vouchers.length) {
      vouchersEl.innerHTML = '<p class="muted">No vouchers yet. Create a code for giveaways, refunds or manual sales.</p>';
      return;
    }
    vouchersEl.innerHTML = state.vouchers.map(voucherRow).join("");
  }

  async function loadBilling() {
    if (!paymentsEl && !vouchersEl && !upgradesEl && !discountsEl) return;
    try {
      const [payments, vouchers, discounts, upgrades] = await Promise.all([
        adminApi("/api/admin/payments"),
        adminApi("/api/admin/vouchers"),
        discountsEl ? adminApi("/api/admin/discounts") : Promise.resolve({ items: [] }),
        upgradesEl ? adminApi("/api/admin/subscription-requests") : Promise.resolve({ items: [] }),
      ]);
      state.payments = payments.items || [];
      state.vouchers = vouchers.items || [];
      state.discounts = discounts.items || [];
      state.upgrades = upgrades.items || [];
      state.billingLoaded = true;
      renderPayments();
      renderVouchers();
      renderDiscounts();
      renderUpgrades();
      updateTabCounts();
      renderOverview();
    } catch (err) {
      if (authExpired(err)) return;
      if (paymentsEl) {
        paymentsEl.innerHTML = '<tr><td colspan="8" class="muted">Payments unavailable. ' +
          S.escape(err.message || "") + "</td></tr>";
      }
      if (vouchersEl) {
        vouchersEl.innerHTML = '<p class="muted">Vouchers unavailable. ' + S.escape(err.message || "") + "</p>";
      }
      if (discountsEl) {
        discountsEl.innerHTML = '<p class="muted">Discount codes unavailable. ' + S.escape(err.message || "") + "</p>";
      }
      if (upgradesEl) {
        upgradesEl.innerHTML = '<p class="muted">Upgrade requests unavailable. ' + S.escape(err.message || "") + "</p>";
      }
    }
  }

  function copyCode(code, button) {
    function done() {
      S.toast("Voucher code copied.", "ok");
      if (button) {
        const original = button.innerHTML;
        button.innerHTML = S.icon("check");
        window.setTimeout(function () {
          button.innerHTML = original;
        }, 1400);
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(done, function () {
        S.toast("Could not copy the code.", "warn");
      });
      return;
    }
    const field = document.createElement("textarea");
    field.value = code;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    try {
      document.execCommand("copy");
      done();
    } catch (err) {
      S.toast("Could not copy the code.", "warn");
    }
    field.remove();
  }

  function voucherCreatedDialog(voucher) {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="voucher-created-title">' +
        '<span class="eyebrow">Voucher created</span>' +
        '<h3 id="voucher-created-title">' + S.escape(voucher.code) + "</h3>" +
        "<p>" + voucher.months + " " + S.plural(voucher.months, "month") + " of Pro · " +
          voucher.maxRedemptions + " " + S.plural(voucher.maxRedemptions, "redemption") + "</p>" +
        '<div class="voucher-created-code"><code>' + S.escape(voucher.code) + "</code>" +
          '<button class="btn btn-sm" type="button" data-voucher-copy="' + S.escape(voucher.code) +
            '">' + S.icon("copy") + "Copy</button></div>" +
        '<p class="form-hint">Share the code with the operator. It activates access instantly on the upgrade page.</p>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-primary" data-voucher-done>Done</button>' +
        "</div>" +
      "</div>";
    document.body.appendChild(scrim);

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-voucher-done]")) {
        close();
        return;
      }
      const copy = event.target.closest("[data-voucher-copy]");
      if (copy) copyCode(copy.getAttribute("data-voucher-copy"), copy);
    });
  }

  function openVoucherDialog() {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="voucher-dialog-title" novalidate>' +
        '<span class="eyebrow">Access code</span>' +
        '<h3 id="voucher-dialog-title">Create a voucher</h3>' +
        '<div class="modal-form">' +
          '<label class="field"><span class="field-label">Label <span class="field-opt">internal</span></span>' +
            '<input name="label" maxlength="80" placeholder="Launch giveaway" autocomplete="off"></label>' +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Months</span>' +
              '<select name="months">' +
                '<option value="1" selected>1 month</option>' +
                '<option value="2">2 months</option>' +
                '<option value="3">3 months</option>' +
                '<option value="6">6 months</option>' +
                '<option value="12">12 months</option>' +
              "</select></label>" +
            '<label class="field"><span class="field-label">Max redemptions</span>' +
              '<input name="maxRedemptions" type="number" min="1" max="500" step="1" value="1"></label>' +
          "</div>" +
          '<label class="field"><span class="field-label">Expires <span class="field-opt">optional</span></span>' +
            '<input name="expiresAt" type="date"></label>' +
          '<p class="form-hint">A code is redeemable until it hits the limit or the expiry date. ' +
            "Months stack on the operator's existing access.</p>" +
        "</div>" +
        '<div class="form-msg" data-voucher-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-voucher-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-voucher-save>Create voucher</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = scrim.querySelector("[data-voucher-msg]");
    const saveBtn = scrim.querySelector("[data-voucher-save]");

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-voucher-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        label: fieldValue(form, "label").trim(),
        months: parseInt(fieldValue(form, "months"), 10) || 1,
        maxRedemptions: parseInt(fieldValue(form, "maxRedemptions"), 10) || 1,
        expiresAt: fieldValue(form, "expiresAt"),
      };
      if (payload.maxRedemptions < 1 || payload.maxRedemptions > 500) {
        setMsg(msg, "Max redemptions must be between 1 and 500.", "bad");
        return;
      }
      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        const voucher = await adminApi("/api/admin/vouchers", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        close();
        S.toast("Voucher " + voucher.code + " created.", "ok");
        await loadBilling();
        voucherCreatedDialog(voucher);
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message || "Could not create the voucher.", "bad");
      }
    });

    const labelInput = form.querySelector('input[name="label"]');
    if (labelInput) labelInput.focus();
  }

  async function toggleVoucher(voucher, active) {
    try {
      await adminApi("/api/admin/vouchers/" + encodeURIComponent(voucher.id), {
        method: "PATCH",
        body: JSON.stringify({ isActive: active }),
      });
      S.toast(active ? "Voucher resumed." : "Voucher paused.", "ok");
      await loadBilling();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not update the voucher.", "warn");
    }
  }

  async function deleteVoucher(voucher) {
    const ok = await confirmDialog({
      title: "Delete this voucher?",
      body:
        "<strong>" + S.escape(voucher.code) + "</strong> stops working immediately. " +
        "Its " + voucher.redeemed + " " + S.plural(voucher.redeemed, "redemption") +
        " stay on the accounts that used it.",
      confirm: "Delete voucher",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/vouchers/" + encodeURIComponent(voucher.id), { method: "DELETE" });
      S.toast("Voucher deleted.", "ok");
      await loadBilling();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not delete the voucher.", "warn");
    }
  }

  /* ------------------------------------------------------- discount codes */

  function discountState(discount) {
    if (!discount.isActive) return { key: "paused", label: "Paused" };
    if (discount.expiresAt && new Date(discount.expiresAt).getTime() < Date.now()) {
      return { key: "expired", label: "Expired" };
    }
    if (discount.maxUses > 0 && discount.timesUsed >= discount.maxUses) {
      return { key: "spent", label: "Fully used" };
    }
    return { key: "live", label: "Live" };
  }

  function discountValue(discount) {
    return discount.kind === "flat"
      ? "PKR " + S.formatCount(discount.amountOffPkr) + " off"
      : discount.percentOff + "% off";
  }

  function discountScope(discount) {
    if (discount.planTier === "pro") return "Pro only";
    if (discount.planTier === "squad") return "Squad only";
    if (discount.planTier === "advance") return "Advance Labs only";
    return "All paid plans";
  }

  // Expiry is stored as the end of the operator's chosen day in UTC; render the
  // same day rather than letting the local timezone push it forward.
  function discountExpiry(value) {
    const day = String(value).slice(0, 10);
    const date = new Date(day + "T00:00:00Z");
    if (isNaN(date.getTime())) return "-";
    return date.toLocaleDateString("en-GB", {
      day: "2-digit", month: "short", year: "numeric", timeZone: "UTC",
    });
  }

  function discountRow(discount) {
    const stateInfo = discountState(discount);
    const limit = discount.maxUses;
    const percent = limit > 0 ? Math.min(100, Math.round((discount.timesUsed / limit) * 100)) : 0;
    return (
      '<article class="voucher-item is-' + stateInfo.key + '">' +
        '<div class="voucher-main">' +
          '<div class="voucher-code">' +
            "<code>" + S.escape(discount.code) + "</code>" +
            '<span class="voucher-value">' + S.escape(discountValue(discount)) + "</span>" +
          "</div>" +
          '<div class="voucher-meta">' +
            (discount.label ? "<span>" + S.escape(discount.label) + "</span>" : "") +
            "<span>" + discountScope(discount) + "</span>" +
            "<span>" + discount.timesUsed + " / " + (limit > 0 ? limit : "∞") + " used</span>" +
            "<span>" + (discount.expiresAt ? "Expires " + S.escape(discountExpiry(discount.expiresAt)) : "No expiry") + "</span>" +
          "</div>" +
          (limit > 0 ? '<div class="voucher-bar" aria-hidden="true"><span style="width:' + percent + '%"></span></div>' : "") +
        "</div>" +
        '<div class="voucher-actions">' +
          '<span class="admin-status' + (stateInfo.key === "live" ? " is-live" : "") + '">' +
            stateInfo.label + "</span>" +
          '<button class="btn btn-sm" type="button" data-discount-toggle data-id="' +
            S.escape(discount.id) + '" data-active="' + (discount.isActive ? "false" : "true") + '">' +
            (discount.isActive ? "Pause" : "Resume") + "</button>" +
          '<button class="btn btn-sm btn-danger" type="button" data-discount-delete data-id="' +
            S.escape(discount.id) + '">Delete</button>' +
        "</div>" +
      "</article>"
    );
  }

  function renderDiscounts() {
    if (!discountsEl) return;
    if (discountsCountEl) {
      const live = state.discounts.filter(function (d) {
        return discountState(d).key === "live";
      }).length;
      discountsCountEl.textContent = state.discounts.length
        ? live + " live · " + state.discounts.length + " total"
        : "";
    }
    if (!state.discounts.length) {
      discountsEl.innerHTML = '<p class="muted">No discount codes yet. Create one for a launch, a campus event or a win-back.</p>';
      return;
    }
    discountsEl.innerHTML = state.discounts.map(discountRow).join("");
  }

  function openDiscountDialog() {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="discount-dialog-title" novalidate>' +
        '<span class="eyebrow">Price code</span>' +
        '<h3 id="discount-dialog-title">Create a discount code</h3>' +
        '<div class="modal-form">' +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Code</span>' +
              '<input name="code" maxlength="40" placeholder="LAUNCH20" autocomplete="off" spellcheck="false" required></label>' +
            '<label class="field"><span class="field-label">Label <span class="field-opt">internal</span></span>' +
              '<input name="label" maxlength="80" placeholder="Launch week" autocomplete="off"></label>' +
          "</div>" +
          '<div class="field-row three">' +
            '<label class="field"><span class="field-label">Type</span>' +
              '<select name="kind">' +
                '<option value="percent" selected>Percent off</option>' +
                '<option value="flat">Flat PKR off</option>' +
              "</select></label>" +
            '<label class="field"><span class="field-label" data-discount-value-label>Percent off</span>' +
              '<input name="value" type="number" min="1" max="90" step="1" value="10"></label>' +
            '<label class="field"><span class="field-label">Applies to</span>' +
              '<select name="planTier">' +
                '<option value="" selected>All paid plans</option>' +
                '<option value="pro">Pro only</option>' +
                '<option value="squad">Squad only</option>' +
                '<option value="advance">Advance Labs only</option>' +
              "</select></label>" +
          "</div>" +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Max uses <span class="field-opt">0 = unlimited</span></span>' +
              '<input name="maxUses" type="number" min="0" max="100000" step="1" value="0"></label>' +
            '<label class="field"><span class="field-label">Expires <span class="field-opt">optional</span></span>' +
              '<input name="expiresAt" type="date"></label>' +
          "</div>" +
          '<p class="form-hint">The server recomputes the price when the receipt is submitted. ' +
            "A rejected receipt returns its use.</p>" +
        "</div>" +
        '<div class="form-msg" data-discount-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-discount-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-discount-save>Create code</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = scrim.querySelector("[data-discount-msg]");
    const saveBtn = scrim.querySelector("[data-discount-save]");
    const kindSelect = form.querySelector('select[name="kind"]');
    const valueInput = form.querySelector('input[name="value"]');
    const valueLabel = form.querySelector("[data-discount-value-label]");

    function syncValueField() {
      const flat = kindSelect.value === "flat";
      valueLabel.textContent = flat ? "PKR off" : "Percent off";
      valueInput.max = flat ? "1000000" : "90";
      valueInput.value = flat ? "500" : "10";
    }
    kindSelect.addEventListener("change", syncValueField);

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-discount-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const code = fieldValue(form, "code").trim().toUpperCase();
      const kind = kindSelect.value === "flat" ? "flat" : "percent";
      const value = parseInt(fieldValue(form, "value"), 10) || 0;
      const maxUses = parseInt(fieldValue(form, "maxUses"), 10) || 0;

      if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(code)) {
        setMsg(msg, "Use 3–40 letters, digits or dashes, starting with a letter or digit.", "bad");
        return;
      }
      if (kind === "percent" ? value < 1 || value > 90 : value < 1 || value > 1000000) {
        setMsg(msg, kind === "percent"
          ? "Percentage must be between 1 and 90."
          : "Flat discount must be between 1 and 1,000,000 PKR.", "bad");
        return;
      }
      if (maxUses < 0 || maxUses > 100000) {
        setMsg(msg, "Max uses must be between 0 and 100000.", "bad");
        return;
      }

      const payload = {
        code: code,
        label: fieldValue(form, "label").trim(),
        kind: kind,
        percentOff: kind === "percent" ? value : 0,
        amountOffPkr: kind === "flat" ? value : 0,
        planTier: fieldValue(form, "planTier"),
        maxUses: maxUses,
        expiresAt: fieldValue(form, "expiresAt"),
      };

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        await adminApi("/api/admin/discounts", { method: "POST", body: JSON.stringify(payload) });
        close();
        S.toast("Discount code " + code + " created.", "ok");
        await loadBilling();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message || "Could not create the discount code.", "bad");
      }
    });

    const codeInput = form.querySelector('input[name="code"]');
    if (codeInput) codeInput.focus();
  }

  async function toggleDiscount(discount, active) {
    try {
      await adminApi("/api/admin/discounts/" + encodeURIComponent(discount.id), {
        method: "PATCH",
        body: JSON.stringify({ isActive: active }),
      });
      S.toast(active ? "Discount resumed." : "Discount paused.", "ok");
      await loadBilling();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not update the discount.", "warn");
    }
  }

  async function deleteDiscount(discount) {
    const ok = await confirmDialog({
      title: "Delete this discount code?",
      body:
        "<strong>" + S.escape(discount.code) + "</strong> stops working immediately. " +
        "Submitted receipts keep the amount that was already quoted.",
      confirm: "Delete code",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/discounts/" + encodeURIComponent(discount.id), { method: "DELETE" });
      S.toast("Discount code deleted.", "ok");
      await loadBilling();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not delete the discount.", "warn");
    }
  }

  if (paymentsEl) {
    paymentsEl.addEventListener("click", function (event) {
      const open = event.target.closest("[data-proof-open]");
      if (open) {
        const proof = proofById(open.getAttribute("data-id"));
        if (proof) openProofDialog(proof);
        return;
      }
      const approve = event.target.closest("[data-proof-approve]");
      if (approve) {
        const proof = proofById(approve.getAttribute("data-id"));
        if (proof) approvePayment(proof);
        return;
      }
      const reject = event.target.closest("[data-proof-reject]");
      if (reject) {
        const proof = proofById(reject.getAttribute("data-id"));
        if (proof) openRejectDialog(proof);
      }
    });
  }

  if (upgradesEl) {
    upgradesEl.addEventListener("click", function (event) {
      const approve = event.target.closest("[data-upgrade-approve]");
      if (approve) {
        approveUpgrade(upgradeById(approve.getAttribute("data-id")));
        return;
      }
      const reject = event.target.closest("[data-upgrade-reject]");
      if (reject) {
        rejectUpgrade(upgradeById(reject.getAttribute("data-id")));
        return;
      }
      const shot = event.target.closest("[data-upgrade-open]");
      if (shot) {
        openUpgradeShot(shot.getAttribute("data-id"));
      }
    });
  }

  if (vouchersEl) {
    vouchersEl.addEventListener("click", function (event) {
      const copy = event.target.closest("[data-voucher-copy]");
      if (copy) {
        copyCode(copy.getAttribute("data-voucher-copy"), copy);
        return;
      }
      const toggle = event.target.closest("[data-voucher-toggle]");
      if (toggle) {
        const voucher = state.vouchers.filter(function (v) {
          return v.id === toggle.getAttribute("data-id");
        })[0];
        if (voucher) toggleVoucher(voucher, toggle.getAttribute("data-active") === "true");
        return;
      }
      const remove = event.target.closest("[data-voucher-delete]");
      if (remove) {
        const voucher = state.vouchers.filter(function (v) {
          return v.id === remove.getAttribute("data-id");
        })[0];
        if (voucher) deleteVoucher(voucher);
      }
    });
  }

  if (discountsEl) {
    discountsEl.addEventListener("click", function (event) {
      const toggle = event.target.closest("[data-discount-toggle]");
      if (toggle) {
        const discount = state.discounts.filter(function (d) {
          return d.id === toggle.getAttribute("data-id");
        })[0];
        if (discount) toggleDiscount(discount, toggle.getAttribute("data-active") === "true");
        return;
      }
      const remove = event.target.closest("[data-discount-delete]");
      if (remove) {
        const discount = state.discounts.filter(function (d) {
          return d.id === remove.getAttribute("data-id");
        })[0];
        if (discount) deleteDiscount(discount);
      }
    });
  }

  if (discountNewBtn) discountNewBtn.addEventListener("click", openDiscountDialog);

  if (voucherNewBtn) voucherNewBtn.addEventListener("click", openVoucherDialog);
  if (billingRefreshBtn) {
    billingRefreshBtn.addEventListener("click", async function () {
      billingRefreshBtn.disabled = true;
      try {
        await loadBilling();
        S.toast("Billing queue reloaded.", "ok");
      } finally {
        billingRefreshBtn.disabled = false;
      }
    });
  }

  /* -------------------------------------------------------------- system controls */

  let overrideBusy = false;

  function renderHostingPools() {
    const hosting = state.hosting;
    const loaded = state.settingsLoaded;
    const plural = function (n) { return n === 1 ? "slot" : "slots"; };
    const hoursText = function (seconds) {
      const h = (Number(seconds) || 0) / 3600;
      return (h >= 10 ? h.toFixed(0) : h.toFixed(1)) + " h";
    };
    if (systemStateEl) {
      systemStateEl.textContent = !loaded
        ? "Loading…"
        : !hosting
          ? "Unavailable"
          : hosting.flyPaidConfigured || hosting.flyConfigured
            ? "Hosting live"
            : "Hosting disabled";
    }
    const renderPool = function (stateEl, detailEl, configured, slots, offlineCopy, onlineCopy) {
      if (stateEl) {
        stateEl.textContent = !loaded
          ? "Loading…"
          : configured
            ? slots + " " + plural(slots)
            : "Offline";
        stateEl.classList.toggle("live", loaded && configured);
      }
      if (detailEl && loaded) {
        detailEl.textContent = configured ? onlineCopy(slots) : offlineCopy;
      }
    };
    const freeOn = !!(hosting && hosting.flyConfigured);
    const freeLive = hosting ? Number(hosting.freeLiveSessions) || 0 : 0;
    renderPool(
      poolFreeStateEl,
      poolFreeDetailEl,
      freeOn,
      hosting ? hosting.freePoolSlots : 0,
      "Not configured. Set FLY_API_TOKEN, FLY_LAB_IMAGE and FLY_LAB_SLOTS to host free Web labs on the personal Fly org.",
      function (n) {
        return "Serving free accounts' Web labs over public HTTPS on " + n + " pre-created " + plural(n) +
          " in the personal Fly org; " + freeLive + " live now. No VPN required.";
      }
    );
    const paidOn = !!(hosting && hosting.flyPaidConfigured);
    const liveSessions = hosting ? Number(hosting.paidLiveSessions) || 0 : 0;
    renderPool(
      poolPaidStateEl,
      poolPaidDetailEl,
      paidOn,
      hosting ? hosting.paidPoolSlots : 0,
      "Not configured. Set FLY_PAID_API_TOKEN, FLY_PAID_LAB_IMAGE and FLY_PAID_LAB_SLOTS to run hosted labs in the SkelerSecurity org.",
      function (n) {
        return "Serving paying accounts, admins and overridden events on " + n + " pre-created " + plural(n) +
          " billed to the SkelerSecurity org; " + liveSessions + " live now.";
      }
    );

    const overrideActive = !!(hosting && hosting.eventOverrideActive);
    if (overrideStateEl) {
      overrideStateEl.textContent = !loaded
        ? "Loading…"
        : !hosting
          ? "—"
          : overrideActive
            ? "Active"
            : "Off";
      overrideStateEl.classList.toggle("live", loaded && overrideActive);
    }
    if (overrideMinutesEl && hosting && hosting.eventOverrideMaxMinutes) {
      overrideMinutesEl.max = String(hosting.eventOverrideMaxMinutes);
      if (!overrideMinutesEl.value) overrideMinutesEl.value = "120";
    }
    const overrideControlsDisabled = !loaded || !hosting || !paidOn || overrideBusy;
    if (overrideMinutesEl) overrideMinutesEl.disabled = overrideControlsDisabled;
    if (overrideStartBtn) overrideStartBtn.disabled = overrideControlsDisabled;
    if (overrideClearBtn) overrideClearBtn.disabled = overrideControlsDisabled || !overrideActive;
    if (overrideDetailEl && loaded && hosting) {
      if (!paidOn) {
        overrideDetailEl.textContent = "Paid pool is not configured, so the event override is unavailable.";
      } else if (overrideActive && hosting.eventOverrideUntil) {
        const until = new Date(hosting.eventOverrideUntil);
        const untilText = isNaN(until.getTime()) ? hosting.eventOverrideUntil : until.toLocaleString();
        const minutesLeft = isNaN(until.getTime()) ? null : Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60000));
        overrideDetailEl.textContent = "Active until " + untilText +
          (minutesLeft ? " (about " + minutesLeft + " min left)" : "") +
          ". Free accounts currently start sessions on the SkelerSecurity paid pool; the override clears itself at expiry.";
      } else {
        overrideDetailEl.textContent = "Off. Start a time-boxed window to route free accounts to the SkelerSecurity paid pool for a large demo; it expires automatically.";
      }
    }

    if (freeBudgetStateEl) {
      if (!loaded) {
        freeBudgetStateEl.textContent = "Loading…";
        freeBudgetStateEl.classList.remove("live");
      } else if (!hosting || !freeOn) {
        freeBudgetStateEl.textContent = "Offline";
        freeBudgetStateEl.classList.remove("live");
      } else {
        freeBudgetStateEl.textContent = hosting.freePoolBudgetReached ? "Reached" : "Within cap";
        freeBudgetStateEl.classList.toggle("live", !!hosting.freePoolBudgetReached);
      }
    }
    if (freeBudgetDetailEl && loaded && hosting) {
      freeBudgetDetailEl.textContent = freeOn
        ? "Used " + hoursText(hosting.freePoolUsedSeconds) + " of " +
          hoursText(hosting.freePoolMonthlySeconds) +
          " machine time this month across " + hosting.freePoolSlots + " free " +
          plural(hosting.freePoolSlots) + " on the personal Fly org. New free Web launches pause at the cap."
        : "Not billing yet. Set the free Fly pool environment variables to enable the monthly machine-hour guard.";
    }

    if (budgetStateEl) {
      if (!loaded) {
        budgetStateEl.textContent = "Loading…";
        budgetStateEl.classList.remove("live");
      } else if (!hosting || !hosting.flyPaidConfigured) {
        budgetStateEl.textContent = "Offline";
        budgetStateEl.classList.remove("live");
      } else {
        budgetStateEl.textContent = hosting.paidPoolBudgetReached ? "Reached" : "Within cap";
        budgetStateEl.classList.toggle("live", !!hosting.paidPoolBudgetReached);
      }
    }
    if (budgetDetailEl && loaded && hosting) {
      budgetDetailEl.textContent = paidOn
        ? "Used " + hoursText(hosting.paidPoolUsedSeconds) + " of " +
          hoursText(hosting.paidPoolMonthlySeconds) +
          " machine time this month across " + hosting.paidPoolSlots + " paid " +
          plural(hosting.paidPoolSlots) + ". New paid launches pause at the cap."
        : "Not billing yet. Set the paid Fly pool environment variables to enable the monthly machine-hour guard.";
    }

    if (systemNoteEl) {
      if (!loaded) {
        systemNoteEl.textContent = "";
      } else if (hosting && (hosting.flyPaidConfigured || hosting.flyConfigured)) {
        const parts = [];
        if (hosting.flyConfigured) {
          parts.push("Free accounts play browser Web labs on the personal Fly org over public HTTPS links (30-minute window, monthly machine-hour guard).");
        } else {
          parts.push("The free Web lab pool is not configured, so free accounts only reach Web labs during the event override.");
        }
        if (hosting.flyPaidConfigured) {
          parts.push("Paying accounts, admins and overridden events run on the SkelerSecurity org over the WireGuard VPN.");
        }
        if (overrideActive) {
          parts.push("Event override is active: free accounts are routed to the SkelerSecurity paid pool until it expires.");
        } else if (hosting.flyPaidConfigured) {
          parts.push("Network and non-Web labs stay locked for free accounts outside the override.");
        }
        systemNoteEl.textContent = parts.join(" ");
      } else if (hosting) {
        systemNoteEl.textContent = "Hosted lab machines are not configured on this API. Lab sessions are disabled.";
      }
    }
  }

  async function saveEventOverride(minutes, okMessage) {
    overrideBusy = true;
    renderHostingPools();
    if (overrideMsgEl) setMsg(overrideMsgEl, "", "");
    try {
      const data = await adminApi("/api/admin/settings/event-override", {
        method: "POST",
        body: JSON.stringify({ minutes: minutes }),
      });
      state.hosting = data;
      state.settingsLoaded = true;
      renderHostingPools();
      if (overrideMsgEl) setMsg(overrideMsgEl, okMessage, "ok");
      S.toast(okMessage, "ok");
    } catch (err) {
      if (authExpired(err)) return;
      const message = err.message || "Could not update the event override.";
      if (overrideMsgEl) setMsg(overrideMsgEl, message, "bad");
      S.toast(message, "warn");
    } finally {
      overrideBusy = false;
      renderHostingPools();
    }
  }

  if (overrideFormEl) {
    overrideFormEl.addEventListener("submit", async function (event) {
      event.preventDefault();
      const hosting = state.hosting;
      if (!hosting || !hosting.flyPaidConfigured || overrideBusy) return;
      const max = hosting.eventOverrideMaxMinutes || 480;
      const minutes = parseInt(overrideMinutesEl ? overrideMinutesEl.value : "0", 10);
      if (!Number.isFinite(minutes) || minutes < 1) {
        if (overrideMsgEl) setMsg(overrideMsgEl, "Enter a duration in minutes.", "bad");
        return;
      }
      if (minutes > max) {
        if (overrideMsgEl) setMsg(overrideMsgEl, "Maximum is " + max + " minutes.", "bad");
        return;
      }
      const ok = await confirmDialog({
        title: "Route free accounts to the paid pool?",
        body: "For the next " + minutes + " minutes, free accounts can start labs in the SkelerSecurity org and bill that org. The override expires automatically at the end of the window.",
        confirm: "Start override",
      });
      if (!ok) return;
      await saveEventOverride(minutes, "Event override active for " + minutes + " minutes.");
    });
  }

  if (overrideClearBtn) {
    overrideClearBtn.addEventListener("click", async function () {
      if (overrideBusy) return;
      const ok = await confirmDialog({
        title: "Clear the event override?",
        body: "Free accounts leave the paid pool immediately and return to the free Web lab pool; Network labs return to the upgrade prompt. Sessions already running on the paid pool keep their normal TTL.",
        confirm: "Clear override",
      });
      if (!ok) return;
      await saveEventOverride(0, "Event override cleared.");
    });
  }

  async function loadSettings() {
    if (!systemStateEl) return;
    try {
      const data = await adminApi("/api/admin/settings");
      state.hosting = data;
      state.settingsLoaded = true;
      renderHostingPools();
    } catch (err) {
      if (authExpired(err)) return;
      state.hosting = null;
      state.settingsLoaded = false;
      renderHostingPools();
      if (systemNoteEl) {
        systemNoteEl.textContent = "Hosting status unavailable: " + (err.message || "unknown error");
      }
    }
  }

  /* --------------------------------------------------------------- community */

  const communityForm = document.querySelector("[data-community-form]");
  const communityStatusEl = document.querySelector("[data-community-status]");
  const communityMsgEl = document.querySelector("[data-community-msg]");
  const communitySaveBtn = document.querySelector("[data-community-save]");
  const INVITE_STICKER = "https://i.ibb.co/RpS4YpDB/invite-skully-logo.webp";

  function communityPreviewMarkup(which) {
    const isDiscord = which === "discord";
    const logo = fieldValue(communityForm, isDiscord ? "discordLogo" : "inviteIcon").trim() ||
      (isDiscord ? "" : INVITE_STICKER);
    const hasAddress = isDiscord && fieldValue(communityForm, "discordUrl").trim() !== "";
    const media = logo
      ? '<img src="' + S.escape(logo) + '" alt="">'
      : S.icon(isDiscord ? "chat" : "userPlus");
    const note = isDiscord
      ? (hasAddress ? "Join the server." : "Server address is being configured by an admin.")
      : "Share your link and bring an operator in.";
    return (
      '<div class="dash-help dash-community-card' + (isDiscord && !hasAddress ? " is-muted" : "") + '">' +
        '<span class="dash-help-media">' + media + "</span>" +
        '<span class="dash-help-copy"><strong>' +
          (isDiscord ? "Our Discord community" : "Invite a friend") +
          "</strong><span>" + S.escape(note) + "</span></span>" +
        (isDiscord && !hasAddress ? "" : '<span class="dash-help-go">' + S.icon("arrowRight") + "</span>") +
      "</div>"
    );
  }

  function paintCommunityPreviews() {
    if (!communityForm) return;
    document.querySelectorAll("[data-community-preview]").forEach(function (box) {
      const body = box.querySelector(".community-preview-body");
      if (!body) return;
      body.innerHTML = communityPreviewMarkup(box.getAttribute("data-community-preview"));
      box.classList.remove("has-broken-media");
      body.querySelectorAll("img").forEach(function (img) {
        if (img.complete && img.naturalWidth === 0) {
          box.classList.add("has-broken-media");
          return;
        }
        img.addEventListener("error", function () {
          box.classList.add("has-broken-media");
        }, { once: true });
      });
    });
  }

  function renderCommunity() {
    if (!communityForm) return;
    const settings = state.community || {};
    communityForm.querySelector('[name="discordUrl"]').value = settings.discordUrl || "";
    communityForm.querySelector('[name="discordLogo"]').value = settings.discordLogo || "";
    communityForm.querySelector('[name="inviteIcon"]').value = settings.inviteIcon || "";
    communityForm.querySelector('[name="invitePopupIcon"]').value = settings.invitePopupIcon || "";
    if (communityStatusEl) {
      communityStatusEl.textContent = settings.discordUrl ? "Discord live" : "Discord not set";
    }
    paintCommunityPreviews();
  }

  async function loadCommunity() {
    if (!communityForm) return;
    try {
      state.community = await adminApi("/api/admin/community");
      state.communityLoaded = true;
      renderCommunity();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      if (communityStatusEl) communityStatusEl.textContent = "Unavailable";
      S.toast(err.message || "Could not load community cards.", "warn");
    }
  }

  if (communityForm) {
    communityForm.addEventListener("input", paintCommunityPreviews);
    communityForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        discordUrl: fieldValue(communityForm, "discordUrl").trim(),
        discordLogo: fieldValue(communityForm, "discordLogo").trim(),
        inviteIcon: fieldValue(communityForm, "inviteIcon").trim(),
        invitePopupIcon: fieldValue(communityForm, "invitePopupIcon").trim(),
      };

      const address = payload.discordUrl;
      if (address && !/^https?:\/\//i.test(address)) {
        setMsg(communityMsgEl, "The Discord address must start with http:// or https://.", "bad");
        communityForm.querySelector('[name="discordUrl"]').focus();
        return;
      }
      const artwork = [
        ["discordLogo", "Discord logo"],
        ["inviteIcon", "invite card icon"],
        ["invitePopupIcon", "invite pop-up icon"],
      ];
      for (let i = 0; i < artwork.length; i++) {
        const value = payload[artwork[i][0]];
        if (!value) continue;
        if (!/^(https?:\/\/|\/)/i.test(value) || !/\.(png|jpe?g|webp|gif|svg|avif)([?#]|$)/i.test(value)) {
          setMsg(communityMsgEl,
            "The " + artwork[i][1] + " must be a direct image link ending in .png, .jpg, .webp, " +
            ".gif, .svg or .avif — not the server or a shortened page link.", "bad");
          communityForm.querySelector('[name="' + artwork[i][0] + '"]').focus();
          return;
        }
      }

      communitySaveBtn.disabled = true;
      setMsg(communityMsgEl, "Saving…", "");
      try {
        state.community = await adminApi("/api/admin/community", {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        state.communityLoaded = true;
        renderCommunity();
        updateTabCounts();
        setMsg(communityMsgEl, "Community cards saved. Dashboards pick this up on reload.", "ok");
        S.toast("Community cards updated.", "ok");
      } catch (err) {
        if (authExpired(err)) return;
        setMsg(communityMsgEl, err.message || "Could not save the community cards.", "bad");
      } finally {
        communitySaveBtn.disabled = false;
      }
    });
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
      ? '<span class="access-pill">' + S.escape(upgradeTierLabel(adminUserTier(user))) + "</span>" +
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
        '<td class="mono">' + S.formatCount(user.invites) + "</td>" +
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
      renderGrantAccounts();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      usersRowsEl.innerHTML = '<tr><td colspan="10" class="muted">Accounts unavailable.</td></tr>';
    }
  }

  function renderGrantAccounts() {
    if (!grantAccountsEl) return;
    grantAccountsEl.innerHTML = (state.users || [])
      .map(function (user) {
        const planLabel = upgradeTierLabel(adminUserTier(user));
        const label = user.handle + " · " + (planLabel === "Free" ? "free" : planLabel);
        return '<option value="' + S.escape(user.email) + '">' + S.escape(label) + "</option>" +
          '<option value="' + S.escape(user.handle) + '">' + S.escape(user.email) + "</option>";
      })
      .join("");
  }

  async function updateUser(id, body) {
    try {
      await adminApi("/api/admin/users/" + encodeURIComponent(id), {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      S.toast("Account updated.", "ok");
      await loadUsers();
      if (state.subsLoaded) await loadSubscriptions();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not update the account.", "warn");
      await loadUsers();
    }
  }

  function openUserPlanDialog(user) {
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
        if (target) openUserPlanDialog(target);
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

  /* ----------------------------------------------------------------- plans */

  function renderPlans() {
    if (!plansEl) return;
    if (plansCountEl) {
      plansCountEl.textContent = state.plans.length + " " + S.plural(state.plans.length, "plan");
    }
    if (!state.plans.length) {
      plansEl.innerHTML = '<p class="muted">No plans in the catalogue. Apply the plans migration to seed Pro.</p>';
      updateTabCounts();
      return;
    }
    plansEl.innerHTML = state.plans
      .map(function (plan) {
        const price = S.planPrice(plan);
        const features = (plan.features || []).map(function (feature) {
          return "<li>" + S.icon("check") + S.escape(feature) + "</li>";
        }).join("");
        return (
          '<article class="plan-admin-card' + (plan.isActive ? "" : " is-hidden") + '">' +
            '<div class="plan-admin-top">' +
              "<div>" +
                '<span class="eyebrow">' + S.escape(plan.slug) + "</span>" +
                "<h3>" + S.escape(plan.name) + "</h3>" +
              "</div>" +
              '<span class="admin-status ' + (plan.isActive ? "is-live" : "is-draft") + '">' +
                (plan.isActive ? "Live" : "Hidden") + "</span>" +
            "</div>" +
            '<p class="plan-admin-tagline">' +
              S.escape(plan.tagline || "No tagline set.") +
            "</p>" +
            '<div class="plan-admin-price"><strong>' + S.escape(price.price) + "</strong>" +
              "<span>" + S.escape(price.period) + " · " + S.escape(price.pkr) +
              " · " + plan.periodDays + "-day period</span></div>" +
            '<div class="plan-admin-pay">' +
              "<span>Till <strong>" + S.escape(plan.paymentTill || "not set") + "</strong></span>" +
              "<span>" + (plan.paymentQr ? "QR attached" : "No QR") + "</span>" +
            "</div>" +
            '<ul class="plan-admin-features">' + (features || "<li class=\"muted\">No benefits listed.</li>") + "</ul>" +
            '<div class="plan-admin-foot">' +
              '<span class="mono">' + S.escape(plan.slug) + "</span>" +
              '<button class="btn btn-sm" type="button" data-plan-edit="' + S.escape(plan.slug) + '">Edit plan</button>' +
            "</div>" +
          "</article>"
        );
      })
      .join("");
    updateTabCounts();
    renderOverview();
  }

  async function loadPlans() {
    if (!plansEl) return;
    try {
      const data = await adminApi("/api/admin/plans");
      state.plans = data.items || [];
      state.plansLoaded = true;
      S.state.plans = state.plans;
      renderPlans();
    } catch (err) {
      if (authExpired(err)) return;
      plansEl.innerHTML = '<p class="muted">Plans unavailable. ' + S.escape(err.message || "") + "</p>";
    }
  }

  function planBySlug(slug) {
    return state.plans.filter(function (plan) { return plan.slug === slug; })[0];
  }

  function openPlanDialog(plan) {
    if (!plan) return;
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card is-wide" role="dialog" aria-modal="true" aria-labelledby="plan-edit-title" novalidate>' +
        '<span class="eyebrow">Plan · ' + S.escape(plan.slug) + "</span>" +
        '<h3 id="plan-edit-title">' + S.escape(plan.name) + "</h3>" +
        '<div class="modal-form">' +
          '<div class="field-row">' +
            inputField("name", "Name", plan.name, 'maxlength="80"') +
            inputField("pricePkr", "Price (PKR)", plan.pricePkr, 'type="number" min="0" max="10000000" step="50"') +
            inputField("priceUsd", "Price (USD)", plan.priceUsd, 'type="number" min="0" max="1000000" step="1"') +
          "</div>" +
          inputField("tagline", "Tagline", plan.tagline, 'maxlength="240" placeholder="Short line under the plan name"') +
          '<div class="field-row">' +
            inputField("periodDays", "Billing period (days)", plan.periodDays, 'type="number" min="1" max="365" step="1"') +
            checkField("isActive", "Show in the public catalogue", plan.isActive) +
          "</div>" +
          '<div class="field-group-title" style="margin-top:2px">Manual payment</div>' +
          '<div class="field-row">' +
            inputField("paymentTill", "Till / account ID", plan.paymentTill,
              'maxlength="32" placeholder="860008826" spellcheck="false"') +
            inputField("paymentQr", "Payment QR image", plan.paymentQr,
              'maxlength="2048" placeholder="assets/img/payment-qr.webp or https://…" spellcheck="false"') +
          "</div>" +
          '<label class="field"><span class="field-label">Payment instructions</span>' +
            '<textarea name="paymentNote" rows="3" maxlength="500">' +
              S.escape(plan.paymentNote || "") +
            "</textarea></label>" +
          '<p class="form-hint">Shown on the upgrade page beside the QR and till. Tell the operator ' +
            "how to pay and that a receipt screenshot is required.</p>" +
          '<label class="field"><span class="field-label">Benefits <span class="field-opt">one per line</span></span>' +
            '<textarea name="features" rows="5" maxlength="2000">' +
              S.escape((plan.features || []).join("\n")) +
            "</textarea></label>" +
          '<p class="form-hint">Up to 12 benefits, 160 characters each. These lines appear on the account card, lab gates and upgrade page.</p>' +
        "</div>" +
        '<div class="form-msg" data-plan-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-plan-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-plan-save>Save plan</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = form.querySelector("[data-plan-msg]");
    const saveBtn = form.querySelector("[data-plan-save]");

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

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const features = fieldValue(form, "features")
        .split("\n")
        .map(function (line) { return line.trim(); })
        .filter(Boolean);
      const payload = {
        name: fieldValue(form, "name").trim(),
        tagline: fieldValue(form, "tagline").trim(),
        pricePkr: parseInt(fieldValue(form, "pricePkr"), 10),
        priceUsd: parseInt(fieldValue(form, "priceUsd"), 10),
        periodDays: parseInt(fieldValue(form, "periodDays"), 10),
        paymentTill: fieldValue(form, "paymentTill").trim(),
        paymentQr: fieldValue(form, "paymentQr").trim(),
        paymentNote: fieldValue(form, "paymentNote").trim(),
        features: features,
        isActive: isChecked(form, "isActive"),
      };
      if (!payload.name) {
        setMsg(msg, "Give the plan a name.", "bad");
        return;
      }
      if (!isFinite(payload.pricePkr) || payload.pricePkr < 0) {
        setMsg(msg, "Enter a price of 0 PKR or more.", "bad");
        return;
      }
      if (!isFinite(payload.priceUsd) || payload.priceUsd < 0) {
        setMsg(msg, "Enter a price of 0 USD or more.", "bad");
        return;
      }
      if (!isFinite(payload.periodDays) || payload.periodDays < 1 || payload.periodDays > 365) {
        setMsg(msg, "The billing period must be between 1 and 365 days.", "bad");
        return;
      }
      if (features.length > 12) {
        setMsg(msg, "List at most 12 benefits.", "bad");
        return;
      }
      if (features.some(function (line) { return line.length > 160; })) {
        setMsg(msg, "Each benefit must be 160 characters or fewer.", "bad");
        return;
      }
      if (payload.paymentQr && !/^(https?:\/\/|\/[^\/])/.test(payload.paymentQr)) {
        setMsg(msg, "The QR must be an http(s) URL or a site path starting with /.", "bad");
        return;
      }

      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        await adminApi("/api/admin/plans/" + encodeURIComponent(plan.slug), {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        close();
        S.toast("Plan updated — upgrade CTAs now quote the new price.", "ok");
        await loadPlans();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message, "bad");
      }
    });

    const nameInput = form.querySelector('input[name="name"]');
    if (nameInput) nameInput.focus();
  }

  if (plansEl) {
    plansEl.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-plan-edit]");
      if (!btn) return;
      const plan = planBySlug(btn.getAttribute("data-plan-edit"));
      if (plan) openPlanDialog(plan);
    });
  }

  /* --------------------------------------------------------- subscriptions */

  function daysLeft(value) {
    if (!value) return null;
    const time = new Date(value).getTime();
    if (isNaN(time)) return null;
    return Math.ceil((time - Date.now()) / 86400000);
  }

  function renderSubs() {
    if (!subsStatsEl || !subsRowsEl) return;
    const stats = state.subsStats || {};
    subsStatsEl.innerHTML = [
      ["Active subscriptions", stats.active || 0],
      ["Expiring in 7 days", stats.expiring || 0],
      ["Expired", stats.expired || 0],
      ["Accounts on file", state.users.length],
    ]
      .map(function (row) {
        return '<div class="admin-stat"><strong>' + S.formatCount(row[1]) +
          "</strong><span>" + S.escape(row[0]) + "</span></div>";
      })
      .join("");

    if (subsCountEl) {
      subsCountEl.textContent = (stats.active || 0) + " active · " + state.subs.length + " total";
    }

    if (!state.subs.length) {
      subsRowsEl.innerHTML =
        '<tr><td colspan="7" class="muted">No paid subscriptions yet. Grant access above after payment is confirmed.</td></tr>';
      return;
    }

    subsRowsEl.innerHTML = state.subs
      .map(function (user) {
        const left = daysLeft(user.planExpiresAt);
        const active = user.plan === "premium" && (left === null || left > 0);
        const status = active
          ? '<span class="admin-status is-live">Active</span>'
          : '<span class="admin-status is-draft">Expired</span>';
        const expires = user.planExpiresAt ? S.shortDate(user.planExpiresAt) : "No expiry";
        const days = left === null ? "—" : active ? left + " days" : "0 days";
        return (
          "<tr>" +
            '<td><div class="admin-user-cell">' + S.avatar(user, "sm") +
              '<div><span class="admin-name">' + S.escape(user.email) + "</span>" +
              '<span class="admin-sub">' + S.escape(user.handle) + " · " +
                S.escape(upgradeTierLabel(adminUserTier(user))) + "</span></div></div></td>" +
            "<td>" + status + "</td>" +
            '<td class="admin-sub">' + S.escape(expires) + "</td>" +
            '<td class="mono hide-sm' + (active && left !== null && left <= 7 ? " text-red" : "") + '">' +
              S.escape(days) + "</td>" +
            '<td class="mono hide-sm">' + S.formatCount(user.sessions) + "</td>" +
            '<td class="admin-sub hide-sm">' +
              (user.lastLoginAt ? S.escape(S.timeAgo(user.lastLoginAt)) : "never") + "</td>" +
            '<td><div class="admin-row-actions">' +
              '<button class="btn btn-sm" type="button" data-sub-extend data-id="' + S.escape(user.id) + '">+1 month</button>' +
              '<button class="btn btn-sm btn-danger" type="button" data-sub-revoke data-id="' + S.escape(user.id) + '">Revoke</button>' +
            "</div></td>" +
          "</tr>"
        );
      })
      .join("");
  }

  async function loadSubscriptions() {
    if (!subsRowsEl) return;
    try {
      const data = await adminApi("/api/admin/subscriptions");
      state.subs = data.items || [];
      state.subsStats = data.stats || {};
      state.subsLoaded = true;
      renderSubs();
      updateTabCounts();
      renderOverview();
    } catch (err) {
      if (authExpired(err)) return;
      subsRowsEl.innerHTML = '<tr><td colspan="7" class="muted">Subscriptions unavailable. ' +
        S.escape(err.message || "") + "</td></tr>";
    }
  }

  async function grantSubscription(userId, months, tier) {
    const target = state.users.filter(function (u) { return u.id === userId; })[0];
    const label = target ? target.handle : "Account";
    const planTier = tier || "pro";
    try {
      await adminApi("/api/admin/subscriptions", {
        method: "POST",
        body: JSON.stringify({ userId: userId, months: months, tier: planTier }),
      });
      S.toast(label + " granted " + months + " " + S.plural(months, "month") + " of " +
        upgradeTierLabel(planTier) + ".", "ok");
      await loadSubscriptions();
      await loadUsers();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not grant access.", "warn");
    }
  }

  async function revokeSubscription(user) {
    const ok = await confirmDialog({
      title: "Revoke subscription access?",
      body:
        "<strong>" + S.escape(user.handle) + "</strong> returns to the free plan immediately. " +
        "Their sessions stay signed in; paid labs lock on the next request.",
      confirm: "Revoke access",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/subscriptions/" + encodeURIComponent(user.id), { method: "DELETE" });
      S.toast("Subscription access revoked.", "ok");
      await loadSubscriptions();
      await loadUsers();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not revoke access.", "warn");
    }
  }

  if (subsRowsEl) {
    subsRowsEl.addEventListener("click", function (event) {
      const extend = event.target.closest("[data-sub-extend]");
      if (extend) {
        const id = extend.getAttribute("data-id");
        const target = state.subs.filter(function (u) { return u.id === id; })[0];
        const tier = target ? adminUserTier(target) : "pro";
        grantSubscription(id, 1, tier === "free" ? "pro" : tier);
        return;
      }
      const revoke = event.target.closest("[data-sub-revoke]");
      if (revoke) {
        const user = state.subs.filter(function (u) { return u.id === revoke.getAttribute("data-id"); })[0];
        if (user) revokeSubscription(user);
      }
    });
  }

  if (grantForm) {
    grantForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      const account = fieldValue(grantForm, "account").trim().toLowerCase();
      const months = parseInt(fieldValue(grantForm, "months"), 10) || 1;
      const tier = fieldValue(grantForm, "tier") || "pro";
      if (!account) {
        S.toast("Enter the account email or handle.", "warn");
        return;
      }
      const target = state.users.filter(function (user) {
        return String(user.email || "").toLowerCase() === account ||
          String(user.handle || "").toLowerCase() === account;
      })[0];
      if (!target) {
        S.toast("No account matches that email or handle.", "warn");
        return;
      }
      if (grantSubmit) grantSubmit.disabled = true;
      try {
        await grantSubscription(target.id, months, tier);
        grantForm.reset();
      } finally {
        if (grantSubmit) grantSubmit.disabled = false;
      }
    });
  }

  /* ------------------------------------------------------- certification exams */

  function examById(id) {
    return state.exams.filter(function (exam) { return exam.id === id; })[0] || null;
  }

  function examEnrollmentById(id) {
    return state.examEnrollments.filter(function (en) { return en.id === id; })[0] || null;
  }

  function examMachineById(en, machineId) {
    return ((en && en.machines) || []).filter(function (machine) { return machine.id === machineId; })[0] || null;
  }

  function examDurationLabel(minutes) {
    const total = Math.max(0, Number(minutes) || 0);
    if (total < 60) return total + " min";
    const hours = Math.floor(total / 60);
    const rest = total % 60;
    return rest ? hours + "h " + rest + "m" : hours + "h";
  }

  function examBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(/\.0$/, "") + " KB";
    return (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "") + " MB";
  }

  function examStatusMeta(status) {
    const map = {
      pending: { label: "Pending review", admin: "is-draft" },
      approved: { label: "In progress", admin: "is-live" },
      completed: { label: "Completed", admin: "is-live" },
      rejected: { label: "Rejected", admin: "is-muted" },
      expired: { label: "Expired", admin: "is-muted" },
    };
    return map[status] || { label: status || "Unknown", admin: "is-muted" };
  }

  function examSessionState(session) {
    if (!session) return { key: "idle", label: "Not started" };
    const status = String(session.status || "");
    const map = {
      running: "Running",
      starting: "Provisioning",
      queued: "Queued",
      failed: "Failed",
      expired: "Expired",
      stopped: "Stopped",
    };
    if (map[status]) return { key: status, label: map[status] };
    return { key: "idle", label: status || "Not started" };
  }

  let examTestPoll = 0;

  function examTestTarget(machine, session) {
    if (!session || session.status !== "running" || !session.internalIp) return "";
    const port = machine.labSlug === "sceh-medium-web" ? "" : 8080;
    return "http://" + session.internalIp + (port ? ":" + port : "") + "/";
  }

  function syncExamTestPoll() {
    let pending = false;
    (state.exams || []).forEach(function (exam) {
      (exam.machines || []).forEach(function (machine) {
        const ts = machine.testSession;
        if (ts && (ts.status === "queued" || ts.status === "starting")) pending = true;
      });
    });
    if (pending && !examTestPoll) {
      examTestPoll = window.setInterval(refreshExamTests, 3000);
    } else if (!pending && examTestPoll) {
      window.clearInterval(examTestPoll);
      examTestPoll = 0;
    }
  }

  async function refreshExamTests() {
    try {
      const data = await adminApi("/api/admin/exams");
      const fresh = {};
      ((data && data.items) || []).forEach(function (exam) { fresh[exam.id] = exam; });
      (state.exams || []).forEach(function (exam) {
        const updated = fresh[exam.id];
        if (!updated) return;
        (exam.machines || []).forEach(function (machine) {
          const match = (updated.machines || []).find(function (m) { return m.id === machine.id; });
          if (match) machine.testSession = match.testSession || null;
        });
      });
      renderExamMachines();
      syncExamTestPoll();
    } catch (err) {
      if (err && err.status === 401 && examTestPoll) {
        window.clearInterval(examTestPoll);
        examTestPoll = 0;
      }
    }
  }

  async function startExamMachineTest(examId, machineId, button) {
    if (button) {
      button.disabled = true;
      button.textContent = "Starting…";
    }
    try {
      const data = await adminApi("/api/admin/exams/" + encodeURIComponent(examId) +
        "/machines/" + encodeURIComponent(machineId) + "/start", { method: "POST" });
      S.toast((data && data.message) || "Test machine reserved. Provisioning started.", "ok");
      await loadExams();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not start the test machine.", "warn");
      if (button) {
        button.disabled = false;
        button.textContent = "Start test";
      }
    }
  }

  async function stopExamMachineTest(examId, machineId, title, button) {
    const ok = await confirmDialog({
      title: "Stop this test machine?",
      body: "The admin test machine <strong>" + S.escape(title || "machine") +
        "</strong> is destroyed immediately and its slot is released.",
      confirm: "Stop test machine",
    });
    if (!ok) return;
    if (button) {
      button.disabled = true;
      button.textContent = "Stopping…";
    }
    try {
      const data = await adminApi("/api/admin/exams/" + encodeURIComponent(examId) +
        "/machines/" + encodeURIComponent(machineId) + "/stop", { method: "POST" });
      S.toast((data && data.message) || "Test machine stopped.", "ok");
      await loadExams();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not stop the test machine.", "warn");
      if (button) {
        button.disabled = false;
        button.textContent = "Stop test";
      }
    }
  }

  async function downloadAdminVPNProfile(transport, button) {
    const original = button ? button.innerHTML : "";
    if (button) {
      button.disabled = true;
      button.textContent = "Preparing…";
    }
    try {
      const profile = await adminApi("/api/admin/vpn/profile");
      const config = transport === "tcp" ? profile.tcpConfig : profile.udpConfig;
      if (!config) throw new Error("The VPN hub did not return a " + transport.toUpperCase() + " profile.");
      const blob = new Blob([config], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "skeler-admin-vpn-" + transport + ".ovpn";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      S.toast(transport.toUpperCase() + " admin VPN profile downloaded.", "ok");
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not download the admin VPN profile.", "warn");
    } finally {
      if (button) {
        button.disabled = false;
        button.innerHTML = original;
        S.icons(button);
      }
    }
  }

  function copyExamTarget(target, button) {
    function done() {
      S.toast("Test target copied.", "ok");
      if (button) {
        const original = button.innerHTML;
        button.innerHTML = S.icon("check");
        window.setTimeout(function () {
          button.innerHTML = original;
          S.icons(button);
        }, 1400);
      }
    }
    S.copyText(target).then(done, function () {
      S.toast("Could not copy the target.", "warn");
    });
  }

  function renderAdminExams() {
    if (!examsListEl) return;
    const totalPending = state.exams.reduce(function (sum, exam) { return sum + (exam.pendingCount || 0); }, 0);
    if (examsCountEl) {
      examsCountEl.textContent = state.exams.length
        ? state.exams.length + " " + S.plural(state.exams.length, "exam") +
          (totalPending ? " · " + totalPending + " pending" : "")
        : "No exams";
    }
    if (!state.exams.length) {
      examsListEl.innerHTML = '<p class="admin-empty">No exams yet. Create the first one with "New exam".</p>';
      return;
    }
    examsListEl.innerHTML = state.exams.map(function (exam) {
      const machines = exam.machines || [];
      const machineCount = Number(exam.machineCount) || machines.length;
      const selected = exam.id === state.examSelectedId;
      const meta = [];
      if (exam.code) meta.push(exam.code);
      meta.push(
        exam.slug,
        "PKR " + S.formatCount(exam.pricePkr),
        examDurationLabel(exam.durationMinutes),
        machineCount + " " + S.plural(machineCount, "machine"),
        (exam.enrollmentCount || 0) + " " + S.plural(exam.enrollmentCount || 0, "enrollment")
      );
      if (exam.pendingCount) meta.push(exam.pendingCount + " pending");
      return (
        '<article class="path-admin-item' + (exam.isActive ? "" : " is-retired") + '">' +
          '<span class="path-admin-thumb">' + S.icon("flag") + "</span>" +
          '<div class="path-admin-copy">' +
            "<strong>" + S.escape(exam.title) + "</strong>" +
            '<span class="path-admin-meta">' + S.escape(meta.join(" · ")) + "</span>" +
            (exam.tagline ? '<span class="path-admin-desc">' + S.escape(exam.tagline) + "</span>" : "") +
          "</div>" +
          '<div class="path-admin-actions">' +
            '<span class="admin-status ' + (exam.isActive ? "is-live" : "is-muted") + '">' +
              (exam.isActive ? "Open" : "Closed") + "</span>" +
            '<button class="btn btn-sm' + (selected ? " btn-primary" : "") + '" type="button" data-exam-select data-id="' +
              S.escape(exam.id) + '"' + (selected ? " disabled" : "") + ">Machines</button>" +
            '<button class="btn btn-sm" type="button" data-exam-edit data-id="' + S.escape(exam.id) + '">Edit</button>' +
            '<button class="btn btn-sm btn-danger" type="button" data-exam-delete data-id="' +
              S.escape(exam.id) + '">Delete</button>' +
          "</div>" +
        "</article>"
      );
    }).join("");
  }

  function renderExamMachines() {
    if (!examMachinesEl) return;
    const exam = examById(state.examSelectedId);
    if (!exam) {
      if (examMachinesTitleEl) examMachinesTitleEl.textContent = "Exam machines";
      if (examMachinesCountEl) examMachinesCountEl.textContent = "—";
      examMachinesEl.innerHTML =
        '<p class="muted exam-admin-machines-empty">Select an exam above to manage its machines.</p>';
      syncExamTestPoll();
      return;
    }
    const machines = (exam.machines || []).slice().sort(function (a, b) {
      return (a.position || 0) - (b.position || 0);
    });
    const locked = (exam.enrollmentCount || 0) > 0;
    if (examMachinesTitleEl) examMachinesTitleEl.textContent = "Machines · " + exam.title;
    if (examMachinesCountEl) {
      examMachinesCountEl.textContent = machines.length
        ? machines.length + " " + S.plural(machines.length, "machine") + (locked ? " · locked" : "")
        : "No machines";
    }

    let list = "";
    if (machines.length) {
      const vpnBar =
        '<div class="exam-admin-test-vpn">' +
          '<span class="exam-admin-machine-test-label">' + S.icon("shield") + "Admin VPN</span>" +
          '<span class="exam-admin-machine-test-meta">Profiles for reaching test targets over the hub</span>' +
          '<span class="exam-admin-test-vpn-actions">' +
            '<button class="btn btn-sm" type="button" data-admin-vpn="udp">' + S.icon("download") + "UDP profile</button>" +
            '<button class="btn btn-sm" type="button" data-admin-vpn="tcp">' + S.icon("download") + "TCP profile</button>" +
          "</span>" +
        "</div>";
      list = vpnBar + '<div class="exam-admin-machine-list">' + machines.map(function (machine, index) {
        const labLine = machine.labSlug +
          (machine.labTitle && machine.title ? " · " + machine.labTitle : "") +
          " · pos " + (machine.position || 0);
        const testSession = machine.testSession || null;
        const testInfo = examSessionState(testSession);
        const testStatus = String((testSession && testSession.status) || "");
        const testLive = testStatus === "queued" || testStatus === "starting" || testStatus === "running";
        const machineTitle = machine.title || machine.labTitle || machine.labSlug || "machine";
        let testHtml =
          '<div class="exam-admin-machine-test">' +
            '<span class="exam-admin-machine-test-label">Test lane</span>' +
            '<span class="exam-machine-status is-' + S.escape(testInfo.key) + '">' + S.escape(testInfo.label) + "</span>";
        if (testLive) {
          testHtml +=
            '<button class="btn btn-sm btn-danger" type="button" data-exam-test-stop data-exam-id="' +
              S.escape(exam.id) + '" data-machine="' + S.escape(machine.id) + '" data-title="' +
              S.escape(machineTitle) + '">' + S.icon("x") + "Stop test</button>";
        } else {
          testHtml +=
            '<button class="btn btn-sm" type="button" data-exam-test-start data-exam-id="' +
              S.escape(exam.id) + '" data-machine="' + S.escape(machine.id) + '">' +
              S.icon("server") + "Start test</button>";
        }
        if (testSession && testStatus === "running") {
          const targetUrl = examTestTarget(machine, testSession);
          if (targetUrl) {
            const display = targetUrl.replace(/^http:\/\//, "").replace(/\/$/, "");
            testHtml +=
              '<span class="exam-admin-test-target">' +
                "<code>" + S.escape(display) + "</code>" +
                '<button class="btn btn-sm" type="button" data-exam-copy-target="' + S.escape(targetUrl) +
                  '" aria-label="Copy test target ' + S.escape(display) + '">' + S.icon("copy") + "Copy</button>" +
                '<a class="btn btn-sm" href="' + S.escape(targetUrl) + '" target="_blank" rel="noopener noreferrer">' +
                  S.icon("external") + "Open</a>" +
              "</span>";
          }
        }
        if (testLive && testSession.expiresAt) {
          testHtml += '<span class="exam-admin-machine-test-meta">expires ' +
            S.escape(S.shortDateTime(testSession.expiresAt)) + "</span>";
        }
        testHtml += "</div>";
        return (
          '<div class="exam-admin-machine">' +
            '<span class="exam-admin-machine-n">M' + (index + 1) + "</span>" +
            '<div class="exam-admin-machine-copy">' +
              "<strong>" + S.escape(machine.title || machine.labTitle || machine.labSlug) + "</strong>" +
              '<span class="exam-admin-machine-meta">' + S.escape(labLine) + "</span>" +
              (machine.description
                ? '<p class="exam-admin-machine-desc">' + S.escape(machine.description) + "</p>"
                : "") +
            "</div>" +
            (locked
              ? ""
              : '<button class="btn btn-sm btn-danger" type="button" data-exam-machine-remove data-exam-id="' +
                  S.escape(exam.id) + '" data-machine="' + S.escape(machine.id) + '">Remove</button>') +
            testHtml +
          "</div>"
        );
      }).join("") + "</div>";
    } else {
      list = '<p class="muted exam-admin-machines-empty" style="margin-bottom:12px">' +
        "This exam has no machines yet. Add at least one before approving enrollments.</p>";
    }

    let form = "";
    if (locked) {
      form = '<p class="exam-admin-lock">Machines are locked because ' +
        S.escape(String(exam.enrollmentCount || 0)) +
        ((exam.enrollmentCount || 0) === 1 ? " candidate has" : " candidates have") +
        " already enrolled. Create a new exam for a changed machine list.</p>";
    } else if (!state.examLabs.length) {
      form = '<p class="muted exam-admin-machines-empty">No runnable labs are available to attach.</p>';
    } else {
      const options = state.examLabs.map(function (lab) {
        return '<option value="' + S.escape(lab.slug) + '">' +
          S.escape(lab.title || lab.slug) + " (" + S.escape(lab.slug) + ")</option>";
      }).join("");
      form =
        '<form class="exam-admin-machine-add" data-exam-machine-form data-exam-id="' + S.escape(exam.id) + '" novalidate>' +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Runnable lab</span>' +
              '<select name="labSlug">' + options + "</select></label>" +
            '<label class="field"><span class="field-label">Machine title <span class="field-opt">optional</span></span>' +
              '<input type="text" name="title" maxlength="120" placeholder="Defaults to the lab title" autocomplete="off"></label>' +
          "</div>" +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Description <span class="field-opt">optional</span></span>' +
              '<input type="text" name="description" maxlength="1000" placeholder="What the candidate should find on this machine" autocomplete="off"></label>' +
            '<label class="field"><span class="field-label">Position</span>' +
              '<input type="number" name="position" min="0" max="1000" step="1" value="' + S.escape(String(machines.length)) + '"></label>' +
          "</div>" +
          '<div class="exam-admin-machine-foot">' +
            '<p class="form-msg" data-exam-machine-msg role="status"></p>' +
            '<button class="btn btn-primary btn-sm" type="submit">' + S.icon("server") + "Add machine</button>" +
          "</div>" +
        "</form>";
    }

    examMachinesEl.innerHTML = list + form;
    S.icons(examMachinesEl);
    syncExamTestPoll();
  }

  function populateExamFilter() {
    if (!examFilterEl) return;
    const current = examFilterEl.value;
    const options = ['<option value="">All exams</option>'];
    state.exams.forEach(function (exam) {
      options.push('<option value="' + S.escape(exam.id) + '">' + S.escape(exam.title) + "</option>");
    });
    examFilterEl.innerHTML = options.join("");
    const stillThere = state.exams.some(function (exam) { return exam.id === current; });
    examFilterEl.value = stillThere ? current : "";
  }

  function examVoucherRow(voucher) {
    const stateInfo = voucherState(voucher);
    const limit = Math.max(voucher.maxRedemptions, 1);
    const redeemed = Number(voucher.redeemed) || 0;
    const percent = Math.min(100, Math.round((redeemed / limit) * 100));
    const meta = [
      S.escape(voucher.examTitle || voucher.examSlug || "Exam"),
      S.escape(redeemed + " / " + voucher.maxRedemptions + " redeemed"),
      voucher.expiresAt ? "Expires " + S.escape(S.shortDate(voucher.expiresAt)) : "No expiry",
    ];
    if (voucher.label) meta.splice(1, 0, S.escape(voucher.label));
    return (
      '<article class="voucher-item is-' + stateInfo.key + '">' +
        '<div class="voucher-main">' +
          '<div class="voucher-code">' +
            "<code>" + S.escape(voucher.code) + "</code>" +
            '<button class="icon-btn" type="button" data-exam-voucher-copy="' + S.escape(voucher.code) +
              '" aria-label="Copy code">' + S.icon("copy") + "</button>" +
          "</div>" +
          '<div class="voucher-meta">' +
            meta.map(function (item) { return "<span>" + item + "</span>"; }).join("") +
          "</div>" +
          '<div class="voucher-bar" aria-hidden="true"><span style="width:' + percent + '%"></span></div>' +
        "</div>" +
        '<div class="voucher-actions">' +
          '<span class="admin-status ' + (stateInfo.key === "live" ? "is-live" : "is-muted") + '">' +
            S.escape(stateInfo.label) + "</span>" +
          '<button class="btn btn-sm" type="button" data-exam-voucher-toggle data-id="' +
            S.escape(voucher.id) + '" data-active="' + (voucher.isActive ? "false" : "true") + '">' +
            (voucher.isActive ? "Pause" : "Resume") + "</button>" +
          '<button class="btn btn-sm btn-danger" type="button" data-exam-voucher-delete data-id="' +
            S.escape(voucher.id) + '">Delete</button>' +
        "</div>" +
      "</article>"
    );
  }

  function renderExamVouchers() {
    if (!examVouchersEl) return;
    const redemptions = state.examVouchers.reduce(function (sum, v) { return sum + (Number(v.redeemed) || 0); }, 0);
    if (examVouchersCountEl) {
      examVouchersCountEl.textContent = state.examVouchers.length
        ? state.examVouchers.length + " " + S.plural(state.examVouchers.length, "code") + " · " +
          redemptions + " redeemed"
        : "No codes";
    }
    if (!state.examVouchers.length) {
      examVouchersEl.innerHTML = '<p class="muted">No exam vouchers yet. Issue a code for a candidate who paid offline or should start immediately.</p>';
      return;
    }
    examVouchersEl.innerHTML = state.examVouchers.map(examVoucherRow).join("");
  }

  function examVoucherById(id) {
    return state.examVouchers.filter(function (v) { return v.id === id; })[0] || null;
  }

  function examVoucherCreatedDialog(voucher) {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    const limit = Math.max(voucher.maxRedemptions, 1);
    scrim.innerHTML =
      '<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="exam-voucher-created-title">' +
        '<span class="eyebrow">Exam voucher created</span>' +
        '<h3 id="exam-voucher-created-title">' + S.escape(voucher.code) + "</h3>" +
        "<p>" + S.escape(voucher.examTitle || voucher.examSlug || "Exam") + " · " +
          voucher.maxRedemptions + " " + S.plural(voucher.maxRedemptions, "redemption") + " · " +
          (voucher.expiresAt ? "expires " + S.escape(S.shortDate(voucher.expiresAt)) : "no expiry") + "</p>" +
        '<div class="voucher-created-code"><code>' + S.escape(voucher.code) + "</code>" +
          '<button class="btn btn-sm" type="button" data-exam-voucher-copy="' + S.escape(voucher.code) +
            '">' + S.icon("copy") + "Copy</button></div>" +
        '<p class="form-hint">Share the code with the candidate. Redeeming it in the exam portal creates an ' +
          "approved attempt; the candidate starts the exam clock and machines themselves when ready.</p>" +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-primary" data-exam-voucher-done>Done</button>' +
        "</div>" +
      "</div>";
    document.body.appendChild(scrim);

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-exam-voucher-done]")) {
        close();
        return;
      }
      const copy = event.target.closest("[data-exam-voucher-copy]");
      if (copy) copyCode(copy.getAttribute("data-exam-voucher-copy"), copy);
    });
  }

  function openExamVoucherDialog() {
    if (!state.exams.length) {
      S.toast("Create an exam before issuing exam voucher codes.", "warn");
      return;
    }
    const options = state.exams.map(function (exam) {
      return '<option value="' + S.escape(exam.id) + '">' + S.escape(exam.title) +
        (exam.isActive ? "" : " (closed)") + "</option>";
    }).join("");
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="exam-voucher-dialog-title" novalidate>' +
        '<span class="eyebrow">Exam access code</span>' +
        '<h3 id="exam-voucher-dialog-title">Create an exam voucher</h3>' +
        '<div class="modal-form">' +
          '<label class="field"><span class="field-label">Exam</span>' +
            '<select name="examId">' + options + "</select></label>" +
          '<label class="field"><span class="field-label">Label <span class="field-opt">internal</span></span>' +
            '<input name="label" maxlength="80" placeholder="Offline payment — Ali" autocomplete="off"></label>' +
          '<div class="field-row">' +
            '<label class="field"><span class="field-label">Max redemptions</span>' +
              '<input name="maxRedemptions" type="number" min="1" max="500" step="1" value="1"></label>' +
            '<label class="field"><span class="field-label">Expires <span class="field-opt">optional</span></span>' +
              '<input name="expiresAt" type="date"></label>' +
          "</div>" +
          '<p class="form-hint">Redeeming the code creates an approved enrollment immediately. The clock ' +
            "and machines start only when the candidate starts the exam. Each account can redeem a code once.</p>" +
        "</div>" +
        '<div class="form-msg" data-exam-voucher-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-exam-voucher-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-primary" data-exam-voucher-save>Create voucher</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = scrim.querySelector("[data-exam-voucher-msg]");
    const saveBtn = scrim.querySelector("[data-exam-voucher-save]");

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-exam-voucher-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        examId: fieldValue(form, "examId"),
        label: fieldValue(form, "label").trim(),
        maxRedemptions: parseInt(fieldValue(form, "maxRedemptions"), 10) || 1,
        expiresAt: fieldValue(form, "expiresAt"),
      };
      if (!payload.examId) {
        setMsg(msg, "Choose an exam for this voucher code.", "bad");
        return;
      }
      if (payload.maxRedemptions < 1 || payload.maxRedemptions > 500) {
        setMsg(msg, "Max redemptions must be between 1 and 500.", "bad");
        return;
      }
      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        const voucher = await adminApi("/api/admin/exam-vouchers", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        close();
        S.toast("Exam voucher " + voucher.code + " created.", "ok");
        await loadExams();
        examVoucherCreatedDialog(voucher);
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, err.message || "Could not create the exam voucher.", "bad");
      }
    });

    const examSelect = form.querySelector('select[name="examId"]');
    if (examSelect) examSelect.focus();
  }

  async function toggleExamVoucher(voucher, active) {
    try {
      await adminApi("/api/admin/exam-vouchers/" + encodeURIComponent(voucher.id), {
        method: "PATCH",
        body: JSON.stringify({ isActive: active }),
      });
      S.toast(active ? "Exam voucher resumed." : "Exam voucher paused.", "ok");
      await loadExams();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not update the exam voucher.", "warn");
    }
  }

  async function deleteExamVoucher(voucher) {
    const ok = await confirmDialog({
      title: "Delete this exam voucher?",
      body:
        "<strong>" + S.escape(voucher.code) + "</strong> stops working immediately. " +
        "Candidates who already redeemed it keep their enrollment.",
      confirm: "Delete voucher",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/exam-vouchers/" + encodeURIComponent(voucher.id), { method: "DELETE" });
      S.toast("Exam voucher deleted.", "ok");
      await loadExams();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast(err.message || "Could not delete the exam voucher.", "warn");
    }
  }

  function fetchExamReceipt(id) {
    if (state.examReceipts[id]) return Promise.resolve(state.examReceipts[id]);
    const headers = new Headers();
    headers.set("X-Client-Id", S.clientId());
    const token = state.token || S.authToken();
    if (token) headers.set("Authorization", "Bearer " + token);
    return fetch(S.apiBase + "/api/admin/exam-enrollments/" + encodeURIComponent(id) + "/receipt", {
      headers: headers,
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Receipt unavailable.");
        return res.blob();
      })
      .then(function (blob) {
        const url = URL.createObjectURL(blob);
        state.examReceipts[id] = url;
        return url;
      });
  }

  function paintExamReceiptThumbs() {
    document.querySelectorAll("[data-exam-receipt-img]").forEach(function (host) {
      const id = host.getAttribute("data-exam-receipt-img");
      const en = examEnrollmentById(id);
      if (en && !en.hasReceipt) {
        host.classList.add("is-missing");
        host.innerHTML = S.icon("receipt");
        return;
      }
      fetchExamReceipt(id)
        .then(function (url) {
          host.innerHTML = '<img src="' + url + '" alt="" loading="lazy" decoding="async">';
        })
        .catch(function () {
          host.classList.add("is-missing");
          host.innerHTML = S.icon("receipt");
        });
    });
  }

  function openExamReceipt(en) {
    if (!en) return;
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<div class="modal-card is-wide" role="dialog" aria-modal="true" aria-labelledby="exam-receipt-title">' +
        '<div class="modal-head">' +
          '<div><div class="eyebrow">Exam receipt</div>' +
            '<h3 id="exam-receipt-title">' + S.escape(en.email || en.handle) + "</h3></div>" +
          '<button class="icon-btn" type="button" data-exam-receipt-close aria-label="Close">' + S.icon("x") + "</button>" +
        "</div>" +
        '<p class="modal-lead">' + S.escape(en.examTitle) + " · PKR " + S.escape(S.formatCount(en.amountPkr)) +
          " · " + S.escape(methodLabel(en.paymentMethod)) + "</p>" +
        '<div class="exam-receipt-full" data-exam-receipt-full><span class="muted">Loading receipt…</span></div>' +
      "</div>";
    document.body.appendChild(scrim);

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-exam-receipt-close]")) close();
    });

    const host = scrim.querySelector("[data-exam-receipt-full]");
    fetchExamReceipt(en.id)
      .then(function (url) {
        host.innerHTML = '<img src="' + url + '" alt="Payment receipt for ' +
          S.escape(en.email || en.handle) + '">';
      })
      .catch(function () {
        host.innerHTML = '<p class="form-msg show bad" style="margin:0">Receipt bytes are no longer available.</p>';
      });
  }

  function examEnrollCard(en) {
    const pending = en.status === "pending";
    const approved = en.status === "approved";
    const started = Boolean(en.startedAt);
    const meta = approved && !started
      ? { label: "Approved · not started", admin: "is-live" }
      : examStatusMeta(en.status);
    const sub = en.submission || null;
    const machines = en.machines || [];

    const isVoucher = en.paymentMethod === "voucher";
    const receiptBlock = isVoucher
      ? '<span class="exam-admin-receipt-readonly">Exam voucher redeemed · no receipt</span>'
      : en.hasReceipt
        ? '<button class="proof-thumb" type="button" data-exam-receipt-open data-id="' + S.escape(en.id) +
            '" aria-label="Open receipt for ' + S.escape(en.email || en.handle || "candidate") + '">' +
            '<span data-exam-receipt-img="' + S.escape(en.id) + '">' + S.icon("receipt") + "</span>" +
          "</button>"
        : '<span class="exam-admin-receipt-readonly">Receipt deleted after the 3-business-day window</span>';

    const receiptBits = [S.escape(methodLabel(en.paymentMethod))];
    if (en.paymentReference) {
      receiptBits.push((isVoucher ? "code " : "ref ") + "<code>" + S.escape(en.paymentReference) + "</code>");
    }
    if (en.hasReceipt && en.receiptUploadedAt) receiptBits.push("uploaded " + S.escape(S.timeAgo(en.receiptUploadedAt)));
    if (en.paymentNote) receiptBits.push("note: " + S.escape(en.paymentNote));
    if (en.reviewNote) receiptBits.push("review: " + S.escape(en.reviewNote));

    let machineBlock;
    if (machines.length) {
      machineBlock =
        '<ul class="exam-admin-machine-sessions">' +
          machines.map(function (machine, index) {
            const info = examSessionState(machine.session);
            const title = machine.title || machine.labTitle || machine.labSlug;
            const status = String((machine.session && machine.session.status) || "");
            const live = status === "queued" || status === "starting" || status === "running";
            const restartable = info.key === "idle" || info.key === "failed" ||
              info.key === "expired" || info.key === "stopped";
            let controls = "";
            if (live) {
              controls = '<button class="btn btn-sm btn-danger" type="button" data-exam-machine-stop data-id="' +
                S.escape(en.id) + '" data-machine="' + S.escape(machine.id) + '">Stop</button>';
            } else if (approved && started && restartable) {
              controls = '<button class="btn btn-sm" type="button" data-exam-machine-start data-id="' +
                S.escape(en.id) + '" data-machine="' + S.escape(machine.id) + '">Start</button>';
            }
            return (
              "<li>" +
                '<span class="exam-admin-machine-session-name"><strong>M' + (index + 1) + "</strong> " +
                  S.escape(title) + "</span>" +
                '<span class="exam-admin-machine-session-side">' +
                  '<span class="exam-machine-status is-' + S.escape(info.key) + '">' + S.escape(info.label) + "</span>" +
                  controls +
                "</span>" +
              "</li>"
            );
          }).join("") +
        "</ul>";
    } else {
      machineBlock = "<p>No machines configured on this exam.</p>";
    }

    let submissionBlock;
    if (sub) {
      const bits = [];
      bits.push(
        "<p>Flags: <strong>" + S.escape(String(sub.flagsMatched)) + " / " +
          S.escape(String(sub.flagsTotal)) + "</strong> matched" +
          (sub.flagsAccepted
            ? " · accepted"
            : sub.flagsSubmitted ? " · incomplete" : "") + "</p>"
      );
      if (sub.flagsSubmittedAt) {
        bits.push("<p>Last flag try " + S.escape(S.shortDateTime(sub.flagsSubmittedAt)) + "</p>");
      }
      if (sub.reportSubmittedAt) {
        const stateText = sub.reportAvailable
          ? "Available until " + S.escape(S.shortDateTime(sub.reportPurgeAfter))
          : sub.reportPurgedAt
            ? "Deleted " + S.escape(S.shortDate(sub.reportPurgedAt)) + " after the 7-day window"
            : "No longer retained";
        bits.push(
          "<p>Report <code>" + S.escape(sub.reportFilename || "exam-report") + "</code> · " +
            S.escape(examBytes(sub.reportSizeBytes)) + "<br>" + stateText + "</p>"
        );
      }
      submissionBlock = bits.join("");
    } else {
      submissionBlock = "<p>No flags or report submitted yet.</p>";
    }

    const dates = ["Enrolled " + S.escape(S.shortDateTime(en.createdAt))];
    if (en.startedAt) dates.push("Started " + S.escape(S.shortDateTime(en.startedAt)));
    if (en.expiresAt) dates.push("Deadline " + S.escape(S.shortDateTime(en.expiresAt)));
    if (en.completedAt) dates.push("Completed " + S.escape(S.shortDateTime(en.completedAt)));

    let actions = "";
    if (pending) {
      actions +=
        '<button class="btn btn-sm btn-primary" type="button" data-exam-approve data-id="' +
          S.escape(en.id) + '">Approve</button>' +
        '<button class="btn btn-sm btn-danger" type="button" data-exam-reject data-id="' +
          S.escape(en.id) + '">Reject</button>';
    } else if (approved && started) {
      actions +=
        '<button class="btn btn-sm" type="button" data-exam-approve data-id="' + S.escape(en.id) +
          '">Retry machines</button>';
    }
    if (sub && sub.reportSubmittedAt && sub.reportAvailable) {
      actions +=
        '<button class="btn btn-sm" type="button" data-exam-report-download data-id="' + S.escape(en.id) +
          '" data-filename="' + S.escape(sub.reportFilename || "exam-report") + '">' +
          S.icon("download") + "Report</button>";
    }

    return (
      '<article class="exam-admin-enroll' + (pending ? " is-pending" : "") + '">' +
        '<header class="exam-admin-enroll-head">' +
          '<div class="exam-admin-enroll-title">' +
            '<span class="eyebrow">' + S.escape(en.examTitle) + "</span>" +
            "<strong>" + S.escape(en.email || en.handle || "Candidate") + "</strong>" +
            '<span class="admin-sub">' + S.escape(en.handle || "") + " · " + S.escape(en.examSlug) + "</span>" +
          "</div>" +
          '<div class="exam-admin-enroll-side">' +
            '<span class="admin-status ' + meta.admin + '">' + S.escape(meta.label) + "</span>" +
            '<span class="exam-admin-amount">' + S.escape(isVoucher ? "Voucher" : "PKR " + S.formatCount(en.amountPkr)) + "</span>" +
          "</div>" +
        "</header>" +
        '<div class="exam-admin-enroll-grid">' +
          '<div class="exam-admin-receipt">' + receiptBlock +
            '<span class="exam-admin-receipt-note">' + receiptBits.join("<br>") + "</span>" +
          "</div>" +
          '<div class="exam-admin-block">' +
            '<span class="exam-admin-block-title">Machines</span>' + machineBlock +
          "</div>" +
          '<div class="exam-admin-block">' +
            '<span class="exam-admin-block-title">Submission</span>' + submissionBlock +
          "</div>" +
        "</div>" +
        '<footer class="exam-admin-enroll-foot">' +
          '<span class="exam-admin-enroll-dates">' + dates.join(" · ") + "</span>" +
          '<div class="admin-row-actions">' + actions + "</div>" +
        "</footer>" +
      "</article>"
    );
  }

  function renderExamQueue() {
    if (!examEnrollmentsEl) return;
    const items = state.examEnrollments;
    if (examEnrollCountEl) {
      const pending = items.filter(function (en) { return en.status === "pending"; }).length;
      examEnrollCountEl.textContent = items.length
        ? items.length + " " + S.plural(items.length, "enrollment") + (pending ? " · " + pending + " pending" : "")
        : "No enrollments";
    }
    if (!items.length) {
      examEnrollmentsEl.innerHTML = '<p class="muted exam-admin-queue-empty">No enrollments match these filters.</p>';
      return;
    }
    examEnrollmentsEl.innerHTML = items.map(examEnrollCard).join("");
    S.icons(examEnrollmentsEl);
    paintExamReceiptThumbs();
  }

  async function loadExamQueue() {
    if (!examEnrollmentsEl) return;
    const params = [];
    const examId = examFilterEl ? examFilterEl.value : "";
    const status = examStatusFilterEl ? examStatusFilterEl.value : "";
    if (examId) params.push("exam=" + encodeURIComponent(examId));
    if (status) params.push("status=" + encodeURIComponent(status));
    const query = params.length ? "?" + params.join("&") : "";
    try {
      const data = await adminApi("/api/admin/exam-enrollments" + query);
      state.examEnrollments = data.items || [];
      const keep = {};
      state.examEnrollments.forEach(function (en) { keep[en.id] = true; });
      Object.keys(state.examReceipts).forEach(function (id) {
        if (keep[id]) return;
        try {
          URL.revokeObjectURL(state.examReceipts[id]);
        } catch (err) {
          /* ignore */
        }
        delete state.examReceipts[id];
      });
      renderExamQueue();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      if (examEnrollCountEl) examEnrollCountEl.textContent = "Unavailable";
      examEnrollmentsEl.innerHTML = '<p class="admin-empty">Could not load exam enrollments. ' +
        S.escape((err && err.message) || "") + "</p>";
    }
  }

  async function loadExams() {
    try {
      const results = await Promise.all([
        adminApi("/api/admin/exams"),
        adminApi("/api/admin/exam-labs"),
        adminApi("/api/admin/exam-paths").catch(function () { return { items: [] }; }),
        adminApi("/api/admin/exam-vouchers").catch(function () { return { items: [] }; }),
      ]);
      state.exams = results[0].items || [];
      state.examLabs = results[1].items || [];
      state.examPaths = results[2].items || [];
      state.examVouchers = results[3].items || [];
      state.examLabsLoaded = true;
      state.examLoaded = true;
      if (!examById(state.examSelectedId)) {
        state.examSelectedId = state.exams.length ? state.exams[0].id : "";
      }
      renderAdminExams();
      renderExamMachines();
      renderExamVouchers();
      populateExamFilter();
      await loadExamQueue();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      if (examsCountEl) examsCountEl.textContent = "Unavailable";
      if (examsListEl) {
        examsListEl.innerHTML = '<p class="admin-empty">Could not load exams. ' +
          S.escape((err && err.message) || "") + "</p>";
      }
      if (examEnrollmentsEl) {
        examEnrollmentsEl.innerHTML = '<p class="admin-empty">Could not load exam enrollments.</p>';
      }
      if (examVouchersEl) {
        examVouchersEl.innerHTML = '<p class="muted">Could not load exam vouchers.</p>';
      }
    }
  }

  function populateExamPathSelect(selected) {
    const select = examFormEl ? examFormEl.querySelector('[name="prerequisitePath"]') : null;
    if (!select) return;
    const options = ['<option value="">No prerequisite — open to every candidate</option>'];
    (state.examPaths || []).forEach(function (path) {
      const count = Number(path.labCount) || 0;
      options.push('<option value="' + S.escape(path.slug) + '">' + S.escape(path.title || path.slug) +
        " (" + count + " " + S.plural(count, "lab") + ")</option>");
    });
    if (selected && !(state.examPaths || []).some(function (path) { return path.slug === selected; })) {
      options.push('<option value="' + S.escape(selected) + '">' + S.escape(selected) + " (path missing)</option>");
    }
    select.innerHTML = options.join("");
    select.value = selected || "";
  }

  function formatDifferentiators(list) {
    return (Array.isArray(list) ? list : []).map(function (item) {
      return (item.title || "") + " | " + (item.body || "");
    }).join("\n");
  }

  function parseDifferentiators(raw) {
    return String(raw || "").split(/\r?\n/).map(function (line) {
      return line.trim();
    }).filter(Boolean).map(function (line) {
      const pivot = line.indexOf("|");
      return pivot === -1
        ? { title: line.trim(), body: "" }
        : { title: line.slice(0, pivot).trim(), body: line.slice(pivot + 1).trim() };
    });
  }

  function formatReportSections(list) {
    return (Array.isArray(list) ? list : []).map(function (item) {
      return (item.title || "") + " | " + (item.body || "");
    }).join("\n");
  }

  function parseReportSections(raw) {
    return String(raw || "").split(/\r?\n/).map(function (line) {
      return line.trim();
    }).filter(Boolean).map(function (line) {
      const pivot = line.indexOf("|");
      return pivot === -1
        ? { title: line.trim(), body: "" }
        : { title: line.slice(0, pivot).trim(), body: line.slice(pivot + 1).trim() };
    });
  }

  function openExamForm(exam) {
    if (!examFormEl) return;
    state.examEditId = exam ? exam.id : "";
    examFormEl.hidden = false;
    if (examFormModeEl) examFormModeEl.textContent = exam ? "Edit exam" : "New exam";
    if (examFormTitleEl) examFormTitleEl.textContent = exam ? exam.title : "Create an exam";
    examFormEl.querySelector('[name="slug"]').value = exam ? exam.slug : "";
    examFormEl.querySelector('[name="title"]').value = exam ? exam.title : "";
    examFormEl.querySelector('[name="pricePkr"]').value = exam ? String(exam.pricePkr) : "";
    examFormEl.querySelector('[name="durationMinutes"]').value = exam ? String(exam.durationMinutes) : "120";
    examFormEl.querySelector('[name="isActive"]').value = exam ? (exam.isActive ? "true" : "false") : "true";
    examFormEl.querySelector('[name="tagline"]').value = exam ? (exam.tagline || "") : "";
    examFormEl.querySelector('[name="description"]').value = exam ? (exam.description || "") : "";
    const codeField = examFormEl.querySelector('[name="code"]');
    if (codeField) codeField.value = exam ? (exam.code || "") : "";
    const artField = examFormEl.querySelector('[name="artworkUrl"]');
    if (artField) artField.value = exam ? (exam.artworkUrl || "") : "";
    const audienceField = examFormEl.querySelector('[name="audience"]');
    if (audienceField) audienceField.value = exam ? (exam.audience || "") : "";
    const diffField = examFormEl.querySelector('[name="differentiators"]');
    if (diffField) diffField.value = exam ? formatDifferentiators(exam.differentiators) : "";
    const tplNameField = examFormEl.querySelector('[name="reportTemplateName"]');
    if (tplNameField) tplNameField.value = exam ? (exam.reportTemplateName || "") : "";
    const tplUrlField = examFormEl.querySelector('[name="reportTemplateUrl"]');
    if (tplUrlField) tplUrlField.value = exam ? (exam.reportTemplateUrl || "") : "";
    const sectionsField = examFormEl.querySelector('[name="reportSections"]');
    if (sectionsField) sectionsField.value = exam ? formatReportSections(exam.reportSections) : "";
    populateExamPathSelect(exam ? (exam.prerequisitePath || "") : "");
    if (examSaveBtn) examSaveBtn.textContent = exam ? "Save changes" : "Create exam";
    setMsg(examFormMsgEl, "", "");
    if (examFormEl.scrollIntoView) {
      examFormEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    const first = examFormEl.querySelector('[name="slug"]');
    if (first) first.focus();
  }

  function closeExamForm() {
    if (!examFormEl) return;
    examFormEl.hidden = true;
    state.examEditId = "";
    setMsg(examFormMsgEl, "", "");
  }

  async function deleteExam(id) {
    const exam = examById(id);
    if (!exam) return;
    const ok = await confirmDialog({
      title: "Delete this exam?",
      body: "<strong>" + S.escape(exam.title) + "</strong> and its machine list will be removed. " +
        "Exams with enrollments cannot be deleted.",
      confirm: "Delete exam",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/exams/" + encodeURIComponent(id), { method: "DELETE" });
      S.toast("Exam deleted.", "ok");
      if (state.examEditId === id) closeExamForm();
      if (state.examSelectedId === id) state.examSelectedId = "";
      await loadExams();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not delete the exam.", "warn");
    }
  }

  async function approveExamEnrollment(en, button) {
    const pending = en.status === "pending";
    const machineCount = (en.machines || []).length;
    const ok = await confirmDialog({
      title: pending ? "Approve this exam enrollment?" : "Start remaining exam machines?",
      body: pending
        ? "Approval confirms the payment for <strong>" + S.escape(en.email || en.handle) +
          "</strong>. It does not start the <strong>" + S.escape(examDurationLabel(en.durationMinutes)) +
          "</strong> time frame or provision machines — the candidate starts the exam themselves when ready. " +
          "<strong>" + machineCount + " " + S.plural(machineCount, "machine") + "</strong> are allocated to this exam."
        : "The exam clock is already running for <strong>" + S.escape(en.email || en.handle) +
          "</strong>. Retrying starts any machine that is not running yet.",
      confirm: pending ? "Approve" : "Retry machines",
    });
    if (!ok) return;
    if (button) {
      button.disabled = true;
      button.textContent = "Working…";
    }
    try {
      const data = await adminApi("/api/admin/exam-enrollments/" + encodeURIComponent(en.id) + "/approve", {
        method: "POST",
      });
      S.toast((data && data.message) ||
        (pending ? "Enrollment approved. The candidate can start the exam when ready." : "Machines are being provisioned."), "ok");
      await loadExams();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not approve the enrollment.", "warn");
      if (button) {
        button.disabled = false;
        button.textContent = pending ? "Approve" : "Retry machines";
      }
    }
  }

  async function startExamMachine(en, machine, button) {
    if (button) {
      button.disabled = true;
      button.textContent = "Starting…";
    }
    try {
      const data = await adminApi("/api/admin/exam-enrollments/" + encodeURIComponent(en.id) +
        "/machines/" + encodeURIComponent(machine.id) + "/start", { method: "POST" });
      S.toast((data && data.message) || "Exam machine reserved. Provisioning started.", "ok");
      await loadExamQueue();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not start the machine.", "warn");
      if (button) {
        button.disabled = false;
        button.textContent = "Start";
      }
    }
  }

  async function stopExamMachine(en, machine, button) {
    const title = machine.title || machine.labTitle || machine.labSlug || "machine";
    const ok = await confirmDialog({
      title: "Stop this exam machine?",
      body: "Machine <strong>" + S.escape(title) + "</strong> for <strong>" +
        S.escape(en.email || en.handle || "this candidate") + "</strong> is destroyed immediately. " +
        "The exam clock keeps running and the machine can be started again.",
      confirm: "Stop machine",
    });
    if (!ok) return;
    if (button) {
      button.disabled = true;
      button.textContent = "Stopping…";
    }
    try {
      const data = await adminApi("/api/admin/exam-enrollments/" + encodeURIComponent(en.id) +
        "/machines/" + encodeURIComponent(machine.id) + "/stop", { method: "POST" });
      S.toast((data && data.message) || "Exam machine stopped.", "ok");
      await loadExamQueue();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not stop the machine.", "warn");
      if (button) {
        button.disabled = false;
        button.textContent = "Stop";
      }
    }
  }

  function openExamRejectDialog(en) {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML =
      '<form class="modal-card" role="dialog" aria-modal="true" aria-labelledby="exam-reject-title" novalidate>' +
        '<span class="eyebrow">Exam review</span>' +
        '<h3 id="exam-reject-title">Reject this enrollment?</h3>' +
        "<p>" + S.escape(en.email || en.handle) + " · " + S.escape(en.examTitle) +
          " · PKR " + S.formatCount(en.amountPkr) + "</p>" +
        '<div class="modal-form">' +
          '<label class="field"><span class="field-label">Note for the candidate</span>' +
            '<textarea name="note" maxlength="500" rows="3" placeholder="The payment could not be verified."></textarea></label>' +
          '<p class="form-hint">Shown to the candidate on their exam attempt. Explain what to fix before enrolling again.</p>' +
        "</div>" +
        '<div class="form-msg" data-exam-reject-msg role="alert"></div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn-ghost" data-exam-reject-cancel>Cancel</button>' +
          '<button type="submit" class="btn btn-danger" data-exam-reject-save>Reject enrollment</button>' +
        "</div>" +
      "</form>";
    document.body.appendChild(scrim);

    const form = scrim.querySelector("form");
    const msg = scrim.querySelector("[data-exam-reject-msg]");
    const saveBtn = scrim.querySelector("[data-exam-reject-save]");

    function close() {
      scrim.remove();
      document.removeEventListener("keydown", onKey);
    }
    function onKey(event) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function (event) {
      if (event.target === scrim || event.target.closest("[data-exam-reject-cancel]")) close();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      saveBtn.disabled = true;
      setMsg(msg, "", "");
      try {
        const data = await adminApi("/api/admin/exam-enrollments/" + encodeURIComponent(en.id) + "/reject", {
          method: "POST",
          body: JSON.stringify({ note: fieldValue(form, "note").trim() }),
        });
        close();
        S.toast((data && data.message) || "Enrollment rejected.", "ok");
        await loadExams();
      } catch (err) {
        saveBtn.disabled = false;
        if (authExpired(err)) return;
        setMsg(msg, (err && err.message) || "Could not reject the enrollment.", "bad");
      }
    });

    const noteInput = form.querySelector('textarea[name="note"]');
    if (noteInput) noteInput.focus();
  }

  async function downloadExamReport(enrollmentId, filename, button) {
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = "Preparing…";
    try {
      const headers = new Headers();
      headers.set("X-Client-Id", S.clientId());
      const token = state.token || S.authToken();
      if (token) headers.set("Authorization", "Bearer " + token);
      const res = await fetch(S.apiBase + "/api/admin/exam-enrollments/" +
        encodeURIComponent(enrollmentId) + "/report", { headers: headers });
      if (!res.ok) {
        let message = "Could not download the report.";
        try {
          const data = await res.json();
          if (data && (data.message || data.error)) message = data.message || data.error;
        } catch (err) {
          /* not JSON */
        }
        throw new Error(message);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename || "exam-report";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    } catch (err) {
      S.toast((err && err.message) || "Could not download the report.", "warn");
    } finally {
      button.disabled = false;
      button.innerHTML = original;
      S.icons(button);
    }
  }

  if (examVoucherNewBtn) {
    examVoucherNewBtn.addEventListener("click", openExamVoucherDialog);
  }
  if (examVouchersEl) {
    examVouchersEl.addEventListener("click", function (event) {
      const copy = event.target.closest("[data-exam-voucher-copy]");
      if (copy) {
        copyCode(copy.getAttribute("data-exam-voucher-copy"), copy);
        return;
      }
      const toggle = event.target.closest("[data-exam-voucher-toggle]");
      if (toggle) {
        const voucher = examVoucherById(toggle.getAttribute("data-id") || "");
        if (voucher) toggleExamVoucher(voucher, toggle.getAttribute("data-active") === "true");
        return;
      }
      const remove = event.target.closest("[data-exam-voucher-delete]");
      if (remove) {
        const voucher = examVoucherById(remove.getAttribute("data-id") || "");
        if (voucher) deleteExamVoucher(voucher);
      }
    });
  }

  if (examNewBtn) {
    examNewBtn.addEventListener("click", function () { openExamForm(null); });
  }
  document.querySelectorAll("[data-exam-cancel]").forEach(function (btn) {
    btn.addEventListener("click", closeExamForm);
  });

  if (examFormEl) {
    examFormEl.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        slug: fieldValue(examFormEl, "slug").trim().toLowerCase(),
        title: fieldValue(examFormEl, "title").trim(),
        tagline: fieldValue(examFormEl, "tagline").trim(),
        description: fieldValue(examFormEl, "description").trim(),
        pricePkr: parseInt(fieldValue(examFormEl, "pricePkr"), 10),
        durationMinutes: parseInt(fieldValue(examFormEl, "durationMinutes"), 10),
        isActive: fieldValue(examFormEl, "isActive") !== "false",
        code: fieldValue(examFormEl, "code").trim().toUpperCase(),
        artworkUrl: fieldValue(examFormEl, "artworkUrl").trim(),
        prerequisitePath: fieldValue(examFormEl, "prerequisitePath").trim(),
        audience: fieldValue(examFormEl, "audience").trim(),
        differentiators: parseDifferentiators(fieldValue(examFormEl, "differentiators")),
        reportTemplateName: fieldValue(examFormEl, "reportTemplateName").trim(),
        reportTemplateUrl: fieldValue(examFormEl, "reportTemplateUrl").trim(),
        reportSections: parseReportSections(fieldValue(examFormEl, "reportSections")),
      };
      if (!payload.slug || !payload.title) {
        setMsg(examFormMsgEl, "Slug and title are required.", "bad");
        return;
      }
      if (payload.differentiators.length > 8) {
        setMsg(examFormMsgEl, "Add at most 8 key differentiators.", "bad");
        return;
      }
      if (payload.differentiators.some(function (item) {
        return !item.title || !item.body || item.title.length > 80 || item.body.length > 400;
      })) {
        setMsg(examFormMsgEl, "Each differentiator needs a title (80 chars max) and body (400 chars max), separated by |.", "bad");
        return;
      }
      if (payload.reportSections.length > 8) {
        setMsg(examFormMsgEl, "Add at most 8 report sections.", "bad");
        return;
      }
      if (payload.reportSections.some(function (item) {
        return !item.title || !item.body || item.title.length > 80 || item.body.length > 400;
      })) {
        setMsg(examFormMsgEl, "Each report section needs a title (80 chars max) and description (400 chars max), separated by |.", "bad");
        return;
      }
      if (!Number.isFinite(payload.pricePkr) || payload.pricePkr < 0) {
        setMsg(examFormMsgEl, "Enter a fee of 0 or more PKR.", "bad");
        return;
      }
      if (!Number.isFinite(payload.durationMinutes)) {
        setMsg(examFormMsgEl, "Enter the exam time frame in minutes.", "bad");
        return;
      }
      const editingId = state.examEditId;
      if (examSaveBtn) examSaveBtn.disabled = true;
      setMsg(examFormMsgEl, "Saving…", "");
      try {
        const data = editingId
          ? await adminApi("/api/admin/exams/" + encodeURIComponent(editingId), {
              method: "PUT",
              body: JSON.stringify(payload),
            })
          : await adminApi("/api/admin/exams", {
              method: "POST",
              body: JSON.stringify(payload),
            });
        const saved = data && data.exam;
        closeExamForm();
        S.toast(editingId ? "Exam updated." : "Exam created. Add its machines next.", "ok");
        if (saved && !editingId) state.examSelectedId = saved.id;
        await loadExams();
      } catch (err) {
        if (authExpired(err)) return;
        setMsg(examFormMsgEl, (err && err.message) || "Could not save the exam.", "bad");
      } finally {
        if (examSaveBtn) examSaveBtn.disabled = false;
      }
    });
  }

  if (examsListEl) {
    examsListEl.addEventListener("click", function (event) {
      const selectBtn = event.target.closest("[data-exam-select]");
      if (selectBtn) {
        state.examSelectedId = selectBtn.getAttribute("data-id") || "";
        renderAdminExams();
        renderExamMachines();
        return;
      }
      const editBtn = event.target.closest("[data-exam-edit]");
      if (editBtn) {
        const exam = examById(editBtn.getAttribute("data-id") || "");
        if (exam) openExamForm(exam);
        return;
      }
      const deleteBtn = event.target.closest("[data-exam-delete]");
      if (deleteBtn) {
        deleteExam(deleteBtn.getAttribute("data-id") || "");
      }
    });
  }

  if (examMachinesEl) {
    examMachinesEl.addEventListener("submit", async function (event) {
      const form = event.target.closest("[data-exam-machine-form]");
      if (!form) return;
      event.preventDefault();
      const examId = form.getAttribute("data-exam-id") || "";
      const msg = form.querySelector("[data-exam-machine-msg]");
      const button = form.querySelector('button[type="submit"]');
      const payload = {
        labSlug: fieldValue(form, "labSlug").trim(),
        title: fieldValue(form, "title").trim(),
        description: fieldValue(form, "description").trim(),
        position: parseInt(fieldValue(form, "position"), 10) || 0,
      };
      if (!payload.labSlug) {
        setMsg(msg, "Choose a runnable lab.", "bad");
        return;
      }
      if (button) button.disabled = true;
      setMsg(msg, "", "");
      try {
        await adminApi("/api/admin/exams/" + encodeURIComponent(examId) + "/machines", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        S.toast("Machine added.", "ok");
        await loadExams();
      } catch (err) {
        if (authExpired(err)) return;
        if (button) button.disabled = false;
        setMsg(msg, (err && err.message) || "Could not add the machine.", "bad");
      }
    });

    examMachinesEl.addEventListener("click", async function (event) {
      const startBtn = event.target.closest("[data-exam-test-start]");
      if (startBtn) {
        startExamMachineTest(
          startBtn.getAttribute("data-exam-id") || "",
          startBtn.getAttribute("data-machine") || "",
          startBtn
        );
        return;
      }
      const stopBtn = event.target.closest("[data-exam-test-stop]");
      if (stopBtn) {
        stopExamMachineTest(
          stopBtn.getAttribute("data-exam-id") || "",
          stopBtn.getAttribute("data-machine") || "",
          stopBtn.getAttribute("data-title") || "machine",
          stopBtn
        );
        return;
      }
      const copyBtn = event.target.closest("[data-exam-copy-target]");
      if (copyBtn) {
        copyExamTarget(copyBtn.getAttribute("data-exam-copy-target") || "", copyBtn);
        return;
      }
      const vpnBtn = event.target.closest("[data-admin-vpn]");
      if (vpnBtn) {
        downloadAdminVPNProfile(vpnBtn.getAttribute("data-admin-vpn") || "udp", vpnBtn);
        return;
      }
      const removeBtn = event.target.closest("[data-exam-machine-remove]");
      if (!removeBtn) return;
      const examId = removeBtn.getAttribute("data-exam-id") || "";
      const machineId = removeBtn.getAttribute("data-machine") || "";
      const ok = await confirmDialog({
        title: "Remove this machine?",
        body: "The candidate will no longer have to solve it or submit its flag.",
        confirm: "Remove machine",
      });
      if (!ok) return;
      try {
        await adminApi("/api/admin/exams/" + encodeURIComponent(examId) + "/machines/" +
          encodeURIComponent(machineId), { method: "DELETE" });
        S.toast("Machine removed.", "ok");
        await loadExams();
      } catch (err) {
        if (authExpired(err)) return;
        S.toast((err && err.message) || "Could not remove the machine.", "warn");
      }
    });
  }

  if (examFilterEl) {
    examFilterEl.addEventListener("change", function () { loadExamQueue(); });
  }
  if (examStatusFilterEl) {
    examStatusFilterEl.addEventListener("change", function () { loadExamQueue(); });
  }
  if (examRefreshBtn) {
    examRefreshBtn.addEventListener("click", async function () {
      examRefreshBtn.disabled = true;
      try {
        await loadExams();
        S.toast("Exam queue refreshed.", "ok");
      } finally {
        examRefreshBtn.disabled = false;
      }
    });
  }

  if (examEnrollmentsEl) {
    examEnrollmentsEl.addEventListener("click", function (event) {
      const openBtn = event.target.closest("[data-exam-receipt-open]");
      if (openBtn) {
        openExamReceipt(examEnrollmentById(openBtn.getAttribute("data-id") || ""));
        return;
      }
      const stopMachineBtn = event.target.closest("[data-exam-machine-stop]");
      if (stopMachineBtn && !stopMachineBtn.disabled) {
        const en = examEnrollmentById(stopMachineBtn.getAttribute("data-id") || "");
        const machine = en ? examMachineById(en, stopMachineBtn.getAttribute("data-machine") || "") : null;
        if (en && machine) stopExamMachine(en, machine, stopMachineBtn);
        return;
      }
      const startMachineBtn = event.target.closest("[data-exam-machine-start]");
      if (startMachineBtn && !startMachineBtn.disabled) {
        const en = examEnrollmentById(startMachineBtn.getAttribute("data-id") || "");
        const machine = en ? examMachineById(en, startMachineBtn.getAttribute("data-machine") || "") : null;
        if (en && machine) startExamMachine(en, machine, startMachineBtn);
        return;
      }
      const approveBtn = event.target.closest("[data-exam-approve]");
      if (approveBtn && !approveBtn.disabled) {
        const en = examEnrollmentById(approveBtn.getAttribute("data-id") || "");
        if (en) approveExamEnrollment(en, approveBtn);
        return;
      }
      const rejectBtn = event.target.closest("[data-exam-reject]");
      if (rejectBtn) {
        const en = examEnrollmentById(rejectBtn.getAttribute("data-id") || "");
        if (en) openExamRejectDialog(en);
        return;
      }
      const downloadBtn = event.target.closest("[data-exam-report-download]");
      if (downloadBtn && !downloadBtn.disabled) {
        downloadExamReport(
          downloadBtn.getAttribute("data-id") || "",
          downloadBtn.getAttribute("data-filename") || "exam-report",
          downloadBtn
        );
      }
    });
  }

  /* ------------------------------------------------------- machine hunts */

  function huntById(id) {
    return state.hunts.filter(function (item) { return item.id === id; })[0];
  }

  function huntSeatById(id) {
    return state.huntSeats.filter(function (item) { return item.id === id; })[0];
  }

  function trustAppById(id) {
    return state.trustApps.filter(function (item) { return item.id === id; })[0];
  }

  function populateHuntLabSelect(selected) {
    if (!huntLabSelect) return;
    const options = ['<option value="">Select a lab…</option>'];
    const labs = (state.labs || []).slice().sort(function (a, b) {
      return String(a.title || a.slug).localeCompare(String(b.title || b.slug));
    });
    labs.forEach(function (lab) {
      options.push('<option value="' + S.escape(lab.slug) + '">' + S.escape(lab.title || lab.slug) +
        " · " + S.escape(lab.slug) + "</option>");
    });
    if (selected && !labs.some(function (lab) { return lab.slug === selected; })) {
      options.push('<option value="' + S.escape(selected) + '">' + S.escape(selected) + " (missing)</option>");
    }
    huntLabSelect.innerHTML = options.join("");
    huntLabSelect.value = selected || "";
  }

  function renderAdminHunts() {
    if (!huntsListEl) return;
    const pending = state.huntSeats.filter(function (seat) { return seat.status === "pending"; }).length;
    if (huntsCountEl) {
      huntsCountEl.textContent = state.hunts.length
        ? state.hunts.length + " " + S.plural(state.hunts.length, "event") +
          (pending ? " · " + pending + " pending" : "")
        : "No events";
    }
    if (!state.hunts.length) {
      huntsListEl.innerHTML = '<p class="admin-empty">No hunt events yet. Create the first one with "New hunt event".</p>';
      return;
    }
    huntsListEl.innerHTML = state.hunts.map(function (item) {
      const meta = [
        item.labSlug + (item.labTitle ? " · " + item.labTitle : ""),
        S.dualMoney(item.priceUsd, item.pricePkr),
        examDurationLabel(item.durationMinutes),
      ];
      return (
        '<article class="path-admin-item' + (item.isActive ? "" : " is-retired") + '">' +
          '<span class="path-admin-thumb">' + S.icon("flame") + "</span>" +
          '<div class="path-admin-copy">' +
            "<strong>" + S.escape(item.title) + "</strong>" +
            '<span class="path-admin-meta">' + S.escape(meta.join(" · ")) + "</span>" +
            (item.tagline ? '<span class="path-admin-desc">' + S.escape(item.tagline) + "</span>" : "") +
          "</div>" +
          '<div class="path-admin-actions">' +
            '<span class="admin-status ' + (item.isActive ? "is-live" : "is-muted") + '">' +
              (item.isActive ? "Open" : "Closed") + "</span>" +
            '<button class="btn btn-sm" type="button" data-hunt-edit data-id="' +
              S.escape(item.id) + '">Edit</button>' +
            '<button class="btn btn-sm btn-danger" type="button" data-hunt-delete data-id="' +
              S.escape(item.id) + '">Delete</button>' +
          "</div>" +
        "</article>"
      );
    }).join("");
  }

  function openHuntForm(event) {
    if (!huntFormEl) return;
    state.huntEditId = event ? event.id : "";
    huntFormEl.hidden = false;
    if (huntFormModeEl) huntFormModeEl.textContent = event ? "Edit hunt event" : "New hunt event";
    if (huntFormTitleEl) huntFormTitleEl.textContent = event ? event.title : "Create a hunt event";
    populateHuntLabSelect(event ? event.labSlug : "");
    huntFormEl.querySelector('[name="title"]').value = event ? event.title : "";
    huntFormEl.querySelector('[name="pricePkr"]').value = event ? String(event.pricePkr) : "500";
    huntFormEl.querySelector('[name="priceUsd"]').value = event ? String(event.priceUsd) : "5";
    huntFormEl.querySelector('[name="durationMinutes"]').value = event ? String(event.durationMinutes) : "120";
    huntFormEl.querySelector('[name="isActive"]').value = event ? (event.isActive ? "true" : "false") : "true";
    huntFormEl.querySelector('[name="tagline"]').value = event ? (event.tagline || "") : "";
    huntFormEl.querySelector('[name="description"]').value = event ? (event.description || "") : "";
    if (huntSaveBtn) huntSaveBtn.textContent = event ? "Save changes" : "Create hunt";
    setMsg(huntFormMsgEl, "", "");
    if (huntFormEl.scrollIntoView) {
      huntFormEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    const first = huntFormEl.querySelector('[name="title"]');
    if (first) first.focus();
  }

  function closeHuntForm() {
    if (!huntFormEl) return;
    huntFormEl.hidden = true;
    state.huntEditId = "";
    setMsg(huntFormMsgEl, "", "");
  }

  async function deleteHunt(id) {
    const event = huntById(id);
    if (!event) return;
    const ok = await confirmDialog({
      title: "Delete this hunt event?",
      body: "<strong>" + S.escape(event.title) + "</strong> will be removed from the upgrade page. " +
        "Events with bookings cannot be deleted — close them instead.",
      confirm: "Delete event",
    });
    if (!ok) return;
    try {
      await adminApi("/api/admin/hunts/" + encodeURIComponent(id), { method: "DELETE" });
      S.toast("Hunt event deleted.", "ok");
      if (state.huntEditId === id) closeHuntForm();
      await loadHunts();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not delete the hunt event.", "warn");
    }
  }

  function fetchHuntReceipt(id) {
    if (state.huntShots[id]) return Promise.resolve(state.huntShots[id]);
    const headers = new Headers();
    headers.set("X-Client-Id", S.clientId());
    const token = state.token || S.authToken();
    if (token) headers.set("Authorization", "Bearer " + token);
    return fetch(S.apiBase + "/api/admin/hunt-seats/" + encodeURIComponent(id) + "/receipt", {
      headers: headers,
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Receipt unavailable or deleted.");
        return res.blob();
      })
      .then(function (blob) {
        const url = URL.createObjectURL(blob);
        state.huntShots[id] = url;
        return url;
      });
  }

  function huntSeatRow(seat) {
    const pending = seat.status === "pending";
    const tags = [
      seat.eventTitle || "Hunt",
      seat.labSlug,
      S.dualMoney(seat.amountUsd, seat.amountPkr),
      methodLabel(seat.method),
      S.timeAgo(seat.createdAt),
    ];
    if (seat.solved) tags.push("Solved");
    return (
      '<article class="upgrade-queue-item">' +
        '<div class="upgrade-queue-shot" data-hunt-shot="' + S.escape(seat.id) + '">' +
          (seat.purgedAt
            ? "<span>Shot deleted</span>"
            : (seat.hasReceipt
              ? '<span data-hunt-shot-img="' + S.escape(seat.id) + '">' + S.icon("receipt") + "</span>"
              : "<span>No receipt</span>")) +
        "</div>" +
        '<div class="upgrade-queue-body">' +
          '<div class="upgrade-queue-head">' +
            '<div class="upgrade-queue-who">' +
              "<strong>" + S.escape(seat.handle || seat.email || "candidate") + "</strong>" +
              "<span>" + S.escape(seat.email || "") + "</span>" +
            "</div>" +
            proofStatus(seat.status) +
          "</div>" +
          '<div class="upgrade-queue-tags">' +
            tags.map(function (tag) {
              return '<span class="upgrade-queue-tag">' + S.escape(String(tag)) + "</span>";
            }).join("") +
          "</div>" +
          (seat.reference ? '<p class="upgrade-queue-note">Ref <code>' + S.escape(seat.reference) + "</code></p>" : "") +
          (seat.note ? '<p class="upgrade-queue-note">' + S.escape(seat.note) + "</p>" : "") +
          (seat.reviewNote ? '<p class="upgrade-queue-note">Review: ' + S.escape(seat.reviewNote) + "</p>" : "") +
          (seat.certificateCode
            ? '<div class="upgrade-queue-codes"><code>' + S.escape(seat.certificateCode) + "</code></div>"
            : "") +
          (seat.purgedAt
            ? '<p class="upgrade-queue-note">Receipt deleted ' + S.escape(S.shortDate(seat.purgedAt)) +
              " · retention 3 business days.</p>"
            : "") +
          '<div class="upgrade-queue-actions">' +
            (pending
              ? '<button class="btn btn-sm btn-primary" type="button" data-hunt-seat-approve data-id="' +
                  S.escape(seat.id) + '">Approve</button>' +
                '<button class="btn btn-sm btn-danger" type="button" data-hunt-seat-reject data-id="' +
                  S.escape(seat.id) + '">Reject</button>'
              : "") +
            (seat.hasReceipt && !seat.purgedAt
              ? '<button class="btn btn-sm btn-ghost" type="button" data-hunt-seat-view data-id="' +
                  S.escape(seat.id) + '">View screenshot</button>'
              : "") +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function renderHuntSeats() {
    if (!huntSeatsEl) return;
    const pending = state.huntSeats.filter(function (seat) { return seat.status === "pending"; }).length;
    if (huntSeatsCountEl) {
      huntSeatsCountEl.textContent = state.huntSeats.length
        ? pending + " pending · " + state.huntSeats.length + " total"
        : "Queue clear";
    }
    if (!state.huntSeats.length) {
      huntSeatsEl.innerHTML = '<p class="muted">No hunt seats yet. Bookings from the upgrade page land here.</p>';
      return;
    }
    huntSeatsEl.innerHTML = state.huntSeats.map(huntSeatRow).join("");
    huntSeatsEl.querySelectorAll("[data-hunt-shot-img]").forEach(function (host) {
      const id = host.getAttribute("data-hunt-shot-img");
      fetchHuntReceipt(id)
        .then(function (url) {
          host.innerHTML = '<img src="' + url + '" alt="" loading="lazy" decoding="async">';
        })
        .catch(function () {
          host.innerHTML = S.icon("receipt");
        });
    });
  }

  async function loadHunts() {
    try {
      const results = await Promise.all([
        adminApi("/api/admin/hunts"),
        adminApi("/api/admin/hunt-seats"),
      ]);
      state.hunts = results[0].items || [];
      state.huntSeats = results[1].items || [];
      state.huntLoaded = true;
      renderAdminHunts();
      renderHuntSeats();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      if (huntsListEl) {
        huntsListEl.innerHTML = '<p class="admin-empty">Could not load hunt events. ' +
          S.escape((err && err.message) || "") + "</p>";
      }
      if (huntSeatsEl) {
        huntSeatsEl.innerHTML = '<p class="muted">Could not load hunt seats.</p>';
      }
    }
  }

  async function approveHuntSeat(seat, button) {
    const ok = await confirmDialog({
      title: "Approve this hunt seat?",
      body: "Confirm the <strong>" + S.escape(S.dualMoney(seat.amountUsd, seat.amountPkr)) +
        "</strong> payment for <strong>" + S.escape(seat.email || seat.handle || "candidate") +
        "</strong> on <strong>" + S.escape(seat.eventTitle || "this hunt") +
        "</strong>. Approval issues the certificate code and unlocks the lab for the hunt window.",
      confirm: "Approve seat",
    });
    if (!ok) return;
    if (button) {
      button.disabled = true;
      button.textContent = "Working…";
    }
    try {
      const data = await adminApi("/api/admin/hunt-seats/" + encodeURIComponent(seat.id) + "/approve", {
        method: "POST",
      });
      S.toast((data && data.message) || "Hunt seat approved.", "ok");
      await loadHunts();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not approve the hunt seat.", "warn");
      if (button) {
        button.disabled = false;
        button.textContent = "Approve";
      }
    }
  }

  async function rejectHuntSeat(seat) {
    const note = window.prompt("Reason for rejecting this hunt seat? (optional)", "");
    if (note === null) return;
    try {
      const data = await adminApi("/api/admin/hunt-seats/" + encodeURIComponent(seat.id) + "/reject", {
        method: "POST",
        body: JSON.stringify({ note: note }),
      });
      S.toast((data && data.message) || "Hunt seat rejected.", "ok");
      await loadHunts();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not reject the hunt seat.", "warn");
    }
  }

  async function openHuntShot(seat) {
    if (!seat || seat.purgedAt) return;
    try {
      const url = await fetchHuntReceipt(seat.id);
      S.openDialog(
        '<div class="modal-head"><div><div class="eyebrow">Hunt receipt <span class="slash">/</span> Screenshot</div>' +
          "<h3>" + S.escape(seat.eventTitle || "Hunt seat") + "</h3></div></div>" +
        '<div class="upgrade-shot-full"><img src="' + url + '" alt="Hunt payment receipt screenshot"></div>',
        { wide: true }
      );
    } catch (err) {
      S.toast((err && err.message) || "Receipt unavailable.", "warn");
    }
  }

  /* ---------------------------------------------------- Muhammad SAW Trust */

  function trustRow(app) {
    const pending = app.status === "pending";
    const tier = app.grantedTier || "pro";
    const tierClass = tier === "advance" ? "is-advance" : tier === "squad" ? "is-squad" : "is-pro";
    const tags = [
      '<span class="upgrade-queue-tag">' + S.escape(S.timeAgo(app.createdAt)) + "</span>",
    ];
    if (!pending) {
      tags.unshift(
        '<span class="upgrade-queue-tag ' + tierClass + '">' + upgradeTierLabel(tier) + "</span>",
        '<span class="upgrade-queue-tag">' + app.grantedMonths + " " +
          S.plural(app.grantedMonths, "month") + "</span>"
      );
    }
    if (app.country) {
      tags.push('<span class="upgrade-queue-tag">' + S.escape(app.country) + "</span>");
    }
    return (
      '<article class="upgrade-queue-item is-solo">' +
        '<div class="upgrade-queue-body">' +
          '<div class="upgrade-queue-head">' +
            '<div class="upgrade-queue-who">' +
              "<strong>" + S.escape(app.fullName || app.email || "applicant") + "</strong>" +
              "<span>" + S.escape(app.email || "") + (app.handle ? " · " + S.escape(app.handle) : "") + "</span>" +
            "</div>" +
            proofStatus(app.status) +
          "</div>" +
          '<div class="upgrade-queue-tags">' + tags.join("") + "</div>" +
          (app.reason ? '<p class="upgrade-queue-note">' + S.escape(app.reason) + "</p>" : "") +
          (app.reviewNote ? '<p class="upgrade-queue-note">Review: ' + S.escape(app.reviewNote) + "</p>" : "") +
          (pending
            ? '<div class="trust-review-row">' +
                '<label class="field trust-review-field"><span class="field-label">Tier</span>' +
                  '<select data-trust-tier><option value="pro">Pro</option>' +
                    '<option value="squad">Squad</option>' +
                    '<option value="advance">Advance Labs</option></select></label>' +
                '<label class="field trust-review-field"><span class="field-label">Months</span>' +
                  '<input type="number" min="1" max="12" step="1" value="1" data-trust-months></label>' +
                '<div class="upgrade-queue-actions">' +
                  '<button class="btn btn-sm btn-primary" type="button" data-trust-approve data-id="' +
                    S.escape(app.id) + '">Approve</button>' +
                  '<button class="btn btn-sm btn-danger" type="button" data-trust-reject data-id="' +
                    S.escape(app.id) + '">Reject</button>' +
                "</div>" +
              "</div>"
            : "") +
        "</div>" +
      "</article>"
    );
  }

  function renderTrust() {
    if (!trustListEl) return;
    const pending = state.trustApps.filter(function (app) { return app.status === "pending"; }).length;
    if (trustCountEl) {
      trustCountEl.textContent = state.trustApps.length
        ? pending + " pending · " + state.trustApps.length + " total"
        : "No applications";
    }
    if (!state.trustApps.length) {
      trustListEl.innerHTML = '<p class="muted">No sponsored seat applications yet. Applications from the upgrade page land here.</p>';
      return;
    }
    trustListEl.innerHTML = state.trustApps.map(trustRow).join("");
  }

  async function loadTrust() {
    try {
      const data = await adminApi("/api/admin/trust-applications");
      state.trustApps = data.items || [];
      state.trustLoaded = true;
      renderTrust();
      updateTabCounts();
    } catch (err) {
      if (authExpired(err)) return;
      if (trustListEl) {
        trustListEl.innerHTML = '<p class="muted">Could not load trust applications. ' +
          S.escape((err && err.message) || "") + "</p>";
      }
    }
  }

  async function approveTrustApp(app, button) {
    const row = button ? button.closest(".upgrade-queue-item") : null;
    const tierEl = row ? row.querySelector("[data-trust-tier]") : null;
    const monthsEl = row ? row.querySelector("[data-trust-months]") : null;
    const tier = tierEl ? tierEl.value : "pro";
    const months = parseInt(monthsEl && monthsEl.value, 10);
    if (!Number.isFinite(months) || months < 1 || months > 12) {
      S.toast("Grant between 1 and 12 months.", "warn");
      return;
    }
    const ok = await confirmDialog({
      title: "Approve this sponsored seat?",
      body: "Grant <strong>" + months + " " + S.plural(months, "month") + "</strong> of <strong>" +
        upgradeTierLabel(tier) + "</strong> to <strong>" +
        S.escape(app.fullName || app.email || "this applicant") + "</strong> immediately. No payment proof is required.",
      confirm: "Approve and grant",
    });
    if (!ok) return;
    if (button) {
      button.disabled = true;
      button.textContent = "Working…";
    }
    try {
      const data = await adminApi("/api/admin/trust-applications/" + encodeURIComponent(app.id) + "/approve", {
        method: "POST",
        body: JSON.stringify({ tier: tier, months: months }),
      });
      S.toast((data && data.message) || "Sponsored seat approved.", "ok");
      await loadTrust();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not approve the application.", "warn");
      if (button) {
        button.disabled = false;
        button.textContent = "Approve";
      }
    }
  }

  async function rejectTrustApp(app) {
    const note = window.prompt("Reason for rejecting this application? (optional)", "");
    if (note === null) return;
    try {
      const data = await adminApi("/api/admin/trust-applications/" + encodeURIComponent(app.id) + "/reject", {
        method: "POST",
        body: JSON.stringify({ note: note }),
      });
      S.toast((data && data.message) || "Application rejected.", "ok");
      await loadTrust();
    } catch (err) {
      if (authExpired(err)) return;
      S.toast((err && err.message) || "Could not reject the application.", "warn");
    }
  }

  if (huntNewBtn) {
    huntNewBtn.addEventListener("click", function () { openHuntForm(null); });
  }
  document.querySelectorAll("[data-hunt-cancel]").forEach(function (btn) {
    btn.addEventListener("click", closeHuntForm);
  });

  if (huntFormEl) {
    huntFormEl.addEventListener("submit", async function (event) {
      event.preventDefault();
      const payload = {
        title: fieldValue(huntFormEl, "title").trim(),
        labSlug: fieldValue(huntFormEl, "labSlug").trim(),
        tagline: fieldValue(huntFormEl, "tagline").trim(),
        description: fieldValue(huntFormEl, "description").trim(),
        pricePkr: parseInt(fieldValue(huntFormEl, "pricePkr"), 10),
        priceUsd: parseInt(fieldValue(huntFormEl, "priceUsd"), 10),
        durationMinutes: parseInt(fieldValue(huntFormEl, "durationMinutes"), 10),
        isActive: fieldValue(huntFormEl, "isActive") !== "false",
      };
      if (payload.title.length < 2 || payload.title.length > 120) {
        setMsg(huntFormMsgEl, "Title must be between 2 and 120 characters.", "bad");
        return;
      }
      if (!payload.labSlug) {
        setMsg(huntFormMsgEl, "Choose the lab that this hunt runs on.", "bad");
        return;
      }
      if (!Number.isFinite(payload.pricePkr) || payload.pricePkr < 0) {
        setMsg(huntFormMsgEl, "Enter a PKR price of 0 or more.", "bad");
        return;
      }
      if (!Number.isFinite(payload.priceUsd) || payload.priceUsd < 0) {
        setMsg(huntFormMsgEl, "Enter a USD price of 0 or more.", "bad");
        return;
      }
      if (!Number.isFinite(payload.durationMinutes) || payload.durationMinutes < 15 || payload.durationMinutes > 480) {
        setMsg(huntFormMsgEl, "The hunt window must be between 15 and 480 minutes.", "bad");
        return;
      }
      const editingId = state.huntEditId;
      if (huntSaveBtn) huntSaveBtn.disabled = true;
      setMsg(huntFormMsgEl, "Saving…", "");
      try {
        if (editingId) {
          await adminApi("/api/admin/hunts/" + encodeURIComponent(editingId), {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await adminApi("/api/admin/hunts", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        closeHuntForm();
        S.toast(editingId ? "Hunt event updated." : "Hunt event created.", "ok");
        await loadHunts();
      } catch (err) {
        if (authExpired(err)) return;
        setMsg(huntFormMsgEl, (err && err.message) || "Could not save the hunt event.", "bad");
      } finally {
        if (huntSaveBtn) huntSaveBtn.disabled = false;
      }
    });
  }

  if (huntsListEl) {
    huntsListEl.addEventListener("click", function (event) {
      const editBtn = event.target.closest("[data-hunt-edit]");
      if (editBtn) {
        const item = huntById(editBtn.getAttribute("data-id") || "");
        if (item) openHuntForm(item);
        return;
      }
      const deleteBtn = event.target.closest("[data-hunt-delete]");
      if (deleteBtn) {
        deleteHunt(deleteBtn.getAttribute("data-id") || "");
      }
    });
  }

  if (huntSeatsEl) {
    huntSeatsEl.addEventListener("click", function (event) {
      const approveBtn = event.target.closest("[data-hunt-seat-approve]");
      if (approveBtn && !approveBtn.disabled) {
        const seat = huntSeatById(approveBtn.getAttribute("data-id") || "");
        if (seat) approveHuntSeat(seat, approveBtn);
        return;
      }
      const rejectBtn = event.target.closest("[data-hunt-seat-reject]");
      if (rejectBtn) {
        const seat = huntSeatById(rejectBtn.getAttribute("data-id") || "");
        if (seat) rejectHuntSeat(seat);
        return;
      }
      const viewBtn = event.target.closest("[data-hunt-seat-view]");
      if (viewBtn) {
        const seat = huntSeatById(viewBtn.getAttribute("data-id") || "");
        if (seat) openHuntShot(seat);
      }
    });
  }

  if (huntSeatsRefreshBtn) {
    huntSeatsRefreshBtn.addEventListener("click", async function () {
      huntSeatsRefreshBtn.disabled = true;
      try {
        await loadHunts();
        S.toast("Hunt queue refreshed.", "ok");
      } finally {
        huntSeatsRefreshBtn.disabled = false;
      }
    });
  }

  if (trustListEl) {
    trustListEl.addEventListener("click", function (event) {
      const approveBtn = event.target.closest("[data-trust-approve]");
      if (approveBtn && !approveBtn.disabled) {
        const app = trustAppById(approveBtn.getAttribute("data-id") || "");
        if (app) approveTrustApp(app, approveBtn);
        return;
      }
      const rejectBtn = event.target.closest("[data-trust-reject]");
      if (rejectBtn) {
        const app = trustAppById(rejectBtn.getAttribute("data-id") || "");
        if (app) rejectTrustApp(app);
      }
    });
  }

  if (trustRefreshBtn) {
    trustRefreshBtn.addEventListener("click", async function () {
      trustRefreshBtn.disabled = true;
      try {
        await loadTrust();
        S.toast("Trust applications refreshed.", "ok");
      } finally {
        trustRefreshBtn.disabled = false;
      }
    });
  }

  /* ---------------------------------------------------------------- startup */

  async function boot() {
    detachHiddenViews();
    if (S.isAdmin()) {
      state.token = "";
      showApp();
      await Promise.all([load(), loadUsers(), loadAvatars(), loadPlans(), loadSubscriptions(), loadBilling(), loadSettings(), loadRanks(), loadOnboarding(), loadPathsAdmin(), loadUniversitiesAdmin(), loadCommunity(), loadExams(), loadHunts(), loadTrust()]);
      setView(viewFromHash());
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
      await Promise.all([load(), loadUsers(), loadAvatars(), loadPlans(), loadSubscriptions(), loadBilling(), loadSettings(), loadRanks(), loadOnboarding(), loadPathsAdmin(), loadUniversitiesAdmin(), loadCommunity(), loadExams(), loadHunts(), loadTrust()]);
      setView(viewFromHash());
    } catch (err) {
      state.token = "";
      if (err.status === 401) clearToken();
      showGate(err.message);
    }
  }

  boot();
})();
