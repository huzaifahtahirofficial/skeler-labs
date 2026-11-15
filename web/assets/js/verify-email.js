/* ==========================================================================
   Skeler Labs — verify-email.js
   Consumes the one-time token from the verification email. Works signed in or
   signed out; a verified address is copied into the cached session when one
   exists so the topbar chip disappears without a reload.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const titleEl = document.querySelector("[data-verify-title]");
  const subEl = document.querySelector("[data-verify-sub]");
  const stateEl = document.querySelector("[data-verify-state]");
  const primaryEl = document.querySelector("[data-verify-primary]");
  const token = S.param("token", "");

  document.querySelectorAll("[data-year]").forEach(function (el) {
    el.textContent = String(new Date().getFullYear());
  });
  S.icons(document);

  function setPrimary(href, label) {
    if (!primaryEl) return;
    primaryEl.href = href;
    primaryEl.textContent = label;
    primaryEl.hidden = false;
  }

  function statusHTML(kind, title, copy) {
    return (
      '<div class="verify-status is-' + kind + '">' +
        '<span class="verify-status-icon">' + S.icon(kind === "ok" ? "check" : "alert") + "</span>" +
        "<div><strong>" + S.escape(title) + "</strong><p>" + S.escape(copy) + "</p></div>" +
      "</div>"
    );
  }

  function showError(message) {
    if (titleEl) titleEl.textContent = "Link not accepted";
    if (subEl) subEl.textContent = "The link did not confirm this address.";
    if (stateEl) {
      stateEl.innerHTML = statusHTML(
        "bad",
        "No change was made",
        message || "Request a fresh link from Account → Email verification."
      );
      S.icons(stateEl);
    }
    if (S.session()) {
      setPrimary("account.html#email-verification", "Go to account");
    } else {
      setPrimary("login.html?next=account.html", "Sign in to request a new link");
    }
  }

  function showSuccess(user) {
    if (titleEl) titleEl.textContent = "Email confirmed";
    if (subEl) subEl.textContent = "This address is now on your operator record.";
    const email = (user && user.email) || "";
    const when = user && user.emailVerifiedAt ? S.shortDate(user.emailVerifiedAt) : "";
    if (stateEl) {
      stateEl.innerHTML = statusHTML(
        "ok",
        email || "Address verified",
        when
          ? "Confirmed " + when + ". Payment receipts and account notices will arrive here."
          : "Payment receipts and account notices will arrive here."
      );
      S.icons(stateEl);
    }
    if (S.session()) setPrimary("index.html", "Open dashboard");
    else setPrimary("login.html", "Sign in to continue");
  }

  if (!token) {
    showError("Open the link from your verification email, or send a fresh one from your account page.");
    return;
  }

  S.api("/api/auth/verify-email", {
    method: "POST",
    body: JSON.stringify({ token: token }),
    skipAuthRedirect: true,
  })
    .then(function (data) {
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
      showError(err && err.message ? err.message : "");
    });
})();
