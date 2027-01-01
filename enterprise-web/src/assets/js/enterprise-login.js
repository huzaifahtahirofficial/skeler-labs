/* ==========================================================================
   Skeler Enterprise — enterprise-login.js
   Organization console sign-in. Uses the shared Skeler account (email/password
   or Google PKCE) and the shared subdomain session cookie from core.js; once
   signed in the browser returns to the requested console page.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const form = document.querySelector("[data-auth-form]");
  const msgEl = document.querySelector("[data-auth-msg]");
  const submitEl = document.querySelector("[data-auth-submit]");
  const emailEl = document.querySelector("[data-auth-email]");
  const passwordEl = document.querySelector("[data-auth-password]");
  const pwToggle = document.querySelector("[data-pw-toggle]");
  const googleBtn = document.querySelector("[data-google-signin]");
  const googleLabel = document.querySelector("[data-google-label]");

  document.querySelectorAll("[data-main-path]").forEach(function (link) {
    if (typeof S.mainAppURL === "function") {
      link.setAttribute("href", S.mainAppURL(link.getAttribute("data-main-path")));
    }
  });
  document.querySelectorAll("[data-year]").forEach(function (el) {
    el.textContent = String(new Date().getFullYear());
  });
  S.icons(document);

  let busy = false;

  function setMessage(text, kind) {
    msgEl.textContent = text || "";
    msgEl.className = "form-msg" + (text ? " show" : "") + (kind ? " " + kind : "");
  }

  function setBusy(next) {
    busy = next;
    submitEl.disabled = next;
    submitEl.setAttribute("aria-busy", String(next));
    if (next) {
      submitEl.dataset.label = submitEl.textContent;
      submitEl.textContent = "Signing in…";
    } else if (submitEl.dataset.label) {
      submitEl.textContent = submitEl.dataset.label;
      delete submitEl.dataset.label;
    }
  }

  function goNext() {
    window.location.replace(S.safeNext());
  }

  if (form) {
    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (busy) return;

      const email = emailEl.value.trim();
      const password = passwordEl.value;

      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
        setMessage("Enter a valid email address.", "bad");
        emailEl.focus();
        return;
      }
      if (password.length < 8) {
        setMessage("Passwords need at least 8 characters.", "bad");
        passwordEl.focus();
        return;
      }

      setBusy(true);
      setMessage("", "");
      try {
        await S.login(email, password);
        setMessage("Authenticated. Opening the console…", "ok");
        window.setTimeout(goNext, 320);
      } catch (err) {
        setMessage(
          err.status === 429
            ? "Too many attempts. Wait a few minutes before trying again."
            : err.message || "Authentication failed. Try again.",
          "bad"
        );
        setBusy(false);
      }
    });
  }

  if (pwToggle) {
    pwToggle.addEventListener("click", function () {
      const showing = passwordEl.type === "text";
      passwordEl.type = showing ? "password" : "text";
      pwToggle.textContent = showing ? "Show" : "Hide";
      pwToggle.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    });
  }

  // Google sign-in runs PKCE in this tab: the verifier stays in sessionStorage
  // and only its challenge travels to the API start endpoint.
  const VERIFIER_KEY = "sk_google_verifier";
  const NEXT_KEY = "sk_google_next";
  const INVITE_KEY = "sk_google_invite";

  function base64Url(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function pkceChallenge() {
    const crypto = window.crypto;
    if (!crypto || !crypto.getRandomValues || !crypto.subtle) return "";
    try {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      const verifier = base64Url(bytes);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      const challenge = base64Url(new Uint8Array(digest));
      try {
        window.sessionStorage.setItem(VERIFIER_KEY, verifier);
      } catch (err) {
        return "";
      }
      return challenge;
    } catch (err) {
      return "";
    }
  }

  if (googleBtn) {
    googleBtn.addEventListener("click", async function () {
      if (busy) return;
      setMessage("", "");
      try {
        window.sessionStorage.setItem(NEXT_KEY, S.safeNext());
        window.sessionStorage.removeItem(INVITE_KEY);
      } catch (err) {
        /* the callback still works without the remembered destination */
      }
      const challenge = await pkceChallenge();
      const redirect = window.location.origin + "/auth-callback";
      let url = S.apiBase + "/api/auth/google/start?redirect=" + encodeURIComponent(redirect);
      if (challenge) url += "&challenge=" + encodeURIComponent(challenge);
      googleBtn.disabled = true;
      googleBtn.setAttribute("aria-busy", "true");
      if (googleLabel) googleLabel.textContent = "Redirecting to Google…";
      window.location.assign(url);
    });
  }

  // A valid shared session skips the form. Only a definitive rejection from
  // the API clears the shared cookie; transient network failures keep it.
  (async function () {
    if (!S.session()) return;
    try {
      const data = await S.api("/api/auth/me", { skipAuthRedirect: true });
      S.setSession({
        token: S.authToken(),
        expiresAt: S.session().expiresAt,
        user: data.user,
      });
      window.location.replace(S.safeNext());
    } catch (err) {
      if (err.status === 401 || err.status === 403) S.clearSession();
    }
  })();
})();
