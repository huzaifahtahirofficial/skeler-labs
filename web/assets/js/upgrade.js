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
    const statusIcon = state.key === "admin"
      ? S.emoji("staff")
      : state.key === "premium"
        ? S.emoji("ticket")
        : state.key === "expired"
          ? S.emoji("alert")
          : state.key === "pending"
            ? S.emoji("pending")
            : S.icon(state.key === "guest" ? "fingerprint" : "lock");
    const action = !user
      ? '<a class="btn btn-primary btn-sm" href="' + S.loginPath() + '">Sign in</a>'
      : S.currentTier(user) !== "free"
        ? '<a class="btn btn-sm" href="account.html">Membership details</a>'
        : '<a class="btn btn-primary btn-sm" href="#pay-title">' + S.icon("key") + "Choose a plan</a>";

    statusEl.innerHTML =
      '<div class="upgrade-status-inner is-' + state.key + '">' +
        '<span class="upgrade-status-icon">' + statusIcon + "</span>" +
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
    "Academy access",
    "Limited simple web labs",
    "Sample lab after email verification",
    "Paid labs unlock on the weekly Monday drop",
  ];

  function featureList(features) {
    return '<ul class="tier-features">' + (features || []).map(function (feature) {
      return "<li>" + S.emoji("verified") + S.escape(feature) + "</li>";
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
        '<span class="tier-price">$' + S.formatCount(S.planUsd(plan)) + "<small> / " + period + "</small></span>" +
        '<span class="tier-pkr">' + S.pkrPrice(cost) + " / " + period + "</span>";
      desc = plan.tagline || "Every lab on drop day.";
      features = plan.features || [];
      badge = tier === "squad"
        ? '<span class="tier-badge">' + S.emoji("boost") + "Team</span>"
        : tier === "advance"
          ? '<span class="tier-badge">' + S.emoji("neon") + "Advanced</span>"
          : '<span class="tier-badge">' + S.emoji("cheer") + "Popular</span>";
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
        "Pro includes 40 machine-hours per month, a priority queue, 90-minute sessions and new labs on drop day. " +
        "Squad includes 3 accounts on Pro plus two invite codes for friends at sign-up. " +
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
    const baseLabel = S.dualMoney(S.planUsd(plan) * months, base);
    const label = months === 1 ? "1 month" : months + " months";
    const quote = appliedDiscount && appliedDiscount.months === months ? appliedDiscount : null;
    const total = quote ? quote.totalPkr : base;
    const totalLabel = quote ? money(total) : baseLabel;
    const line = document.querySelector("[data-payment-price-line]");
    if (line) {
      line.innerHTML = quote
        ? "<s>" + baseLabel + "</s> " + totalLabel + " for " + label + " of " + S.escape(plan.name) +
          " <em>" + S.escape(quote.code) + "</em>"
        : S.escape(totalLabel) + " for " + label + " of " + S.escape(plan.name);
    }
    const amount = document.querySelector("[data-proof-amount]");
    if (amount) {
      amount.innerHTML = quote
        ? "<s>" + baseLabel + "</s> " + totalLabel +
          " <em>" + S.escape(quote.code) + " · −" + money(quote.discountPkr) + "</em>"
        : totalLabel + " · " + label;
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

  /* ---------------------------------------------------------- machine hunts */

  const huntEl = document.querySelector("[data-hunt-card]");
  const trustEl = document.querySelector("[data-trust-card]");

  let huntEvents = [];
  let myHuntSeats = [];
  let trustApplication = null;
  let trustLoaded = false;

  function durationLabel(minutes) {
    const total = Number(minutes) || 120;
    const hours = Math.floor(total / 60);
    const rest = total % 60;
    if (!hours) return total + " minutes";
    const head = hours + " " + S.plural(hours, "hour");
    return rest ? head + " " + rest + " min" : head;
  }

  function huntGate() {
    if (!user) {
      return (
        '<div class="upgrade-auth">' +
          '<span class="upgrade-auth-icon">' + S.icon("lock") + "</span>" +
          "<p>Sign in to book a hunt seat. Seats are tied to the account that will run the lab.</p>" +
          '<a class="btn btn-primary btn-sm" href="' + S.loginPath() + '">' + S.icon("fingerprint") +
            "Sign in</a>" +
        "</div>"
      );
    }
    if (!user.emailVerifiedAt) {
      return (
        '<div class="upgrade-auth">' +
          '<span class="upgrade-auth-icon">' + S.icon("shield") + "</span>" +
          "<p>Confirm your email address before booking a hunt seat. Receipts and certificates go there.</p>" +
          '<a class="btn btn-primary btn-sm" href="account.html#email-verification">' +
            S.icon("receipt") + "Review account email</a>" +
        "</div>"
      );
    }
    return "";
  }

  function renderHuntEvent(item) {
    const price = S.dualMoney(item.priceUsd, item.pricePkr);
    const gate = huntGate();
    const bookForm =
      '<form class="hunt-book-form" data-hunt-form="' + S.escape(item.id) + '" novalidate hidden>' +
        '<div class="field-row three">' +
          '<label class="field"><span class="field-label">Paid with</span>' +
            '<select name="method" data-hunt-method>' +
              '<option value="qr">QR scan (PKR)</option>' +
              '<option value="till">Till / counter (PKR)</option>' +
              '<option value="transfer">Bank transfer (USD)</option>' +
              '<option value="other">Other</option>' +
            "</select></label>" +
          '<label class="field"><span class="field-label">Reference <span class="field-opt">optional</span></span>' +
            '<input type="text" name="reference" maxlength="120" placeholder="Transaction ID" ' +
              'autocomplete="off" data-hunt-reference></label>' +
          '<label class="field"><span class="field-label">Note <span class="field-opt">optional</span></span>' +
            '<input type="text" name="note" maxlength="500" placeholder="Anything the reviewer should know" ' +
              'autocomplete="off" data-hunt-note></label>' +
        "</div>" +
        '<label class="field"><span class="field-label">Receipt screenshot</span>' +
          '<input type="file" name="screenshot" accept="image/png,image/jpeg,image/webp" required data-hunt-file>' +
          '<span class="field-help">PNG, JPEG or WebP · up to 5 MB · deleted after 3 business days.</span>' +
        "</label>" +
        '<p class="proof-policy">Seat price: <strong>' + S.escape(price) + "</strong>. " +
          "Pay with the QR, till ID or bank details above, then attach the receipt. " +
          "An administrator verifies it within one business day and the lab unlocks for your hunt window.</p>" +
        '<div class="proof-submit-row">' +
          '<span class="proof-amount" data-hunt-amount>' + S.escape(price) + "</span>" +
          '<button class="btn btn-primary btn-sm" type="submit" data-hunt-submit>' +
            S.icon("download") + "Submit hunt receipt</button>" +
        "</div>" +
        '<div class="form-msg" data-hunt-msg role="status"></div>' +
      "</form>";

    return (
      '<article class="hunt-item">' +
        '<div class="hunt-top">' +
          "<div>" +
            '<span class="eyebrow">Machine Hunt <span class="slash">/</span> ' +
              S.escape(durationLabel(item.durationMinutes)) + "</span>" +
            "<h3>" + S.escape(item.title) + "</h3>" +
          "</div>" +
          '<span class="hunt-price">' + S.escape(price) + "</span>" +
        "</div>" +
        (item.tagline ? '<p class="hunt-tagline">' + S.escape(item.tagline) + "</p>" : "") +
        (item.description ? '<p class="hunt-desc">' + S.escape(item.description) + "</p>" : "") +
        '<div class="hunt-meta">' +
          "<span>" + S.icon("clock") + S.escape(durationLabel(item.durationMinutes)) + " live hunt</span>" +
          "<span>" + S.icon("target") + S.escape(item.labTitle || item.labSlug) + "</span>" +
          "<span>" + S.emoji("exam") + "Certificate on solve</span>" +
        "</div>" +
        '<div class="hunt-actions">' +
          (user && user.emailVerifiedAt
            ? '<button class="btn btn-primary btn-sm" type="button" data-hunt-toggle="' + S.escape(item.id) + '">' +
                S.icon("key") + "Book seat</button>"
            : "") +
          '<a class="btn btn-sm btn-ghost" href="' + S.labHref({ slug: item.labSlug }) + '">' +
            S.icon("terminal") + "View lab</a>" +
        "</div>" +
        (gate ? gate : bookForm) +
      "</article>"
    );
  }

  function renderMyHuntSeats() {
    if (!user || !myHuntSeats.length) return "";
    const rows = myHuntSeats.map(function (seat) {
      const tag = statusTag(seat.status);
      const approved = seat.status === "approved";
      const cert = seat.certificateCode
        ? '<p class="proof-ref">Certificate <code>' + S.escape(seat.certificateCode) + "</code> · " +
            (seat.solved ? "verified solve" + (seat.completedAt ? " · " + S.shortDate(seat.completedAt) : "") : "pending solve") +
          "</p>"
        : "";
      return (
        '<article class="proof-item">' +
          '<div class="proof-top">' +
            '<span class="proof-status ' + tag.cls + '">' + S.escape(tag.label) + "</span>" +
            '<span class="proof-amount">' + S.escape(S.dualMoney(seat.amountUsd, seat.amountPkr)) + "</span>" +
          "</div>" +
          '<div class="proof-meta">' +
            "<span>" + S.escape(seat.eventTitle) + " · " + S.escape(durationLabel(seat.durationMinutes)) +
              " · " + S.escape(seat.labTitle || seat.labSlug) + "</span>" +
            "<span>" + S.escape(S.shortDate(seat.createdAt)) + "</span>" +
          "</div>" +
          cert +
          (seat.reviewNote ? '<p class="proof-review">' + S.escape(seat.reviewNote) + "</p>" : "") +
          (approved
            ? '<div class="hunt-seat-actions">' +
                '<a class="btn btn-primary btn-sm" href="' + S.labHref({ slug: seat.labSlug }) + '">' +
                  S.icon("terminal") + (seat.startedAt ? "Re-open lab" : "Start hunt") + "</a>" +
                (seat.certificateCode
                  ? '<a class="btn btn-sm btn-ghost" href="#certificate">' + S.icon("badge") + "Certificate " +
                      S.escape(seat.certificateCode) + "</a>"
                  : "") +
              "</div>"
            : "") +
          '<p class="proof-policy">' +
            (seat.purgedAt
              ? "Receipt deleted " + S.shortDate(seat.purgedAt) + " (3-business-day retention)."
              : "Receipt deletes " + S.shortDateTime(seat.purgeAfter) + ".") +
          "</p>" +
        "</article>"
      );
    }).join("");
    return (
      '<div class="hunt-seats-block">' +
        '<div class="card-head"><h3>Your hunt seats</h3><span>' +
          myHuntSeats.length + " " + S.plural(myHuntSeats.length, "seat") + "</span></div>" +
        '<div class="history-list">' + rows + "</div>" +
      "</div>"
    );
  }

  function renderHunts() {
    if (!huntEl) return;
    huntEl.setAttribute("aria-busy", "false");
    const activeEvents = huntEvents.filter(function (item) { return item.isActive !== false; });
    const eventsHTML = activeEvents.length
      ? '<div class="hunt-list">' + activeEvents.map(renderHuntEvent).join("") + "</div>"
      : '<div class="history-empty">' + S.emoji("flame") +
          "<p>No live Machine Hunt seats are open right now. Check back when the next hunt is announced.</p></div>";
    huntEl.innerHTML =
      '<div class="card-head"><h2>Machine Hunt</h2><span>2-hour live hunt · certificate on solve</span></div>' +
      eventsHTML +
      renderMyHuntSeats() +
      '<div class="hunt-cert" id="certificate">' +
        '<form class="hunt-cert-form" data-cert-form novalidate>' +
          '<label class="field"><span class="field-label">Verify a certificate</span>' +
            '<span class="discount-entry">' +
              '<input type="text" name="code" placeholder="MH-XXXX-XXXX" maxlength="12" autocomplete="off" ' +
                'spellcheck="false" data-cert-input>' +
              '<button class="btn btn-sm" type="submit">Verify</button>' +
            "</span>" +
            '<span class="field-help">Enter the certificate code issued after a hunt seat is approved.</span>' +
          "</label>" +
        "</form>" +
        '<div class="form-msg" data-cert-msg role="status"></div>' +
        '<div class="cert-result" data-cert-result hidden></div>' +
      "</div>";
    S.icons(huntEl);
  }

  function wireHunts() {
    if (!huntEl) return;
    huntEl.addEventListener("click", function (event) {
      const toggle = event.target.closest("[data-hunt-toggle]");
      if (toggle) {
        const id = toggle.getAttribute("data-hunt-toggle");
        const form = huntEl.querySelector('[data-hunt-form="' + id + '"]');
        if (!form) return;
        const open = form.hidden;
        huntEl.querySelectorAll("[data-hunt-form]").forEach(function (other) { other.hidden = true; });
        form.hidden = !open;
        if (open) form.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });

    huntEl.addEventListener("submit", async function (event) {
      const form = event.target.closest("[data-hunt-form]");
      if (form) {
        event.preventDefault();
        const id = form.getAttribute("data-hunt-form");
        const msg = form.querySelector("[data-hunt-msg]");
        const button = form.querySelector("[data-hunt-submit]");
        const fileInput = form.querySelector("[data-hunt-file]");
        const file = fileInput.files && fileInput.files[0];
        if (!file) {
          setMsg(msg, "Attach the payment screenshot before submitting.", "bad");
          fileInput.focus();
          return;
        }
        if (file.size > 5 * 1024 * 1024) {
          setMsg(msg, "That file is larger than 5 MB. Compress the screenshot and try again.", "bad");
          return;
        }
        const body = new FormData();
        body.append("method", form.querySelector("[data-hunt-method]").value);
        body.append("reference", form.querySelector("[data-hunt-reference]").value.trim());
        body.append("note", form.querySelector("[data-hunt-note]").value.trim());
        body.append("screenshot", file);
        const original = button.innerHTML;
        button.disabled = true;
        button.textContent = "Uploading…";
        setMsg(msg, "", "");
        try {
          const data = await S.api("/api/hunts/events/" + encodeURIComponent(id) + "/seats", {
            method: "POST",
            body: body,
          });
          setMsg(msg, data.message || "Hunt seat request received. An administrator verifies the receipt.", "ok");
          S.toast("Hunt seat submitted for review.", "ok");
          form.reset();
          try {
            const mine = await S.api("/api/hunts/seats");
            myHuntSeats = (mine && mine.items) || [];
          } catch (_) { /* keep the current list */ }
          renderHunts();
        } catch (err) {
          setMsg(msg, err.message || "The hunt receipt could not be uploaded. Try again.", "bad");
        } finally {
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
        }
        return;
      }

      const certForm = event.target.closest("[data-cert-form]");
      if (certForm) {
        event.preventDefault();
        const input = certForm.querySelector("[data-cert-input]");
        const msg = huntEl.querySelector("[data-cert-msg]");
        const result = huntEl.querySelector("[data-cert-result]");
        const code = (input.value || "").trim().toUpperCase();
        if (!code) {
          setMsg(msg, "Enter a certificate code first.", "bad");
          input.focus();
          return;
        }
        setMsg(msg, "", "");
        if (result) result.hidden = true;
        try {
          const data = await S.api("/api/hunts/certificate/" + encodeURIComponent(code));
          const cert = data && data.certificate;
          if (!cert || !result) return;
          result.hidden = false;
          result.innerHTML =
            '<div class="proof-top">' +
              '<span class="proof-status ' + (cert.completed ? "is-approved" : "is-pending") + '">' +
                (cert.completed ? "Completed" : "Issued · solve pending") + "</span>" +
              "<code>" + S.escape(cert.code) + "</code>" +
            "</div>" +
            '<p class="proof-meta"><span>' + S.escape(cert.holder) + " · " + S.escape(cert.eventTitle) +
              " · " + S.escape(cert.labTitle || cert.labSlug) + "</span>" +
              "<span>" + S.escape(S.shortDate(cert.issuedAt)) + "</span></p>";
        } catch (err) {
          setMsg(msg, err.message || "No certificate matches that code.", "bad");
        }
      }
    });
  }

  /* --------------------------------------------------------- muhammad trust */

  function trustStatus(status) {
    const map = {
      pending: { label: "Under review", cls: "is-pending" },
      approved: { label: "Approved", cls: "is-approved" },
      rejected: { label: "Not approved", cls: "is-rejected" },
    };
    return map[status] || { label: status || "Unknown", cls: "" };
  }

  function trustFormHTML() {
    return (
      '<form class="proof-form trust-form" data-trust-form novalidate>' +
        '<div class="field-row">' +
          '<label class="field"><span class="field-label">Full name</span>' +
            '<input type="text" name="fullName" maxlength="120" autocomplete="name" required data-trust-name></label>' +
          '<label class="field"><span class="field-label">Country</span>' +
            '<input type="text" name="country" maxlength="80" autocomplete="country-name" required data-trust-country></label>' +
        "</div>" +
        '<label class="field"><span class="field-label">Why this seat matters</span>' +
          '<textarea name="reason" rows="3" maxlength="1200" required ' +
            'placeholder="Tell us briefly about your study or work situation" data-trust-reason></textarea>' +
          '<span class="field-help">10-1200 characters. Reviewed by a human; approved seats grant plan access.</span>' +
        "</label>" +
        '<div class="proof-submit-row">' +
          '<span class="proof-amount">Sponsored · no payment</span>' +
          '<button class="btn btn-primary" type="submit" data-trust-submit>' + S.emoji("heart") +
            "Apply for a sponsored seat</button>" +
        "</div>" +
        '<div class="form-msg" data-trust-msg role="status"></div>' +
      "</form>"
    );
  }

  function renderTrust() {
    if (!trustEl) return;
    trustEl.setAttribute("aria-busy", "false");
    if (!user) {
      trustEl.innerHTML =
        '<div class="card-head"><h2>' + S.emoji("rose") +
          "Prophet Muhammad SAW <small>(Rehmat ulil Alameen) Trust</small></h2><span>Sponsored seats</span></div>" +
        '<div class="upgrade-auth">' +
          '<span class="upgrade-auth-icon">' + S.emoji("heartPulse") + "</span>" +
          "<p>Charity seats for operators who cannot pay. Sign in to submit a short application; " +
            "approved seats grant plan access at no cost.</p>" +
          '<a class="btn btn-primary" href="' + S.loginPath() + '">' + S.icon("fingerprint") +
            "Sign in to apply</a>" +
        "</div>";
      S.icons(trustEl);
      return;
    }
    const app = trustApplication;
    let body = "";
    if (!trustLoaded) {
      body = '<div class="history-empty">' + S.emoji("loading") + "<p>Checking your application status…</p></div>";
    } else if (app && app.status === "pending") {
      body =
        '<div class="history-list"><article class="proof-item">' +
          '<div class="proof-top">' +
            '<span class="proof-status is-pending">' + S.escape(trustStatus(app.status).label) + "</span>" +
            "<span>" + S.escape(S.shortDate(app.createdAt)) + "</span>" +
          "</div>" +
          '<div class="proof-meta"><span>' + S.escape(app.fullName) + " · " + S.escape(app.country) + "</span></div>" +
          '<p class="proof-review">' + S.escape(app.reason) + "</p>" +
          '<p class="proof-policy">Your application is waiting for an administrator. You can apply again once it is reviewed.</p>' +
        "</article></div>";
    } else if (app && app.status === "approved") {
      body =
        '<div class="history-list"><article class="proof-item">' +
          '<div class="proof-top">' +
            '<span class="proof-status is-approved">' + S.escape(trustStatus(app.status).label) + "</span>" +
            "<span>" + S.escape(S.shortDate(app.reviewedAt || app.updatedAt || app.createdAt)) + "</span>" +
          "</div>" +
          '<div class="proof-meta"><span>' + S.escape(app.fullName) + " · " + S.escape(app.country) + "</span></div>" +
          '<p class="proof-ref">' + S.emoji("catluv") + "Granted <strong>" + S.escape(tierLabel(app.grantedTier)) + "</strong> for " +
            app.grantedMonths + " " + S.plural(app.grantedMonths, "month") + ".</p>" +
          (app.reviewNote ? '<p class="proof-review">' + S.escape(app.reviewNote) + "</p>" : "") +
        "</article></div>";
    } else {
      const rejectedNote = app && app.status === "rejected"
        ? '<div class="history-list"><article class="proof-item">' +
            '<div class="proof-top">' +
              '<span class="proof-status is-rejected">' + S.escape(trustStatus(app.status).label) + "</span>" +
              "<span>" + S.escape(S.shortDate(app.reviewedAt || app.updatedAt || app.createdAt)) + "</span>" +
            "</div>" +
            '<div class="proof-meta"><span>' + S.escape(app.fullName) + " · " + S.escape(app.country) + "</span></div>" +
            (app.reviewNote ? '<p class="proof-review">' + S.escape(app.reviewNote) + "</p>" : "") +
            '<p class="proof-policy">' + S.emoji("darkrose") + "You can submit a fresh application below.</p>" +
          "</article></div>"
        : "";
      body = rejectedNote + trustFormHTML();
    }
    trustEl.innerHTML =
      '<div class="card-head"><h2>' + S.emoji("rose") +
        "Prophet Muhammad SAW <small>(Rehmat ulil Alameen) Trust</small></h2><span>Sponsored · short application</span></div>" +
      '<p class="trust-intro">' + S.emoji("kitten") +
        "Charity seats for operators who cannot pay. Approved applications grant plan " +
        "access at no cost; there is no payment step.</p>" +
      body;
    S.icons(trustEl);
    wireTrust();
  }

  function wireTrust() {
    if (!trustEl) return;
    const form = trustEl.querySelector("[data-trust-form]");
    if (!form) return;
    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const msg = trustEl.querySelector("[data-trust-msg]");
      const button = trustEl.querySelector("[data-trust-submit]");
      const fullName = trustEl.querySelector("[data-trust-name]").value.trim();
      const country = trustEl.querySelector("[data-trust-country]").value.trim();
      const reason = trustEl.querySelector("[data-trust-reason]").value.trim();
      if (fullName.length < 2) {
        setMsg(msg, "Enter your full name.", "bad");
        return;
      }
      if (country.length < 2) {
        setMsg(msg, "Enter your country.", "bad");
        return;
      }
      if (reason.length < 10) {
        setMsg(msg, "Tell us briefly why the seat matters (at least 10 characters).", "bad");
        return;
      }
      const original = button.innerHTML;
      button.disabled = true;
      button.textContent = "Submitting…";
      setMsg(msg, "", "");
      try {
        const data = await S.api("/api/trust/apply", {
          method: "POST",
          body: JSON.stringify({ fullName: fullName, country: country, reason: reason }),
        });
        trustApplication = data.application || null;
        trustLoaded = true;
        S.toast(data.message || "Application submitted for review.", "ok");
        renderTrust();
      } catch (err) {
        setMsg(msg, err.message || "The application could not be submitted. Try again.", "bad");
        button.disabled = false;
        button.innerHTML = original;
        S.icons(button);
      }
    });
  }

  async function loadHunts() {
    try {
      const data = await S.api("/api/hunts");
      huntEvents = (data && data.items) || [];
    } catch (_) {
      huntEvents = [];
    }
    if (user) {
      try {
        const mine = await S.api("/api/hunts/seats");
        myHuntSeats = (mine && mine.items) || [];
      } catch (_) {
        myHuntSeats = [];
      }
    } else {
      myHuntSeats = [];
    }
    renderHunts();
  }

  async function loadTrust() {
    if (!user) {
      trustLoaded = true;
      renderTrust();
      return;
    }
    try {
      const data = await S.api("/api/trust/application");
      trustApplication = (data && data.application) || null;
    } catch (_) {
      trustApplication = null;
    }
    trustLoaded = true;
    renderTrust();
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
    loadHunts();
    loadTrust();
  }

  renderStatus();
  renderVoucher();
  renderUpload();
  renderHunts();
  renderTrust();
  wireHunts();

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
