/* ==========================================================================
   Skeler Labs — upgrade.js
   Four-tier pricing (Free / Pro / Squad / Advance Labs), manual receipt
   verification, voucher redemption, squad invite codes and the account's own history.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("upgrade", { public: true });

  // The page is itself the upgrade destination, so the global chrome CTA adds
  // nothing here.
  document.querySelectorAll("[data-upgrade-cta]").forEach(function (el) {
    el.hidden = true;
  });

  const statusEl = document.querySelector("[data-upgrade-status]");
  const planEl = document.querySelector("[data-plan-card]");
  const uploadEl = document.querySelector("[data-upload-card]");
  const voucherEl = document.querySelector("[data-voucher-card]");
  const historyEl = document.querySelector("[data-history-card]");
  const helpLink = document.querySelector("[data-whatsapp-link]");

  let user = S.currentUser();
  let plans = [];
  let selectedTier = "pro";
  let previewUrl = "";
  let squadInvites = [];
  let appliedDiscount = null;

  if (helpLink) {
    helpLink.href = S.whatsappUrl("Hi Skeler Labs — I need help activating Pro, Squad or Advance Labs access.");
  }

  function planFor(tier) {
    return plans.filter(function (p) { return p.slug === tier; })[0] || S.planBySlug(tier);
  }

  function money(amount) {
    return S.dualPrice(amount);
  }

  function stateOf(account) {
    if (!account) return { key: "guest", label: "Guest", note: "Sign in to redeem a voucher or upload a receipt." };
    if (account.role === "admin") {
      return { key: "admin", label: "Administrator", note: "Every lab, monthly drop and premium machine is already open." };
    }
    if (account.paymentStatus === "pending") {
      return {
        key: "pending",
        label: "Payment under review",
        note: "An operator is checking your receipt. Your tier changes the moment it is approved.",
      };
    }
    const tier = S.currentTier(account);
    const expires = account.subscriptionEndsAt || account.planExpiresAt;
    const expired = Boolean(expires && new Date(expires).getTime() <= Date.now());
    if (tier === "squad") {
      return {
        key: "premium",
        label: "Squad active",
        note: "Pro access plus two friend codes. Renewing stacks another 30 days on the current expiry.",
        expiry: expires || "",
      };
    }
    if (tier === "advance" && !expired) {
      return {
        key: "premium",
        label: "Advance Labs active",
        note: "Advance Labs and Enterprise Environments are unlocked. Billed separately from Pro and Squad.",
        expiry: expires || "",
      };
    }
    if (tier === "pro" && !expired) {
      return {
        key: "premium",
        label: "Pro active",
        note: "Renews automatically when another month is added. Receipts stack on the current expiry.",
        expiry: expires || "",
      };
    }
    if (expired) {
      return {
        key: "expired",
        label: "Expired",
        note: "The membership window has closed. Renew to reopen early drops and the retired archive.",
        expiry: expires || "",
      };
    }
    return { key: "free", label: "Free operator", note: "Every lab opens after its public window. Pro moves you to drop day." };
  }

  function renderStatus() {
    if (!statusEl) return;
    const state = stateOf(user);
    const iconName = state.key === "premium" || state.key === "admin" ? "key" : state.key === "guest" ? "fingerprint" : "lock";
    const action = !user
      ? '<a class="btn btn-primary btn-sm" href="' + S.loginPath() + '">Sign in</a>'
      : S.currentTier(user) !== "free"
        ? '<a class="btn btn-sm" href="account.html">Membership details</a>'
        : '<a class="btn btn-primary btn-sm" href="#pay-title">' + S.icon("key") + "Choose a plan</a>";

    statusEl.innerHTML =
      '<div class="upgrade-status-inner is-' + state.key + '">' +
        '<span class="upgrade-status-icon">' + S.icon(iconName) + "</span>" +
        '<div class="upgrade-status-copy">' +
          '<span class="eyebrow">Account <span class="slash">/</span> ' +
            (user ? S.escape(user.handle) : "Session") + "</span>" +
          "<strong>" + S.escape(state.label) + "</strong>" +
          "<span>" + S.escape(state.note) + "</span>" +
        "</div>" +
        (state.expiry
          ? '<div class="upgrade-status-meta"><span>Expires</span><strong>' +
              S.escape(S.shortDate(state.expiry)) + "</strong></div>"
          : "") +
        action +
      "</div>";
    S.icons(statusEl);
  }

  /* --------------------------------------------------------------- tiers */

  const FREE_FEATURES = [
    "Every lab after its public window",
    "Next-Monday unlocks for new drops",
    "Hints and artifacts included",
    "Dedicated lab machines on paid plans",
  ];

  function featureList(features) {
    return '<ul class="tier-features">' + (features || []).map(function (feature) {
      return "<li>" + S.icon("check") + S.escape(feature) + "</li>";
    }).join("") + "</ul>";
  }

  function tierCard(tier) {
    const current = S.currentTier(user) === tier && Boolean(user);
    const selected = selectedTier === tier;
    const classes = ["tier-card"];
    if (selected) classes.push("is-selected");
    if (current) classes.push("is-current");

    let name = "Free";
    let price = '<span class="tier-price">$0<small> / month</small></span>';
    let desc = "The public lab archive, on the weekly Monday drop.";
    let features = FREE_FEATURES;
    let badge = '<span class="tier-badge">Entry</span>';

    if (tier !== "free") {
      const plan = planFor(tier);
      if (!plan) return "";
      name = plan.name;
      const cost = Number(plan.pricePkr) || 0;
      const period = Number(plan.periodDays) === 30 ? "month" : (Number(plan.periodDays) || 30) + " days";
      price =
        '<span class="tier-price">' + S.usdPrice(cost) + "<small> / " + period + "</small></span>" +
        '<span class="tier-pkr">' + S.pkrPrice(cost) + " / " + period + "</span>";
      desc = plan.tagline || "Every lab on drop day.";
      features = plan.features || [];
      badge = tier === "squad"
        ? '<span class="tier-badge">Team</span>'
        : tier === "advance"
          ? '<span class="tier-badge">Advanced</span>'
          : '<span class="tier-badge">Popular</span>';
    }

    const state = current ? "Current plan" : selected ? "Selected" : tier === "free" ? "Included" : "Select";
    const open = tier === "free"
      ? '<div class="' + classes.join(" ") + '">'
      : '<button type="button" class="' + classes.join(" ") + '" data-tier="' + tier + '">';
    const close = tier === "free" ? "</div>" : "</button>";

    return (
      open +
        '<div class="tier-top"><span class="tier-name">' + S.escape(name) + "</span>" + badge + "</div>" +
        price +
        '<p class="tier-desc">' + S.escape(desc) + "</p>" +
        featureList(features) +
        '<span class="tier-state" data-tier-state="' + tier + '">' + state + "</span>" +
      close
    );
  }

  function renderPlan() {
    if (!planEl) return;
    planEl.setAttribute("aria-busy", "false");
    planEl.innerHTML =
      '<div class="card-head"><h2>Membership tiers</h2><span>Monthly · manual verification</span></div>' +
      '<div class="tier-grid">' + tierCard("free") + tierCard("pro") + tierCard("squad") + tierCard("advance") + "</div>" +
      '<p class="plan-note">' + S.icon("info") +
        "One membership per account. Advance Labs is a separate subscription for advanced Linux-environment labs and " +
        "Enterprise Environments (big-tech architecture copies), and does not unlock Pro labs; Pro and Squad do not unlock Advance Labs. " +
        "Squad codes go to friends at sign-up and each grants 30 days of Pro. " +
        "US or Canada operators get 7 days of Pro free by verifying a phone number. " +
        "Receipt screenshots are deleted after three business days; refunds are only possible within 48 hours." +
      "</p>";
    S.icons(planEl);

    planEl.querySelectorAll("[data-tier]").forEach(function (button) {
      button.addEventListener("click", function () {
        selectedTier = button.getAttribute("data-tier") || "pro";
        resetDiscount();
        paintTierSelection();
        renderPayment();
        updateUploadTier();
      });
    });
    renderPayment();
  }

  function paintTierSelection() {
    if (!planEl) return;
    const current = S.currentTier(user);
    planEl.querySelectorAll("[data-tier]").forEach(function (card) {
      const tier = card.getAttribute("data-tier");
      card.classList.toggle("is-selected", tier === selectedTier);
      const state = card.querySelector("[data-tier-state]");
      if (state) {
        state.textContent = tier === current ? "Current plan" : tier === selectedTier ? "Selected" : "Select";
      }
    });
  }

  /* ------------------------------------------------------------- payment */

  function renderPayment() {
    const plan = planFor(selectedTier);
    if (!plan) return;
    const qr = plan.paymentQr || "assets/img/payment-qr.webp";
    const till = plan.paymentTill || "860008826";
    const figure = document.querySelector(".payment-qr");
    const img = document.querySelector("[data-payment-qr]");
    if (img) {
      if (qr) {
        img.src = qr;
        img.hidden = false;
        if (figure) figure.hidden = false;
      } else {
        img.hidden = true;
        if (figure) figure.hidden = true;
      }
    }
    document.querySelectorAll("[data-payment-till]").forEach(function (el) {
      el.textContent = till;
    });
    const methodEl = document.querySelector("[data-payment-method]");
    if (methodEl) methodEl.textContent = plan.name + " · QR · Till · Bank transfer";
    const noteEl = document.querySelector("[data-payment-note]");
    if (noteEl) {
      noteEl.textContent = plan.paymentNote ||
        "Only the payment screenshot is collected. Card numbers, PINs and banking passwords never reach Skeler Labs.";
    }
    updateQuote();
  }

  function selectedMonths() {
    const select = document.querySelector("[data-proof-months]");
    const value = select ? parseInt(select.value, 10) : 1;
    return value >= 1 && value <= 24 ? value : 1;
  }

  function resetDiscount() {
    appliedDiscount = null;
    const note = uploadEl && uploadEl.querySelector("[data-proof-discount-note]");
    if (note) {
      note.hidden = true;
      note.innerHTML = "";
    }
    const input = uploadEl && uploadEl.querySelector("[data-proof-discount]");
    if (input) input.value = "";
  }

  function renderDiscountNote() {
    const note = uploadEl && uploadEl.querySelector("[data-proof-discount-note]");
    if (!note) return;
    if (!appliedDiscount) {
      note.hidden = true;
      note.innerHTML = "";
      return;
    }
    note.hidden = false;
    note.innerHTML =
      "<span>" + S.icon("check") + " Code <strong>" + S.escape(appliedDiscount.code) +
        "</strong> saves " + money(appliedDiscount.discountPkr) + "</span>" +
      '<button type="button" class="btn btn-sm btn-ghost" data-proof-discount-remove>Remove</button>';
    S.icons(note);
  }

  function updateQuote() {
    const plan = planFor(selectedTier);
    if (!plan) return;
    const months = selectedMonths();
    const base = (Number(plan.pricePkr) || 0) * months;
    const label = months === 1 ? "1 month" : months + " months";
    const quote = appliedDiscount && appliedDiscount.months === months ? appliedDiscount : null;
    const total = quote ? quote.totalPkr : base;
    const line = document.querySelector("[data-payment-price-line]");
    if (line) {
      line.innerHTML = quote
        ? "<s>" + money(base) + "</s> " + money(total) + " for " + label + " of " + S.escape(plan.name) +
          " <em>" + S.escape(quote.code) + "</em>"
        : S.escape(money(total)) + " for " + label + " of " + S.escape(plan.name);
    }
    const amount = document.querySelector("[data-proof-amount]");
    if (amount) {
      amount.innerHTML = quote
        ? "<s>" + money(base) + "</s> " + money(total) +
          " <em>" + S.escape(quote.code) + " · −" + money(quote.discountPkr) + "</em>"
        : money(total) + " · " + label;
    }
  }

  async function applyDiscount(rawCode) {
    const note = uploadEl && uploadEl.querySelector("[data-proof-discount-note]");
    const input = uploadEl && uploadEl.querySelector("[data-proof-discount]");
    const button = uploadEl && uploadEl.querySelector("[data-proof-discount-apply]");
    const msg = uploadEl && uploadEl.querySelector("[data-proof-msg]");
    const code = String(rawCode || (input ? input.value : "") || "").toUpperCase().trim();
    if (!code) {
      if (msg) setMsg(msg, "Enter a discount code first.", "bad");
      return;
    }
    if (button) {
      button.disabled = true;
      button.textContent = "Checking…";
    }
    try {
      const data = await S.api("/api/upgrade/discount", {
        method: "POST",
        body: JSON.stringify({ code: code, planTier: selectedTier, months: selectedMonths() }),
      });
      appliedDiscount = data.quote || null;
      if (input && appliedDiscount) input.value = appliedDiscount.code;
      renderDiscountNote();
      updateQuote();
      if (msg) setMsg(msg, "", "");
    } catch (err) {
      appliedDiscount = null;
      if (note) renderDiscountNote();
      updateQuote();
      if (msg) setMsg(msg, err.message || "That code could not be applied.", "bad");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = "Apply code";
      }
    }
  }

  function updateUploadTier() {
    const plan = planFor(selectedTier);
    const label = uploadEl && uploadEl.querySelector("[data-upload-tier]");
    if (label && plan) label.textContent = plan.name;
    updateQuote();
  }

  /* --------------------------------------------------------------- forms */

  function authPanel(title, text) {
    return (
      '<div class="card-head"><h2>' + S.escape(title) + "</h2><span>Sign-in required</span></div>" +
      '<div class="upgrade-auth">' +
        '<span class="upgrade-auth-icon">' + S.icon("lock") + "</span>" +
        "<p>" + S.escape(text) + "</p>" +
        '<a class="btn btn-primary" href="' + S.loginPath() + '">' + S.icon("fingerprint") +
          "Sign in to continue</a>" +
      "</div>"
    );
  }

  // Payment is gated on a confirmed address: approval and refund notices go
  // there, so a typo would leak them to a stranger.
  function verifyPanel() {
    return (
      '<div class="card-head"><h2>Upload payment proof</h2><span>Verification required</span></div>' +
      '<div class="upgrade-auth">' +
        '<span class="upgrade-auth-icon">' + S.icon("shield") + "</span>" +
        "<p>Confirm <strong>" + S.escape(user.email) + "</strong> before paying. Receipts, approval " +
          "notices and refund instructions are sent to that address.</p>" +
        '<button class="btn btn-primary" type="button" data-proof-verify>' + S.icon("receipt") +
          "Send verification link</button>" +
        '<a class="btn btn-sm btn-ghost" href="account.html#email-verification">Review account email</a>' +
      "</div>" +
      '<div class="form-msg" data-proof-verify-msg role="status"></div>'
    );
  }

  function wireVerifyPanel() {
    const button = uploadEl.querySelector("[data-proof-verify]");
    const msg = uploadEl.querySelector("[data-proof-verify-msg]");
    if (!button) return;
    button.addEventListener("click", async function () {
      button.disabled = true;
      setMsg(msg, "Sending the verification link…", "");
      try {
        const data = await S.api("/api/auth/verification/resend", { method: "POST" });
        setMsg(msg, data.message || "Verification email sent. Check your inbox and spam folder.", "ok");
        button.textContent = "Link sent";
      } catch (err) {
        button.disabled = false;
        setMsg(msg, err.message || "Could not send the verification email.", "bad");
      }
    });
  }

  function renderVoucher() {
    if (!voucherEl) return;
    voucherEl.setAttribute("aria-busy", "false");
    if (!user) {
      voucherEl.innerHTML = authPanel("Redeem a voucher",
        "Vouchers are attached to an account. Sign in so the months land on the right operator.");
      return;
    }
    voucherEl.innerHTML =
      '<div class="card-head"><h2>Redeem a voucher</h2><span>Instant activation</span></div>' +
      '<form class="voucher-form" data-voucher-form novalidate>' +
        '<label class="field">' +
          '<span class="field-label">Voucher code</span>' +
          '<input type="text" name="code" placeholder="SKELER-XXXX-XXXX" maxlength="40" ' +
            'autocomplete="off" spellcheck="false" required data-voucher-input>' +
          '<span class="field-help">Codes are case-insensitive and can be used once per account.</span>' +
        "</label>" +
        '<button class="btn btn-primary btn-block" type="submit" data-voucher-submit>' +
          S.icon("key") + "Redeem voucher</button>" +
        '<div class="form-msg" data-voucher-msg role="status"></div>' +
      "</form>" +
      '<p class="voucher-foot">Adding another code extends the current expiry instead of resetting it.</p>';
    S.icons(voucherEl);
    wireVoucher();
  }

  function renderUpload() {
    if (!uploadEl) return;
    appliedDiscount = null;
    uploadEl.setAttribute("aria-busy", "false");
    if (!user) {
      uploadEl.innerHTML = authPanel("Verify a payment",
        "Payments are verified against an account. Sign in before attaching the receipt.");
      return;
    }
    // The receipt grants access and carries refund instructions, so the address
    // it is mailed to must already belong to this operator.
    if (!user.emailVerifiedAt) {
      uploadEl.innerHTML = verifyPanel();
      wireVerifyPanel();
      return;
    }
    const months = [1, 2, 3, 6, 12].map(function (n) {
      return '<option value="' + n + '">' + n + " " + (n === 1 ? "month" : "months") + "</option>";
    }).join("");
    const plan = planFor(selectedTier);
    uploadEl.innerHTML =
      '<div class="card-head"><h2>Upload payment proof</h2><span data-upload-tier>' +
        S.escape(plan ? plan.name : "Pro Access") + "</span></div>" +
      '<form class="proof-form" data-proof-form novalidate>' +
        '<div class="field-row three">' +
          '<label class="field"><span class="field-label">Months</span>' +
            '<select name="months" data-proof-months>' + months + "</select></label>" +
          '<label class="field"><span class="field-label">Paid with</span>' +
            '<select name="method" data-proof-method>' +
              '<option value="qr">QR scan (PKR)</option>' +
              '<option value="till">Till / counter (PKR)</option>' +
              '<option value="transfer">Bank transfer (USD)</option>' +
              '<option value="other">Other</option>' +
            "</select></label>" +
          '<label class="field"><span class="field-label">Reference <span class="field-opt">optional</span></span>' +
            '<input type="text" name="reference" maxlength="120" placeholder="Transaction ID" ' +
              'autocomplete="off" data-proof-reference></label>' +
        "</div>" +
        '<label class="field"><span class="field-label">Discount code <span class="field-opt">optional</span></span>' +
          '<span class="discount-entry">' +
            '<input type="text" name="discount" maxlength="40" placeholder="LAUNCH20" autocomplete="off" ' +
              'spellcheck="false" data-proof-discount>' +
            '<button class="btn btn-sm" type="button" data-proof-discount-apply>Apply code</button>' +
          "</span>" +
          '<span class="field-help">The amount below updates before you pay.</span>' +
        "</label>" +
        '<p class="discount-note" data-proof-discount-note hidden></p>' +
        '<label class="field"><span class="field-label">Receipt screenshot</span>' +
          '<input type="file" name="screenshot" accept="image/png,image/jpeg,image/webp" required data-proof-file>' +
          '<span class="field-help">PNG, JPEG or WebP · up to 5 MB · deleted after 3 business days.</span>' +
        "</label>" +
        '<div class="proof-preview" data-proof-preview hidden>' +
          '<img alt="Selected payment receipt preview" data-proof-preview-img>' +
          '<button class="btn btn-sm btn-ghost" type="button" data-proof-clear>Remove</button>' +
        "</div>" +
        '<label class="field"><span class="field-label">Note <span class="field-opt">optional</span></span>' +
          '<textarea name="note" rows="2" maxlength="500" placeholder="Anything the reviewer should know" ' +
            'data-proof-note></textarea></label>' +
        '<p class="proof-policy">Screenshots delete after 3 business days. ' +
          "Refunds are only possible within 48 hours of the payment.</p>" +
        '<div class="proof-submit-row">' +
          '<span class="proof-amount" data-proof-amount></span>' +
          '<button class="btn btn-primary" type="submit" data-proof-submit>' +
            S.icon("download") + "Submit receipt</button>" +
        "</div>" +
        '<div class="form-msg" data-proof-msg role="status"></div>' +
      "</form>";
    S.icons(uploadEl);
    updateQuote();
    wireUpload();
  }

  function statusTag(status) {
    const map = {
      pending: { label: "Pending review", cls: "is-pending" },
      approved: { label: "Approved", cls: "is-approved" },
      rejected: { label: "Rejected", cls: "is-rejected" },
    };
    return map[status] || { label: status || "Unknown", cls: "" };
  }

  function tierLabel(tier) {
    if (tier === "advance") return "Advance Labs";
    if (tier === "squad") return "Squad";
    if (tier === "pro") return "Pro";
    return "Free";
  }

  function renderInvites() {
    if (!squadInvites.length) return "";
    return (
      '<div class="history-invites">' +
        '<div class="card-head"><h2>Squad codes</h2><span>' +
          squadInvites.length + " " + S.plural(squadInvites.length, "code") + "</span></div>" +
        '<div class="upgrade-queue-codes">' +
          squadInvites.map(function (invite) {
            return "<code>" + S.escape(invite.code) + "</code>" +
              (invite.redeemedAt
                ? '<span class="upgrade-queue-tag">Used</span>'
                : '<span class="upgrade-queue-tag is-squad">Open</span>');
          }).join("") +
        "</div>" +
        '<p class="voucher-foot">Share these at sign-up. Each unused code grants 30 days of Pro to one friend.</p>' +
      "</div>"
    );
  }

  function renderHistory(items) {
    if (!historyEl) return;
    historyEl.setAttribute("aria-busy", "false");
    if (!user) {
      historyEl.innerHTML = authPanel("Your submissions",
        "Sign in to see the status of every upgrade request on your account.");
      const span = historyEl.querySelector(".card-head span");
      if (span) span.textContent = "Private";
      return;
    }
    const invites = renderInvites();
    if (!items || !items.length) {
      historyEl.innerHTML =
        '<div class="card-head"><h2>Your submissions</h2><span>Last 20</span></div>' +
        '<div class="history-empty">' + S.icon("clock") +
          "<p>No upgrade requests yet. Choose Pro, Squad or Advance Labs, upload a receipt and it appears here while it waits for review.</p>" +
        "</div>" + invites;
      S.icons(historyEl);
      return;
    }
    historyEl.innerHTML =
      '<div class="card-head"><h2>Your submissions</h2><span>' +
        items.length + " " + S.plural(items.length, "request") + "</span></div>" +
      '<div class="history-list">' +
        items.map(function (item) {
          const tag = statusTag(item.status);
          const method = String(item.method || "qr").toUpperCase();
          return (
            '<article class="proof-item">' +
              '<div class="proof-top">' +
                '<span class="proof-status ' + tag.cls + '">' + S.escape(tag.label) + "</span>" +
                '<span class="proof-amount">' + money(item.amountPkr) + "</span>" +
              "</div>" +
              '<div class="proof-meta">' +
                "<span>" + tierLabel(item.planTier) + " · " + item.months + " " +
                  S.plural(item.months, "month") + " · " + S.escape(method) + "</span>" +
                "<span>" + S.escape(S.shortDate(item.createdAt)) + "</span>" +
              "</div>" +
              (item.reference ? '<p class="proof-ref">Ref <code>' + S.escape(item.reference) + "</code></p>" : "") +
              (item.reviewNote ? '<p class="proof-review">' + S.escape(item.reviewNote) + "</p>" : "") +
              '<p class="proof-policy">' +
                (item.purgedAt
                  ? "Screenshot deleted " + S.shortDate(item.purgedAt) + " (3-business-day retention)."
                  : "Screenshot deletes " + S.shortDateTime(item.purgeAfter) + ".") +
                (item.refundOpen
                  ? " Refund window open until " + S.shortDateTime(item.refundDeadline) + "."
                  : " Refund window closed (48 hours after payment).") +
              "</p>" +
            "</article>"
          );
        }).join("") +
      "</div>" +
      invites;
    S.icons(historyEl);
  }

  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "form-msg" + (text ? " show" : "") + (kind ? " " + kind : "");
  }

  /* ------------------------------------------------------------- vouchers */

  function wireVoucher() {
    const form = voucherEl.querySelector("[data-voucher-form]");
    const input = voucherEl.querySelector("[data-voucher-input]");
    const button = voucherEl.querySelector("[data-voucher-submit]");
    const msg = voucherEl.querySelector("[data-voucher-msg]");
    if (!form) return;

    input.addEventListener("input", function () {
      input.value = input.value.toUpperCase();
    });

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const code = (input.value || "").trim().toUpperCase();
      if (!code) {
        setMsg(msg, "Enter a voucher code first.", "bad");
        input.focus();
        return;
      }
      button.disabled = true;
      setMsg(msg, "", "");
      try {
        const data = await S.api("/api/upgrade/voucher", {
          method: "POST",
          body: JSON.stringify({ code: code }),
        });
        if (data.user) {
          user = data.user;
          S.updateUser(user);
        }
        renderStatus();
        renderPlan();
        setMsg(msg, data.message || "Voucher redeemed.", "ok");
        input.value = "";
        S.toast("Voucher redeemed — membership is active.", "ok");
        S.emitProgress();
      } catch (err) {
        setMsg(msg, err.message || "That voucher could not be redeemed.", "bad");
      } finally {
        button.disabled = false;
      }
    });
  }

  /* -------------------------------------------------------------- uploads */

  function clearPreview() {
    const wrap = uploadEl.querySelector("[data-proof-preview]");
    const img = uploadEl.querySelector("[data-proof-preview-img]");
    const field = uploadEl.querySelector("[data-proof-file]");
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = "";
    }
    if (img) img.removeAttribute("src");
    if (wrap) wrap.hidden = true;
    if (field) field.value = "";
  }

  function showPreview(file) {
    const wrap = uploadEl.querySelector("[data-proof-preview]");
    const img = uploadEl.querySelector("[data-proof-preview-img]");
    if (!wrap || !img || !file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    img.src = previewUrl;
    wrap.hidden = false;
  }

  function wireUpload() {
    const form = uploadEl.querySelector("[data-proof-form]");
    if (!form) return;
    const months = uploadEl.querySelector("[data-proof-months]");
    const fileInput = uploadEl.querySelector("[data-proof-file]");
    const button = uploadEl.querySelector("[data-proof-submit]");
    const msg = uploadEl.querySelector("[data-proof-msg]");
    const clear = uploadEl.querySelector("[data-proof-clear]");

    months.addEventListener("change", function () {
      updateQuote();
      if (appliedDiscount) applyDiscount(appliedDiscount.code);
    });

    const applyBtn = uploadEl.querySelector("[data-proof-discount-apply]");
    if (applyBtn) applyBtn.addEventListener("click", function () { applyDiscount(); });
    const discountInput = uploadEl.querySelector("[data-proof-discount]");
    if (discountInput) {
      discountInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          applyDiscount();
        }
      });
    }
    form.addEventListener("click", function (event) {
      if (event.target.closest("[data-proof-discount-remove]")) {
        resetDiscount();
        updateQuote();
        setMsg(msg, "", "");
      }
    });

    fileInput.addEventListener("change", function () {
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        clearPreview();
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        setMsg(msg, "That file is larger than 5 MB. Compress the screenshot and try again.", "bad");
        clearPreview();
        return;
      }
      if (["image/png", "image/jpeg", "image/webp"].indexOf(file.type) === -1) {
        setMsg(msg, "Receipts must be a PNG, JPEG or WebP image.", "bad");
        clearPreview();
        return;
      }
      setMsg(msg, "", "");
      showPreview(file);
    });

    if (clear) clear.addEventListener("click", clearPreview);

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        setMsg(msg, "Attach the payment screenshot before submitting.", "bad");
        fileInput.focus();
        return;
      }

      const body = new FormData();
      body.append("planTier", selectedTier);
      body.append("months", String(selectedMonths()));
      body.append("method", form.querySelector("[data-proof-method]").value);
      body.append("reference", form.querySelector("[data-proof-reference]").value.trim());
      body.append("note", form.querySelector("[data-proof-note]").value.trim());
      if (appliedDiscount) body.append("discount", appliedDiscount.code);
      body.append("screenshot", file);

      const original = button.innerHTML;
      button.disabled = true;
      button.textContent = "Uploading…";
      setMsg(msg, "", "");
      try {
        const data = await S.api("/api/subscription/request-upgrade", { method: "POST", body: body });
        setMsg(msg, data.message || "Receipt received. An operator will verify it shortly.", "ok");
        S.toast("Upgrade request submitted for review.", "ok");
        clearPreview();
        form.reset();
        resetDiscount();
        updateQuote();
        loadHistory();
      } catch (err) {
        if (err && err.code === "email_unverified") {
          // The cached session can be older than the server state; refresh and
          // show the verification gate instead of a dead upload form.
          try {
            const me = await S.api("/api/auth/me");
            if (me && me.user) {
              user = me.user;
              S.updateUser(user);
            }
          } catch (_) { /* keep the cached user */ }
          renderUpload();
          return;
        }
        if (err && err.code === "upgrade_pending") {
          S.toast("You already have a request under review.", "warn");
        }
        if (err && err.code === "discount_invalid") {
          resetDiscount();
          updateQuote();
        }
        setMsg(msg, err.message || "The receipt could not be uploaded. Try again.", "bad");
      } finally {
        button.disabled = false;
        button.innerHTML = original;
        S.icons(button);
      }
    });
  }

  /* ---------------------------------------------------------------- boot */

  async function loadHistory() {
    if (!user) {
      renderHistory([]);
      return;
    }
    try {
      const data = await S.api("/api/subscription/requests");
      squadInvites = (data && data.squadInvites) || [];
      if (data && data.tier) {
        // Keep the cached session aligned with the server's tier view.
        user = Object.assign({}, user, { planTier: data.tier, paymentStatus: data.paymentStatus });
      }
      renderStatus();
      renderHistory((data && data.items) || []);
    } catch (err) {
      renderHistory([]);
    }
  }

  async function boot() {
    const results = await Promise.allSettled([
      S.api("/api/plans"),
      user ? S.api("/api/auth/me") : Promise.resolve(null),
    ]);

    if (results[0].status === "fulfilled") {
      plans = (results[0].value && results[0].value.items) || [];
      S.state.plans = plans;
    }
    if (results[1] && results[1].status === "fulfilled" && results[1].value && results[1].value.user) {
      user = results[1].value.user;
      S.updateUser(user);
    }

    const current = S.currentTier(user);
    selectedTier = current === "free" ? "pro" : current;

    renderPlan();
    renderStatus();
    renderVoucher();
    renderUpload();
    renderHistory([]);
    loadHistory();
  }

  renderStatus();
  renderVoucher();
  renderUpload();

  const tillCopy = document.querySelector("[data-till-copy]");
  if (tillCopy) {
    tillCopy.addEventListener("click", function () {
      const plan = planFor(selectedTier);
      const till = plan && plan.paymentTill ? plan.paymentTill : "860008826";
      S.copyText(till).then(function () {
        S.toast("Till ID copied.", "ok");
      }).catch(function () {
        S.toast("Could not copy the till ID.", "warn");
      });
    });
  }

  const bank = S.bankTransfer();
  document.querySelectorAll("[data-bank-account]").forEach(function (el) { el.textContent = bank.accountNumber; });
  document.querySelectorAll("[data-bank-iban]").forEach(function (el) { el.textContent = bank.iban; });
  document.querySelectorAll("[data-bank-swift]").forEach(function (el) { el.textContent = bank.swift; });
  S.wireBankCopy(document);

  boot();
})();
