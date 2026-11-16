/* ==========================================================================
   Skeler Labs — reset-password.js
   Two views share one card: request a link, then choose a new password. The
   token arrives in the URL fragment so it never reaches the server's request
   log, and nothing is consumed until the form is submitted — mail scanners that
   open links on their own cannot spend it.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const titleEl = document.querySelector("[data-reset-title]");
  const subEl = document.querySelector("[data-reset-sub]");
  const stateEl = document.querySelector("[data-reset-state]");
  const requestForm = document.querySelector("[data-reset-request]");
  const resetForm = document.querySelector("[data-reset-form]");
  const emailEl = document.querySelector("[data-reset-email]");
  const passwordEl = document.querySelector("[data-reset-password]");
  const confirmEl = document.querySelector("[data-reset-confirm]");
  const requestMsg = requestForm.querySelector("[data-reset-msg]");
  const resetMsg = resetForm.querySelector("[data-reset-msg]");
  const requestSubmit = document.querySelector("[data-reset-request-submit]");
  const resetSubmit = document.querySelector("[data-reset-submit]");
  const primaryEl = document.querySelector("[data-reset-primary]");
  const actionsText = document.querySelector("[data-reset-actions-text]");
  const restartBtn = document.querySelector("[data-reset-restart]");

  document.querySelectorAll("[data-year]").forEach(function (el) {
    el.textContent = String(new Date().getFullYear());
  });
  S.icons(document);

  /* --------------------------------------------------------------- tokens */

  // New links use #token=…; a query token is accepted too and scrubbed from the
  // address bar immediately so it cannot leak through a bookmark or screenshot.
  const hashParams = new URLSearchParams(String(location.hash || "").replace(/^#/, ""));
  const hashToken = hashParams.get("token") || "";
  const queryToken = S.param("token", "");
  let token = hashToken || queryToken;

  if (!hashToken && queryToken) {
    history.replaceState(null, "", location.pathname + (location.hash || ""));
  }

  let busy = false;

  /* -------------------------------------------------------------- views */

  function statusHTML(kind, title, copy) {
    return (
      '<div class="verify-status is-' + kind + '">' +
        '<span class="verify-status-icon">' + S.icon(kind === "ok" ? "check" : "alert") + "</span>" +
        "<div><strong>" + S.escape(title) + "</strong><p>" + S.escape(copy) + "</p></div>" +
      "</div>"
    );
  }

  function setStatus(kind, title, copy) {
    if (!stateEl) return;
    if (!kind) {
      stateEl.hidden = true;
      stateEl.innerHTML = "";
      return;
    }
    stateEl.hidden = false;
    stateEl.innerHTML = statusHTML(kind, title, copy);
    S.icons(stateEl);
    // Keep keyboard and screen-reader users with the outcome rather than on a
    // button that just got hidden.
    stateEl.focus();
  }

  function setTitle(title, sub) {
    if (titleEl) titleEl.textContent = title;
    if (subEl) subEl.textContent = sub;
  }

  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "form-msg" + (text ? " show" : "") + (kind ? " " + kind : "");
  }

  function setBusy(button, next, busyLabel, idleLabel) {
    if (!button) return;
    button.disabled = next;
    button.setAttribute("aria-busy", String(next));
    button.textContent = next ? busyLabel : idleLabel;
  }

  function focusLater(el) {
    if (el) window.setTimeout(function () { el.focus(); }, 40);
  }

  function showRequest() {
    setTitle("Reset your password", "Enter the email on your operator account.");
    setStatus(null);
    requestForm.hidden = false;
    resetForm.hidden = true;
    primaryEl.hidden = true;
    actionsText.textContent = "Remembered it?";
    restartBtn.hidden = true;
    setMsg(requestMsg, "", "");
    focusLater(emailEl);
  }

  function showSent() {
    setTitle("Check your inbox", "The reset link expires in 60 minutes.");
    setStatus(
      "ok",
      "Link requested",
      "If that address belongs to an account, a reset link is on its way. Check your inbox and spam folder — it can only be used once."
    );
    requestForm.hidden = true;
    resetForm.hidden = true;
    primaryEl.hidden = true;
    actionsText.textContent = "Didn't arrive?";
    restartBtn.hidden = false;
    restartBtn.textContent = "Send another link";
  }

  function showResetForm() {
    setTitle("Choose a new password", "Setting it signs every device out.");
    setStatus(null);
    requestForm.hidden = true;
    resetForm.hidden = false;
    primaryEl.hidden = true;
    actionsText.textContent = "Link expired?";
    restartBtn.hidden = false;
    restartBtn.textContent = "Request another link";
    setMsg(resetMsg, "", "");
    focusLater(passwordEl);
  }

  function showDone(email) {
    setTitle("Password updated", "Sign in with the new password.");
    setStatus(
      "ok",
      email || "Password updated",
      "Every device was signed out. Use the new password to sign back in — your XP, solves and membership are unchanged."
    );
    requestForm.hidden = true;
    resetForm.hidden = true;
    primaryEl.hidden = false;
    primaryEl.href = "login.html";
    primaryEl.textContent = "Sign in";
    actionsText.textContent = "Need another change?";
    restartBtn.hidden = false;
    restartBtn.textContent = "Reset again";
  }

  function showInvalid(message) {
    setTitle("Link not accepted", "The link did not change anything.");
    setStatus(
      "bad",
      "No change was made",
      message || "This reset link is invalid, expired, or already used."
    );
    requestForm.hidden = true;
    resetForm.hidden = true;
    primaryEl.hidden = true;
    actionsText.textContent = "Need a fresh link?";
    restartBtn.hidden = false;
    restartBtn.textContent = "Request a new link";
  }

  /* ------------------------------------------------------------ request */

  requestForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy) return;

    const email = emailEl.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
      setMsg(requestMsg, "Enter a valid email address.", "bad");
      emailEl.focus();
      return;
    }

    busy = true;
    setBusy(requestSubmit, true, "Sending…", "Send reset link");
    setMsg(requestMsg, "", "");
    try {
      await S.api("/api/auth/password/forgot", {
        method: "POST",
        body: JSON.stringify({ email: email }),
        skipAuthRedirect: true,
      });
      showSent();
    } catch (err) {
      const message = err.status === 429
        ? "Too many reset requests. Wait a few minutes before trying again."
        : err.message || "The request could not be sent. Try again.";
      setMsg(requestMsg, message, "bad");
    } finally {
      busy = false;
      setBusy(requestSubmit, false, "Sending…", "Send reset link");
    }
  });

  /* -------------------------------------------------------------- reset */

  resetForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy) return;

    const password = passwordEl.value;
    const confirm = confirmEl.value;
    switch (true) {
      case password.length < 8:
        setMsg(resetMsg, "Use at least 8 characters for the new password.", "bad");
        passwordEl.focus();
        return;
      case password.length > 72:
        setMsg(resetMsg, "Password must be 72 bytes or fewer.", "bad");
        passwordEl.focus();
        return;
      case password !== confirm:
        setMsg(resetMsg, "The two passwords do not match.", "bad");
        confirmEl.focus();
        return;
      case !token:
        showInvalid("The reset link is missing from this page. Request a new one.");
        return;
    }

    busy = true;
    setBusy(resetSubmit, true, "Setting password…", "Set new password");
    setMsg(resetMsg, "", "");
    try {
      const data = await S.api("/api/auth/password/reset", {
        method: "POST",
        body: JSON.stringify({ token: token, password: password }),
        skipAuthRedirect: true,
      });
      // Drop the token from the address bar and history entry.
      history.replaceState(null, "", location.pathname);
      token = "";
      passwordEl.value = "";
      confirmEl.value = "";
      // The API revoked every session, including this browser's.
      S.clearSession();
      showDone(data && data.email);
    } catch (err) {
      if (err.code === "invalid_token") {
        history.replaceState(null, "", location.pathname);
        token = "";
        showInvalid(err.message);
        return;
      }
      const message = err.status === 429
        ? "Too many attempts. Wait a few minutes before trying again."
        : err.message || "The password could not be changed. Try again.";
      setMsg(resetMsg, message, "bad");
    } finally {
      busy = false;
      setBusy(resetSubmit, false, "Setting password…", "Set new password");
    }
  });

  /* ------------------------------------------------------------- toggles */

  document.querySelectorAll("[data-pw-toggle]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const input = btn.closest(".pw-wrap").querySelector("input");
      if (!input) return;
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.textContent = showing ? "Show" : "Hide";
      btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    });
  });

  restartBtn.addEventListener("click", function () {
    if (busy) return;
    token = "";
    history.replaceState(null, "", location.pathname);
    showRequest();
  });

  /* --------------------------------------------------------------- boot */

  if (token) showResetForm();
  else showRequest();
})();
