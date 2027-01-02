/* ==========================================================================
   Skeler Labs — login.js
   Sign-in and registration. On success the session token is stored by core.js
   and the browser is sent to the originally requested page.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const form = document.querySelector("[data-auth-form]");
  const titleEl = document.querySelector("[data-auth-title]");
  const subEl = document.querySelector("[data-auth-sub]");
  const msgEl = document.querySelector("[data-auth-msg]");
  const submitEl = document.querySelector("[data-auth-submit]");
  const emailEl = document.querySelector("[data-auth-email]");
  const handleEl = document.querySelector("[data-auth-handle]");
  const passwordEl = document.querySelector("[data-auth-password]");
  const handleField = document.querySelector("[data-handle-field]");
  const emailHelp = document.querySelector("[data-email-help]");
  const switchText = document.querySelector("[data-auth-switch-text]");
  const switchBtn = document.querySelector("[data-auth-switch]");
  const forgotRow = document.querySelector("[data-forgot-row]");
  const googleBtn = document.querySelector("[data-google-signin]");
  const googleLabel = document.querySelector("[data-google-label]");
  const authIconEl = document.querySelector("[data-auth-icon]");
  const tabs = Array.from(document.querySelectorAll("[data-auth-mode]"));

  const inviteCode = (new URLSearchParams(window.location.search).get("invite") || "")
    .trim()
    .toUpperCase()
    .slice(0, 16);
  let mode = new URLSearchParams(window.location.search).get("mode") === "register" || inviteCode
    ? "register"
    : "login";
  let busy = false;

  document.querySelectorAll("[data-year]").forEach(function (el) {
    el.textContent = String(new Date().getFullYear());
  });
  S.icons(document);

  function setMode(next) {
    mode = next;
    const registering = mode === "register";

    tabs.forEach(function (tab) {
      const active = tab.getAttribute("data-auth-mode") === mode;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });

    handleField.hidden = !registering;
    if (emailHelp) emailHelp.hidden = !registering;
    if (authIconEl) authIconEl.innerHTML = registering ? S.emoji("cool") : S.icon("lock");
    // Recovery only makes sense for an existing account.
    if (forgotRow) forgotRow.hidden = registering;
    if (registering) {
      titleEl.textContent = inviteCode ? "Join through your invite" : "Create your operator";
      subEl.textContent = inviteCode
        ? "Create your account and it will be linked to the operator who invited you."
        : "One account, every lab, permanent progress.";
      submitEl.textContent = "Create account";
      switchText.textContent = "Already registered?";
      switchBtn.textContent = "Sign in";
      passwordEl.setAttribute("autocomplete", "new-password");
      passwordEl.setAttribute("placeholder", "At least 8 characters");
    } else {
      titleEl.textContent = "Welcome back";
      subEl.textContent = "Sign in to continue your operation record.";
      submitEl.textContent = "Sign in";
      switchText.textContent = "New to Skeler Labs?";
      switchBtn.textContent = "Create an account";
      passwordEl.setAttribute("autocomplete", "current-password");
      passwordEl.setAttribute("placeholder", "Your password");
    }
    setMessage("", "");
  }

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
      submitEl.textContent = mode === "register" ? "Creating account…" : "Signing in…";
    } else if (submitEl.dataset.label) {
      submitEl.textContent = submitEl.dataset.label;
      delete submitEl.dataset.label;
    }
  }

  function focusFirstInvalid() {
    if (!emailEl.value.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(emailEl.value.trim())) {
      emailEl.focus();
      return;
    }
    passwordEl.focus();
  }

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (busy) return;

    const email = emailEl.value.trim();
    const password = passwordEl.value;
    const handle = handleEl.value.trim();

    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
      setMessage("Enter a valid email address.", "bad");
      focusFirstInvalid();
      return;
    }
    if (password.length < 8) {
      setMessage("Passwords need at least 8 characters.", "bad");
      passwordEl.focus();
      return;
    }
    if (mode === "register" && handle && !/^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$/.test(handle)) {
      setMessage("Handles are 3–24 characters: letters, digits, dot, dash or underscore.", "bad");
      handleEl.focus();
      return;
    }

    setBusy(true);
    setMessage("", "");
    try {
      if (mode === "register") {
        await S.register(email, password, handle, inviteCode);
      } else {
        await S.login(email, password);
      }
      setMessage(
        mode === "register"
          ? "Account created. Check your inbox to verify the address. Opening the range…"
          : "Authenticated. Opening the range…",
        "ok"
      );
      window.setTimeout(function () {
        window.location.replace(S.safeNext());
      }, mode === "register" ? 900 : 320);
    } catch (err) {
      const message = err.status === 429
        ? "Too many attempts. Wait a few minutes before trying again."
        : err.message || "Authentication failed. Try again.";
      setMessage(message, "bad");
      setBusy(false);
      if (err.status === 409) {
        setMode("login");
        emailEl.value = email;
        setMessage(message, "bad");
      }
    }
  });

  tabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      if (tab.getAttribute("data-auth-mode") !== mode) {
        setMode(tab.getAttribute("data-auth-mode"));
      }
    });
  });

  switchBtn.addEventListener("click", function () {
    setMode(mode === "register" ? "login" : "register");
    (mode === "register" ? handleEl : passwordEl).focus();
  });

  const pwToggle = document.querySelector("[data-pw-toggle]");
  pwToggle.addEventListener("click", function () {
    const showing = passwordEl.type === "text";
    passwordEl.type = showing ? "password" : "text";
    pwToggle.textContent = showing ? "Show" : "Hide";
    pwToggle.setAttribute("aria-label", showing ? "Show password" : "Hide password");
  });

  // Google sign-in runs PKCE in this tab: the verifier stays in sessionStorage
  // and only its hash travels to Supabase through the start endpoint.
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
        window.sessionStorage.setItem(INVITE_KEY, inviteCode);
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

  // An existing valid session goes straight through.
  (async function () {
    if (!S.session()) {
      setMode(mode);
      return;
    }
    try {
      const data = await S.api("/api/auth/me", { skipAuthRedirect: true });
      S.setSession({
        token: S.authToken(),
        expiresAt: S.session().expiresAt,
        user: data.user,
      });
      window.location.replace(S.safeNext());
    } catch (err) {
      S.clearSession();
      setMode(mode);
    }
  })();
})();
