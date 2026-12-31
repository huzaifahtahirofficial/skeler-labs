/* ==========================================================================
   Skeler Labs — account.js
   Profile, handle, password and session management for signed-in operators.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("account");

  const profileEl = document.querySelector("[data-profile-card]");
  const membershipEl = document.querySelector("[data-membership-card]");
  const emailCard = document.querySelector("[data-email-card]");
  const phoneCard = document.querySelector("[data-phone-card]");
  const progressEl = document.querySelector("[data-progress]");
  const progressCount = document.querySelector("[data-progress-count]");

  const handleForm = document.querySelector("[data-handle-form]");
  const handleInput = document.querySelector("[data-handle-input]");
  const countryInput = document.querySelector("[data-country-input]");
  const handleMsg = document.querySelector("[data-handle-msg]");
  const handleSubmit = document.querySelector("[data-handle-submit]");

  const COUNTRY_CODES = ("AF AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BA BW BR BN BG BF BI KH CM CA CV KY CF TD CL CN CO KM CG CD CR CI HR CU CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HK HU IS IN ID IR IQ IE IL IT JM JP JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ MM NA NR NP NL NZ NI NE NG MK NO OM PK PW PS PA PG PY PE PH PL PT PR QA RO RU RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SB SO ZA SS ES LK SD SR SE CH SY TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VA VE VN YE ZM ZW").split(" ");

  function fillCountries() {
    if (!countryInput) return;
    let names = [];
    try {
      const display = new Intl.DisplayNames(["en"], { type: "region" });
      names = COUNTRY_CODES.map(function (code) {
        const label = display.of(code);
        return label && label !== code ? label : code;
      }).filter(Boolean).sort(function (a, b) { return a.localeCompare(b); });
    } catch (err) {
      names = [];
    }
    const current = countryInput.value;
    const unique = [];
    names.forEach(function (name) {
      if (unique.indexOf(name) === -1) unique.push(name);
    });
    if (current && unique.indexOf(current) === -1) unique.unshift(current);
    countryInput.innerHTML = '<option value="">Not set</option>' + unique.map(function (name) {
      return '<option value="' + S.escape(name) + '">' + S.escape(name) + "</option>";
    }).join("");
    countryInput.value = current;
  }

  const passwordForm = document.querySelector("[data-password-form]");
  const currentEl = document.querySelector("[data-current-password]");
  const newEl = document.querySelector("[data-new-password]");
  const passwordMsg = document.querySelector("[data-password-msg]");
  const passwordSubmit = document.querySelector("[data-password-submit]");

  const avatarCard = document.querySelector("[data-avatar-card]");
  const avatarPicker = document.querySelector("[data-avatar-picker]");
  const avatarClear = document.querySelector("[data-avatar-clear]");
  const avatarMsg = document.querySelector("[data-avatar-msg]");

  let avatars = [];
  let profileData = null;

  let user = S.currentUser();
  const session = S.session();

  function planState(account) {
    if (!account) return { premium: false, expired: false, expiresAt: "", tier: "free" };
    if (account.role === "admin") return { premium: true, expired: false, expiresAt: "", tier: "admin" };
    let tier = "free";
    if (account.planTier === "advance") tier = "advance";
    else if (account.planTier === "squad") tier = "squad";
    else if (account.planTier === "pro" || account.plan === "premium") tier = "pro";
    const hasPaidTier = tier !== "free";
    const raw = account.subscriptionEndsAt || account.planExpiresAt;
    const expires = raw ? new Date(raw) : null;
    const expired = Boolean(expires && expires.getTime() <= Date.now());
    return {
      premium: hasPaidTier && !expired,
      expired: hasPaidTier && expired,
      expiresAt: expires && !isNaN(expires.getTime()) ? expires.toISOString() : "",
      tier: tier,
    };
  }

  function renderMembership() {
    if (!membershipEl || !user) return;
    membershipEl.setAttribute("aria-busy", "false");
    const plan = planState(user);
    const expiry = plan.expiresAt ? S.shortDate(plan.expiresAt) : "";
    const pro = S.proPlan();
    const price = S.planPrice(pro);
    const memberMessage = S.upgradeMessage(user);

    if (plan.premium) {
      const admin = user.role === "admin";
      const squad = plan.tier === "squad";
      const advance = plan.tier === "advance";
      const activePlan = (advance && S.planBySlug("advance")) || (squad && S.planBySlug("squad")) || pro;
      const manageMessage = S.upgradeMessage(user, activePlan);
      membershipEl.innerHTML =
        '<div class="membership-head">' +
          '<span class="membership-icon">' + S.icon(admin ? "shield" : "key") + "</span>" +
          "<div><span class=\"eyebrow\">Membership</span><h2>" +
            (admin ? "Administrator access" : advance ? "Advance Labs member" : squad ? "Squad member" : "Active subscriber") + "</h2></div>" +
          '<span class="tier-tag ranked">' +
            (admin ? "ADMIN" : advance ? "ADVANCE" : squad ? "SQUAD" : "PREMIUM") + "</span>" +
        "</div>" +
        '<p class="membership-copy">' +
          (admin
            ? "Every lab, monthly drop and premium machine is open to your account."
            : advance
              ? "Advanced Linux-environment labs are unlocked. Billed separately from Pro and Squad."
              : squad
                ? "Pro access plus two friend codes. The premium archive and early drops are unlocked."
                : "New labs open on drop day and the retired premium archive is unlocked. Free accounts join later.") +
        "</p>" +
        '<div class="membership-meta">' +
          "<span><strong>Plan</strong> " +
            (admin ? "Administrator" : S.escape(activePlan ? activePlan.name : "Pro Access")) + "</span>" +
          "<span><strong>" + (expiry && !admin ? "Renews" : "Expiry") + "</strong> " +
            (admin ? "Never" : expiry || "Indefinite") + "</span>" +
          (admin ? "" : "<span><strong>Rate</strong> " + S.escape(S.planPrice(activePlan).label) + "</span>") +
        "</div>" +
        (squad
          ? '<a class="btn btn-ghost btn-block" href="upgrade.html">' + S.icon("users") +
              "View squad codes</a>"
          : '<a class="btn btn-ghost btn-block" target="_blank" rel="noopener noreferrer" href="' +
              S.whatsappUrl(manageMessage) + '">' + S.icon("external") + "Manage on WhatsApp</a>");
    } else if (user.paymentStatus === "pending") {
      const features = (pro.features || []).map(function (feature) {
        return "<li>" + S.icon("check") + S.escape(feature) + "</li>";
      }).join("");
      membershipEl.innerHTML =
        '<div class="membership-head">' +
          '<span class="membership-icon is-free">' + S.icon("clock") + "</span>" +
          '<div><span class="eyebrow">Membership</span><h2>Payment under review</h2></div>' +
          '<span class="tier-tag">PENDING</span>' +
        "</div>" +
        '<p class="membership-copy">Your receipt is with an operator. The tier changes on this account the moment it is approved — no action needed.</p>' +
        '<a class="btn btn-ghost btn-block" href="upgrade.html">' + S.icon("receipt") +
          "Review your submissions</a>" +
        '<p class="form-hint">Receipt screenshots are deleted after three business days. ' +
          '<a class="link-btn" target="_blank" rel="noopener noreferrer" href="' +
          S.whatsappUrl(memberMessage) + '">Need an update?</a></p>' +
        '<ul class="gate-list">' + features + "</ul>";
    } else {
      const features = (pro.features || []).map(function (feature) {
        return "<li>" + S.icon("check") + S.escape(feature) + "</li>";
      }).join("");
      membershipEl.innerHTML =
        '<div class="membership-head">' +
          '<span class="membership-icon is-free">' + S.icon("lock") + "</span>" +
          '<div><span class="eyebrow">Membership</span><h2>' +
            (plan.expired ? "Membership expired" : "Free operator") + "</h2></div>" +
          '<span class="tier-tag">' + (plan.expired ? "EXPIRED" : "FREE") + "</span>" +
        "</div>" +
        '<p class="membership-copy">' +
          (plan.expired
            ? "Your premium window ended on " + S.escape(expiry) + ". Renew to reopen the premium archive and early drops."
            : "Free labs reach you on the weekly Monday drop. A membership opens them on drop day and unlocks every retired premium lab.") +
        "</p>" +
        '<div class="membership-price"><strong>' + S.escape(price.price) + "</strong><span>" +
          S.escape(price.period) + " · " + S.escape(pro.name) + "</span></div>" +
        '<ul class="gate-list">' + features + "</ul>" +
        '<a class="btn btn-primary btn-block" href="upgrade.html">' + S.icon("key") +
          "Upgrade — " + S.escape(price.price) + " / " + S.escape(price.period) + "</a>" +
        '<p class="form-hint">Redeem a voucher instantly, or pay in USD by bank transfer or PKR by QR / till and upload the receipt. ' +
          '<a class="link-btn" target="_blank" rel="noopener noreferrer" href="' +
          S.whatsappUrl(memberMessage) + '">Prefer WhatsApp?</a></p>';
    }
    S.icons(membershipEl);
  }

  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "form-msg" + (text ? " show" : "") + (kind ? " " + kind : "");
  }

  function renderEmailCard() {
    if (!emailCard || !user) return;
    emailCard.setAttribute("aria-busy", "false");
    const verified = Boolean(user.emailVerifiedAt);
    const confirmed = verified ? S.shortDate(user.emailVerifiedAt) : "";
    emailCard.innerHTML =
      '<div class="card-head"><h2>Email verification</h2><span>' +
        (verified ? "Confirmed" : "Action needed") + "</span></div>" +
      '<div class="access-rows">' +
        '<div class="access-row"><span>Address</span><strong>' + S.escape(user.email) + "</strong></div>" +
        '<div class="access-row"><span>Status</span><strong>' +
          '<span class="tier-tag' + (verified ? " ranked" : "") + '">' +
            (verified ? "VERIFIED" : "UNVERIFIED") + "</span></strong></div>" +
        (verified
          ? '<div class="access-row"><span>Confirmed</span><strong>' + S.escape(confirmed) + "</strong></div>"
          : "") +
      "</div>" +
      '<p class="form-hint">' +
        (verified
          ? "Payment receipts and account notices are sent to this address."
          : "Confirm this address to receive payment receipts and account notices. Links expire after 24 hours and work once.") +
      "</p>" +
      (verified
        ? ""
        : '<div class="account-actions"><button class="btn btn-primary btn-sm" type="button" data-verify-send>' +
            "Send verification email</button></div>" +
          '<div class="form-msg" data-verify-msg role="status"></div>');
    S.icons(emailCard);
  }

  if (emailCard) {
    emailCard.addEventListener("click", async function (event) {
      const button = event.target.closest("[data-verify-send]");
      if (!button) return;
      const msg = emailCard.querySelector("[data-verify-msg]");
      button.disabled = true;
      setMsg(msg, "Sending the verification link…", "");
      try {
        const data = await S.api("/api/auth/verification/resend", { method: "POST" });
        if (data && data.user) {
          user = data.user;
          S.updateUser(user);
        }
        setMsg(msg, (data && data.message) || "Verification email sent. Check your inbox.", "ok");
        S.toast("Verification email sent. Check your inbox and spam folder.", "ok");
      } catch (err) {
        setMsg(msg, err.message || "Could not send the verification email.", "bad");
      } finally {
        button.disabled = false;
      }
    });
  }

  function maskPhone(value) {
    const digits = String(value || "").replace(/[^0-9]/g, "");
    if (digits.length < 4) return value || "";
    return "•••• " + digits.slice(-4);
  }

  function renderPhoneCard() {
    if (!phoneCard || !user) return;
    phoneCard.setAttribute("aria-busy", "false");
    const verified = Boolean(user.phoneVerified);
    // Administrators skip the launch gate, so the card must not demand a
    // number the operator does not need.
    const exempt = !verified && user.role === "admin";
    const number = user.phoneNumber ? maskPhone(user.phoneNumber) : "Not linked";
    phoneCard.innerHTML =
      '<div class="card-head"><h2>Phone verification</h2><span>' +
        (verified ? "Confirmed" : "Optional") + "</span></div>" +
      '<div class="access-rows">' +
        '<div class="access-row"><span>Number</span><strong>' + S.escape(number) + "</strong></div>" +
        '<div class="access-row"><span>Status</span><strong>' +
          '<span class="tier-tag' + (verified ? " ranked" : "") + '">' +
            (verified ? "VERIFIED" : "UNVERIFIED") + "</span></strong></div>" +
      "</div>" +
      '<p class="form-hint">' +
        (verified
          ? "Only the last four digits are shown. Verifying a US or Canada number adds 7 days of Pro."
          : exempt
          ? "Administrator accounts do not need a number. Verify a US or Canada number for 7 days of Pro if you want it on file."
          : "Optional. Verify a US or Canada number and get 7 days of Pro free. We never show the number on your profile.") +
      "</p>" +
      '<div class="account-actions"><button class="btn btn-ghost btn-sm" type="button" data-phone-verify>' +
        (verified ? "Change number" : "Verify for 7 days of Pro") + "</button></div>" +
      '<div class="form-msg" data-phone-msg role="status"></div>';
    S.icons(phoneCard);
  }

  if (phoneCard) {
    phoneCard.addEventListener("click", async function (event) {
      const button = event.target.closest("[data-phone-verify]");
      if (!button) return;
      button.disabled = true;
      const verifiedUser = await S.verifyPhone();
      button.disabled = false;
      if (verifiedUser) {
        user = verifiedUser;
        renderPhoneCard();
        setMsg(phoneCard.querySelector("[data-phone-msg]"), "Phone verified.", "ok");
      }
    });
  }

  /* -------------------------------------------------------------- avatars */

  function selectedAvatarId() {
    return (user && user.avatarId) || "";
  }

  function setAvatarBusy(busy) {
    if (!avatarPicker) return;
    avatarPicker.querySelectorAll("button").forEach(function (button) {
      button.disabled = busy;
    });
    if (avatarClear) avatarClear.disabled = busy || !selectedAvatarId();
  }

  function renderAvatarPicker() {
    if (!avatarPicker || !avatarCard) return;
    avatarCard.setAttribute("aria-busy", "false");
    if (!avatars.length) {
      avatarPicker.innerHTML = '<p class="muted avatar-empty">The avatar library is empty. An administrator can add portraits from the admin portal.</p>';
      return;
    }
    const current = selectedAvatarId();
    avatarPicker.innerHTML = avatars
      .map(function (option) {
        const active = option.id === current;
        return (
          '<button type="button" class="avatar-choice' + (active ? " is-selected" : "") + '"' +
            ' data-avatar-id="' + S.escape(option.id) + '" aria-pressed="' + (active ? "true" : "false") + '"' +
            ' title="' + S.escape(option.name) + '">' +
            '<span class="avatar has-img"><img src="' + S.escape(option.imageUrl) +
              '" alt="" loading="lazy" decoding="async"></span>' +
            '<span class="avatar-choice-name">' + S.escape(option.name) + "</span>" +
            (active ? '<span class="avatar-choice-check">' + S.icon("check") + "</span>" : "") +
          "</button>"
        );
      })
      .join("");
    setAvatarBusy(false);
  }

  function applyAvatarToChrome() {
    if (!user) return;
    document.querySelectorAll("[data-agent-avatar]").forEach(function (el) {
      el.innerHTML = S.avatar(user);
    });
    document.querySelectorAll("[data-agent-avatar-pill]").forEach(function (el) {
      el.innerHTML = S.avatar(user, "sm");
    });
    const profile = S.state.profile;
    if (profile) {
      profile.avatarId = user.avatarId || "";
      profile.avatarName = user.avatarName || "";
      profile.avatarUrl = user.avatarUrl || "";
      renderProfile(profile);
    }
  }

  async function chooseAvatar(id) {
    if (!user || id === selectedAvatarId()) return;
    setAvatarBusy(true);
    setMsg(avatarMsg, "", "");
    try {
      const data = await S.api("/api/auth/profile/avatar", {
        method: "PATCH",
        body: JSON.stringify({ avatarId: id }),
      });
      user = data.user;
      S.updateUser(user);
      applyAvatarToChrome();
      renderAvatarPicker();
      setMsg(avatarMsg, id ? "Profile picture updated." : "Switched back to initials.", "ok");
    } catch (err) {
      setMsg(avatarMsg, err.message || "Could not update the profile picture.", "bad");
      setAvatarBusy(false);
    }
  }

  if (avatarPicker) {
    avatarPicker.addEventListener("click", function (event) {
      const choice = event.target.closest("[data-avatar-id]");
      if (choice) chooseAvatar(choice.getAttribute("data-avatar-id"));
    });
  }
  if (avatarClear) {
    avatarClear.addEventListener("click", function () {
      chooseAvatar("");
    });
  }

  function roleLabel(role) {
    return role === "admin" ? "Administrator" : "Operator";
  }

  function hydrateIdentity() {
    if (!user) return;
    handleInput.value = user.handle;
    if (countryInput) {
      countryInput.value = user.country || "";
      if (countryInput.value !== (user.country || "")) {
        const opt = document.createElement("option");
        opt.value = user.country || "";
        opt.textContent = user.country || "";
        countryInput.appendChild(opt);
        countryInput.value = user.country || "";
      }
    }
    document.querySelectorAll("[data-session-email]").forEach(function (el) {
      el.textContent = user.email;
    });
    document.querySelectorAll("[data-session-role]").forEach(function (el) {
      el.textContent = roleLabel(user.role);
    });
    const created = document.querySelector("[data-session-created]");
    if (created) created.textContent = S.shortDate(user.createdAt);
    const last = document.querySelector("[data-session-last]");
    if (last) last.textContent = user.lastLoginAt ? S.shortDate(user.lastLoginAt) : "This session";
    const expiry = document.querySelector("[data-session-expiry]");
    if (expiry && session) expiry.textContent = S.shortDate(session.expiresAt);
  }

  function renderProfile(p) {
    profileData = p;
    const clearance = S.percent(p.solves, S.state.stats ? S.state.stats.total : 0);
    const orgChip = p.organization
      ? '<a class="org-chip" href="' +
          (p.organization.kind === "company" ? "/corporate-launcher" : "/university-launcher") + '" title="' +
          S.escape(p.organization.name) + ' workspace">' +
          S.icon(p.organization.kind === "company" ? "building" : "cap") +
          "<span>" + S.escape(p.organization.name) + "</span></a>"
      : "";
    profileEl.setAttribute("aria-busy", "false");
    profileEl.innerHTML =
      '<div class="profile-identity">' +
        '<span class="profile-avatar">' + S.avatar(p, "lg") + "</span>" +
        '<div class="profile-copy">' +
          '<span class="tier-tag ' + (user.role === "admin" ? "ranked" : "") + '">' +
            (user.role === "admin" ? "ADMINISTRATOR" : "OPERATOR") + "</span>" +
          "<h2>" + S.escape(p.handle) + "</h2>" +
          '<p class="profile-email">' + S.escape(user.email) + "</p>" +
          orgChip +
          '<span class="rank-tag">' + S.rankInsignia(p, "shield") + S.escape(S.rankLabel(p)) + "</span>" +
        "</div>" +
      "</div>" +
      '<div class="rank-level">Level <strong>' + p.level + "</strong></div>" +
      '<div class="progress-block">' +
        '<div class="progress-label"><span>Next level</span>' +
          '<span class="tag">' + S.formatCount(p.xpIntoLevel) + " / " + S.formatCount(p.xpForNext) + " XP</span></div>" +
        '<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + p.xpForNext +
          '" aria-valuenow="' + p.xpIntoLevel + '"><i style="width:' + S.percent(p.xpIntoLevel, p.xpForNext) + '%"></i></div>' +
      "</div>" +
      '<div class="mini-grid">' +
        '<div class="mini-stat"><strong>' + S.formatCount(p.xp) + "</strong><span>Total XP</span></div>" +
        '<div class="mini-stat"><strong>' + p.solves + "</strong><span>Solves</span></div>" +
        '<div class="mini-stat"><strong>' + clearance + "%</strong><span>Clearance</span></div>" +
        '<div class="mini-stat"><strong>' + p.streakWeeks + "</strong><span>Week streak</span></div>" +
      "</div>" +
      '<div class="profile-foot">' +
        '<span class="mono">ID ' + S.escape(p.clientId) + "</span>" +
        '<div class="profile-foot-actions">' +
          '<a class="btn btn-sm btn-ghost" href="/u/' + encodeURIComponent(p.handle) + '">' +
            S.icon("fingerprint") + "Public profile</a>" +
          '<button class="btn btn-sm btn-ghost" type="button" data-share-profile>' +
            S.icon("share") + "Share</button>" +
          '<button class="btn btn-sm btn-ghost" type="button" data-copy-id>Copy ID</button>' +
        "</div>" +
      "</div>" +
      '<div class="profile-mascot">' +
        '<img src="assets/img/skully-plush.webp" width="2000" height="2000" decoding="async" alt="Skully the skull plush waving">' +
        "<div><strong>Skully</strong><span>Morale officer. Keeps the streak warm.</span></div>" +
      "</div>";
    S.icons(profileEl);
    profileEl.querySelector("[data-copy-id]").addEventListener("click", function () {
      S.copyText(p.clientId).then(function () {
        S.toast("Operator ID copied.", "ok");
      }).catch(function () {
        S.toast("Could not copy the ID.", "warn");
      });
    });
    profileEl.querySelector("[data-share-profile]").addEventListener("click", function () {
      if (profileData) S.shareProfile(profileData);
    });
  }

  function renderProgress(p) {
    const solved = p.solvedLabs || [];
    progressCount.textContent = String(solved.length);
    if (!solved.length) {
      progressEl.innerHTML = S.emptyState("flag", "No solves yet",
        "Open a lab and clear it to start your record. Challenges award XP; hosted and download labs build clearance.",
        '<a class="btn btn-primary" href="labs.html">Browse labs</a>');
      S.icons(progressEl);
      return;
    }
    progressEl.innerHTML =
      '<div class="progress-tiles">' +
        '<div class="progress-tile"><span>Challenges</span><strong>' + p.challenges + "</strong></div>" +
        '<div class="progress-tile"><span>Hosted</span><strong>' + p.hosted + "</strong></div>" +
        '<div class="progress-tile"><span>Downloads</span><strong>' + p.downloads + "</strong></div>" +
        '<div class="progress-tile"><span>XP banked</span><strong>' + S.formatCount(p.xp) + "</strong></div>" +
      "</div>" +
      '<div class="table-wrap"><table class="lab-table">' +
        "<thead><tr><th>Lab</th><th>Delivery</th><th>XP</th><th>Solved</th><th></th></tr></thead>" +
        "<tbody>" + solved.slice(0, 12).map(function (item) {
          const type = S.typeMeta(item.labType);
          const art = item.thumbnail
            ? '<span class="thumb is-img" style="' + S.thumbStyle(item.thumbnail) + '"></span>'
            : '<span class="thumb ' + type.tone + '">' + S.icon(type.glyph) + "</span>";
          return "<tr>" +
            '<td><a class="row-lab" href="' + S.labHref(item) + '">' +
              art +
              "<span><strong>" + S.escape(item.title) + "</strong><span>" + S.escape(item.slug) + "</span></span>" +
            "</a></td>" +
            '<td><span class="chip">' + S.icon(type.icon) + S.escape(type.label) + "</span></td>" +
            '<td><span class="pts' + (item.points ? "" : " zero") + '">' + (item.points ? item.points + " XP" : "—") + "</span></td>" +
            '<td class="mono">' + S.escape(S.shortDate(item.solvedAt)) + "</td>" +
            '<td><a class="table-action" href="' + S.labHref(item) + '">Open' + S.icon("chevronRight") + "</a></td>" +
          "</tr>";
        }).join("") + "</tbody></table></div>";
    S.icons(progressEl);
  }

  handleForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    const value = handleInput.value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$/.test(value)) {
      setMsg(handleMsg, "Handles are 3–24 characters: letters, digits, dot, dash or underscore.", "bad");
      handleInput.focus();
      return;
    }
    const country = countryInput ? countryInput.value : "";
    handleSubmit.disabled = true;
    setMsg(handleMsg, "", "");
    try {
      const data = await S.api("/api/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({ handle: value, country: country }),
      });
      user = data.user;
      S.updateUser(user);
      document.querySelectorAll("[data-agent-handle]").forEach(function (el) { el.textContent = data.user.handle; });
      document.querySelectorAll("[data-agent-handle-pill], [data-agent-handle-menu]").forEach(function (el) {
        el.textContent = data.user.handle;
      });
      document.querySelectorAll("[data-agent-avatar], [data-agent-avatar-pill]").forEach(function (el) {
        el.innerHTML = S.avatar(data.user, el.hasAttribute("data-agent-avatar-pill") ? "sm" : "");
      });
      setMsg(handleMsg, "Profile updated.", "ok");
      S.toast("Profile updated.", "ok");
    } catch (err) {
      setMsg(handleMsg, err.message || "Could not update the profile.", "bad");
    } finally {
      handleSubmit.disabled = false;
    }
  });

  passwordForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    const current = currentEl.value;
    const next = newEl.value;
    if (!current) {
      setMsg(passwordMsg, "Enter your current password.", "bad");
      currentEl.focus();
      return;
    }
    if (next.length < 8) {
      setMsg(passwordMsg, "The new password needs at least 8 characters.", "bad");
      newEl.focus();
      return;
    }
    passwordSubmit.disabled = true;
    setMsg(passwordMsg, "", "");
    try {
      const data = await S.api("/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      currentEl.value = "";
      newEl.value = "";
      setMsg(passwordMsg, data.message || "Password updated.", "ok");
      S.toast("Password updated.", "ok");
    } catch (err) {
      setMsg(passwordMsg, err.message || "Could not update the password.", "bad");
    } finally {
      passwordSubmit.disabled = false;
    }
  });

  const signout = document.querySelector("[data-account-signout]");
  if (signout) {
    signout.addEventListener("click", function () {
      if (!window.confirm("Sign out of Skeler Labs on this device?")) return;
      signout.disabled = true;
      S.logout();
    });
  }

  fillCountries();
  hydrateIdentity();
  renderMembership();
  renderEmailCard();
  renderPhoneCard();

  (async function load() {
    profileEl.innerHTML = '<div class="skel" style="height:280px"></div>';
    progressEl.innerHTML = '<div class="skel" style="height:140px"></div>';
    const results = await Promise.allSettled([
      S.api("/api/profile"),
      S.api("/api/stats"),
      S.api("/api/auth/me"),
      S.api("/api/avatars"),
      S.api("/api/plans"),
    ]);
    if (results[1].status === "fulfilled") S.state.stats = results[1].value;
    if (results[4].status === "fulfilled") {
      S.state.plans = (results[4].value && results[4].value.items) || [];
    }
    if (results[2].status === "fulfilled" && results[2].value.user) {
      user = results[2].value.user;
      S.updateUser(user);
      hydrateIdentity();
    }
    renderMembership();
    renderEmailCard();
    renderPhoneCard();
    if (results[3].status === "fulfilled") {
      avatars = (results[3].value && results[3].value.items) || [];
    }
    renderAvatarPicker();
    if (results[0].status === "fulfilled") {
      renderProfile(results[0].value);
      renderProgress(results[0].value);
    } else {
      profileEl.innerHTML = S.emptyState("server", "Profile unavailable",
        results[0].reason && results[0].reason.message ? results[0].reason.message : "The API did not respond.", "");
      progressEl.innerHTML = "";
      S.icons(profileEl);
    }
  })();
})();
