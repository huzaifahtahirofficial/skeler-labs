/* ==========================================================================
   Skeler Labs — verify-email.js
   The token arrives in the URL fragment so it never reaches the server's
   request log, and nothing is consumed until the operator presses Confirm.
   That matters because mail filters and link scanners often open links on
   their own; an automatic POST would spend the single-use token before the
   recipient ever sees the page.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const titleEl = document.querySelector("[data-verify-title]");
  const subEl = document.querySelector("[data-verify-sub]");
  const stateEl = document.querySelector("[data-verify-state]");
  const primaryEl = document.querySelector("[data-verify-primary]");
  const confirmEl = document.querySelector("[data-verify-confirm]");

  document.querySelectorAll("[data-year]").forEach(function (el) {
    el.textContent = String(new Date().getFullYear());
  });
  S.icons(document);

  /* --------------------------------------------------------------- tokens */

  // New links use #token=…; older emails used ?token=… . Both are accepted,
  // and a query token is scrubbed from the address bar immediately.
  const hashParams = new URLSearchParams(String(location.hash || "").replace(/^#/, ""));
  const hashToken = hashParams.get("token") || "";
  const queryToken = S.param("token", "");
  const token = hashToken || queryToken;

  if (!hashToken && queryToken) {
    history.replaceState(null, "", location.pathname + (location.hash || ""));
  }

  /* -------------------------------------------------------------- views */

  function setConfirm(visible, label) {
    if (!confirmEl) return;
    confirmEl.hidden = !visible;
    confirmEl.disabled = false;
    confirmEl.textContent = label || "Confirm email";
  }

  function setPrimary(href, label) {
    if (!primaryEl) return;
    primaryEl.href = href;
    primaryEl.textContent = label;
    primaryEl.hidden = false;
  }

  function statusHTML(kind, title, copy, emojiName) {
    const mark = emojiName ? S.emoji(emojiName) : "";
    return (
      '<div class="verify-status is-' + kind + '">' +
        '<span class="verify-status-icon">' + (mark || S.icon(kind === "ok" ? "check" : "alert")) + "</span>" +
        "<div><strong>" + S.escape(title) + "</strong><p>" + S.escape(copy) + "</p></div>" +
      "</div>"
    );
  }

  function showReady() {
    if (titleEl) titleEl.textContent = "Confirm this address";
    if (subEl) subEl.textContent = "One press completes the verification.";
    if (stateEl) {
      stateEl.innerHTML = statusHTML(
        "ok",
        "Link ready",
        "Scanning software may open links before you do, so nothing has been used yet. Press Confirm email to finish.",
        "verify"
      );
      S.icons(stateEl);
    }
    setPrimary("account.html#email-verification", "Not yours? Open account");
    setConfirm(true, "Confirm email");
  }

  function showError(message) {
    if (titleEl) titleEl.textContent = "Link not accepted";
    if (subEl) subEl.textContent = "The link did not confirm this address.";
    if (stateEl) {
      stateEl.innerHTML = statusHTML(
        "bad",
        "No change was made",
        message || "Request a fresh link from the Verify email button in the header, or Account → Email verification.",
        "alert"
      );
      S.icons(stateEl);
    }
    setConfirm(false);
    if (S.session()) {
      setPrimary("account.html#email-verification", "Go to account");
    } else {
      setPrimary("login.html?next=account.html", "Sign in to request a new link");
    }
  }

  function showSuccess(user) {
    if (titleEl) titleEl.textContent = "Email confirmed";
    if (subEl) subEl.textContent = "This address is now on your operator record.";
    setConfirm(false);
    const email = (user && user.email) || "";
    const when = user && user.emailVerifiedAt ? S.shortDate(user.emailVerifiedAt) : "";
    if (stateEl) {
      stateEl.innerHTML = statusHTML(
        "ok",
        email || "Address verified",
        when
          ? "Confirmed " + when + ". Payment receipts and account notices will arrive here."
          : "Payment receipts and account notices will arrive here.",
        "verifiedPulse"
      );
      S.icons(stateEl);
    }
    if (S.session()) setPrimary("index.html", "Open dashboard");
    else setPrimary("login.html", "Sign in to continue");
  }

  /* ------------------------------------------------------------ confirm */

  function confirmEmail() {
    if (!confirmEl || confirmEl.disabled) return;
    const original = confirmEl.textContent;
    confirmEl.disabled = true;
    confirmEl.textContent = "Confirming…";

    S.api("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token: token }),
      skipAuthRedirect: true,
    })
      .then(function (data) {
        // Drop the token from the address bar and history entry.
        history.replaceState(null, "", location.pathname);
        const session = S.session();
        if (session && data && data.user) {
          S.setSession({
            token: session.token,
            expiresAt: session.expiresAt,
            user: data.user,
          });
        }
        showSuccess(data && data.user);
      })
      .catch(function (err) {
        confirmEl.disabled = false;
        confirmEl.textContent = original;
        showError(err && err.message ? err.message : "");
      });
  }

  if (confirmEl) confirmEl.addEventListener("click", confirmEmail);

  /* --------------------------------------------------------------- boot */

  if (!token) {
    showError("Open the link from your verification email, or send a fresh one from your account page.");
    return;
  }

  showReady();
})();
