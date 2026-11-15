/* ==========================================================================
   Skeler Labs — upgrade.js
   Pro upgrade page: live plan pricing, voucher redemption, QR / till payment
   instructions, receipt upload and the account's own verification history.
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
  let plan = null;
  let previewUrl = "";

  if (helpLink) {
    helpLink.href = S.whatsappUrl("Hi Skeler Labs — I need help activating Pro access.");
  }

  function stateOf(account) {
    if (!account) return { key: "guest", label: "Guest", note: "Sign in to redeem a voucher or upload a receipt." };
    if (account.role === "admin") {
      return { key: "admin", label: "Administrator", note: "Every lab, season and premium drop is already open." };
    }
    const expires = account.planExpiresAt ? new Date(account.planExpiresAt) : null;
    const expired = Boolean(expires && expires.getTime() <= Date.now());
    if (account.plan === "premium" && !expired) {
      return {
        key: "premium",
        label: "Pro active",
        note: "Renews automatically when another month is added. Vouchers stack on the current expiry.",
        expiry: expires ? expires.toISOString() : "",
      };
    }
    if (account.plan === "premium" && expired) {
      return {
        key: "expired",
        label: "Expired",
        note: "The premium window has closed. Renew to reopen early drops and the retired archive.",
        expiry: expires ? expires.toISOString() : "",
      };
    }
    return { key: "free", label: "Free operator", note: "You still get every lab after its public window. Pro moves you to drop day." };
  }

  function renderStatus() {
    if (!statusEl) return;
    const state = stateOf(user);
    const iconName = state.key === "premium" || state.key === "admin" ? "key" : state.key === "guest" ? "fingerprint" : "lock";
    const action = !user
      ? '<a class="btn btn-primary btn-sm" href="' + S.loginPath() + '">Sign in</a>'
      : state.key === "premium" || state.key === "admin"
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

  function renderPlan() {
    if (!planEl) return;
    planEl.setAttribute("aria-busy", "false");
    const price = S.planPrice(plan);
    const features = (plan.features || []).map(function (feature) {
      return "<li>" + S.icon("check") + S.escape(feature) + "</li>";
    }).join("");

    planEl.innerHTML =
      '<div class="plan-head">' +
        '<div class="plan-head-copy">' +
          '<div class="eyebrow">Laboratory access <span class="slash">/</span> Pro</div>' +
          "<h2>" + S.escape(plan.name) + "</h2>" +
          '<p class="plan-tagline">' + S.escape(plan.tagline || "Every lab on drop day.") + "</p>" +
        "</div>" +
        '<div class="plan-price">' +
          "<strong>" + S.escape(price.price) + "</strong>" +
          "<span>per " + S.escape(price.period) + "</span>" +
        "</div>" +
      "</div>" +
      '<ul class="pro-features plan-features">' + features + "</ul>" +
      '<div class="plan-meta">' +
        '<div><span>Term</span><strong>' + Number(plan.periodDays || 30) + " days</strong></div>" +
        '<div><span>Activation</span><strong>Manual or voucher</strong></div>' +
        '<div><span>Stacking</span><strong>Adds to expiry</strong></div>' +
      "</div>" +
      '<p class="plan-note">' + S.icon("info") +
        "One membership per account. Free labs still unlock for everyone after the public window." +
      "</p>";
    S.icons(planEl);
    renderPayment();
  }

  function renderPayment() {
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
    const noteEl = document.querySelector("[data-payment-note]");
    if (noteEl) {
      noteEl.textContent = plan.paymentNote ||
        "Only the payment screenshot is collected. Card and bank credentials never reach Skeler Labs.";
    }
    updateQuote();
  }

  function selectedMonths() {
    const select = document.querySelector("[data-proof-months]");
    const value = select ? parseInt(select.value, 10) : 1;
    return value >= 1 && value <= 24 ? value : 1;
  }

  function updateQuote() {
    if (!plan) return;
    const months = selectedMonths();
    const total = (Number(plan.pricePkr) || 0) * months;
    const money = "PKR " + S.formatCount(total);
    const label = months === 1 ? "1 month" : months + " months";
    const line = document.querySelector("[data-payment-price-line]");
    if (line) line.textContent = money + " for " + label + " of " + plan.name;
    const amount = document.querySelector("[data-proof-amount]");
    if (amount) amount.textContent = money + " · " + label;
  }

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

  // Payment is gated on a confirmed address: the receipt and any refund
  // instructions are mailed there, so a typo would leak them to a stranger.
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
    uploadEl.innerHTML =
      '<div class="card-head"><h2>Upload payment proof</h2><span>Screenshot only</span></div>' +
      '<form class="proof-form" data-proof-form novalidate>' +
        '<div class="field-row three">' +
          '<label class="field"><span class="field-label">Months</span>' +
            '<select name="months" data-proof-months>' + months + "</select></label>" +
          '<label class="field"><span class="field-label">Paid with</span>' +
            '<select name="method" data-proof-method>' +
              '<option value="qr">QR scan</option>' +
              '<option value="till">Till / counter</option>' +
              '<option value="transfer">Bank transfer</option>' +
              '<option value="other">Other</option>' +
            "</select></label>" +
          '<label class="field"><span class="field-label">Reference <span class="field-opt">optional</span></span>' +
            '<input type="text" name="reference" maxlength="120" placeholder="Transaction ID" ' +
              'autocomplete="off" data-proof-reference></label>' +
        "</div>" +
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
          '<span class="proof-amount" data-proof-amount>PKR 500 · 1 month</span>' +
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

  function renderHistory(items) {
    if (!historyEl) return;
    historyEl.setAttribute("aria-busy", "false");
    if (!user) {
      historyEl.innerHTML = authPanel("Your submissions",
        "Sign in to see the status of every voucher and payment receipt on your account.");
      historyEl.querySelector(".card-head span").textContent = "Private";
      return;
    }
    if (!items || !items.length) {
      historyEl.innerHTML =
        '<div class="card-head"><h2>Your submissions</h2><span>Last 20</span></div>' +
        '<div class="history-empty">' + S.icon("clock") +
          "<p>No payment receipts yet. Submit one above and it appears here while it waits for review.</p>" +
        "</div>";
      return;
    }
    historyEl.innerHTML =
      '<div class="card-head"><h2>Your submissions</h2><span>' +
        items.length + " " + S.plural(items.length, "receipt") + "</span></div>" +
      '<div class="history-list">' +
        items.map(function (item) {
          const tag = statusTag(item.status);
          const method = String(item.method || "qr").toUpperCase();
          return (
            '<article class="proof-item">' +
              '<div class="proof-top">' +
                '<span class="proof-status ' + tag.cls + '">' + S.escape(tag.label) + "</span>" +
                '<span class="proof-amount">PKR ' + S.formatCount(item.amountPkr) + "</span>" +
              "</div>" +
              '<div class="proof-meta">' +
                "<span>" + item.months + " " + S.plural(item.months, "month") + " · " + S.escape(method) + "</span>" +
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
      "</div>";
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
        setMsg(msg, data.message || "Voucher redeemed.", "ok");
        input.value = "";
        S.toast("Voucher redeemed — Pro access is active.", "ok");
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

    months.addEventListener("change", updateQuote);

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
      body.append("plan", plan ? plan.slug : "pro");
      body.append("months", String(selectedMonths()));
      body.append("method", form.querySelector("[data-proof-method]").value);
      body.append("reference", form.querySelector("[data-proof-reference]").value.trim());
      body.append("note", form.querySelector("[data-proof-note]").value.trim());
      body.append("screenshot", file);

      const original = button.innerHTML;
      button.disabled = true;
      button.textContent = "Uploading…";
      setMsg(msg, "", "");
      try {
        const data = await S.api("/api/upgrade/payment", { method: "POST", body: body });
        setMsg(msg, data.message || "Receipt received. An operator will verify it shortly.", "ok");
        S.toast("Payment proof submitted for review.", "ok");
        clearPreview();
        form.reset();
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
        setMsg(msg, err.message || "The receipt could not be uploaded. Try again.", "bad");
      } finally {
        button.disabled = false;
        button.innerHTML = original;
        S.icons(button);
      }
    });
  }

  /* ------------------------------------------------------------ boot */

  async function loadHistory() {
    if (!user) {
      renderHistory([]);
      return;
    }
    try {
      const data = await S.api("/api/upgrade/payments");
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
      const list = (results[0].value && results[0].value.items) || [];
      plan = list.filter(function (p) { return p.slug === "pro"; })[0] || list[0] || null;
      S.state.plans = list;
    }
    if (!plan) plan = S.proPlan();

    if (results[1] && results[1].status === "fulfilled" && results[1].value && results[1].value.user) {
      user = results[1].value.user;
      S.updateUser(user);
    }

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
      const till = plan && plan.paymentTill ? plan.paymentTill : "860008826";
      S.copyText(till).then(function () {
        S.toast("Till ID copied.", "ok");
      }).catch(function () {
        S.toast("Could not copy the till ID.", "warn");
      });
    });
  }

  boot();
})();
