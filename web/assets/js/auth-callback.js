/* ==========================================================================
   Skeler Labs — auth-callback.js
   Landing spot for the Supabase Google redirect. Finishes the PKCE exchange
   against the Go API, stores the local session and resumes the original page.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  const titleEl = document.querySelector("[data-callback-title]");
  const textEl = document.querySelector("[data-callback-text]");
  const backEl = document.querySelector("[data-callback-back]");
  const spinnerEl = document.querySelector("[data-callback-spin]");

  const VERIFIER_KEY = "sk_google_verifier";
  const NEXT_KEY = "sk_google_next";
  const INVITE_KEY = "sk_google_invite";

  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));

  function take(key) {
    try {
      const value = window.sessionStorage.getItem(key) || "";
      window.sessionStorage.removeItem(key);
      return value;
    } catch (err) {
      return "";
    }
  }

  function safeTarget(raw) {
    if (!raw) return "/";
    try {
      const target = new URL(raw, window.location.origin);
      if (target.origin !== window.location.origin) return "/";
      if (
        target.pathname === "/login" ||
        target.pathname === "/login.html" ||
        target.pathname === "/auth-callback" ||
        target.pathname === "/auth-callback.html"
      ) {
        return "/";
      }
      return target.pathname + target.search + target.hash;
    } catch (err) {
      return "/";
    }
  }

  function fail(message) {
    if (spinnerEl) spinnerEl.hidden = true;
    titleEl.textContent = "Sign-in failed";
    textEl.textContent = message;
    if (backEl) backEl.hidden = false;
  }

  const providerError =
    params.get("error_description") ||
    hash.get("error_description") ||
    params.get("error") ||
    hash.get("error");
  const code = params.get("code") || "";
  const accessToken = hash.get("access_token") || params.get("access_token") || "";
  const next = safeTarget(take(NEXT_KEY));
  const invite = take(INVITE_KEY);
  const verifier = take(VERIFIER_KEY);

  // Keep the one-time code or token out of the address bar and history.
  try {
    window.history.replaceState(null, "", "/auth-callback");
  } catch (err) {
    /* the exchange still completes if history cannot be rewritten */
  }

  (async function () {
    if (providerError) {
      fail("Google sign-in was cancelled or could not be completed. Try again, or sign in with email.");
      return;
    }

    const body = { invite: invite };
    if (code) {
      if (!verifier) {
        fail("The sign-in session expired. Go back and start again.");
        return;
      }
      body.code = code;
      body.codeVerifier = verifier;
    } else if (accessToken) {
      body.accessToken = accessToken;
    } else {
      fail("Google sign-in did not return a verification code. Try again from the sign-in page.");
      return;
    }

    try {
      const data = await S.api("/api/auth/google", {
        method: "POST",
        body: JSON.stringify(body),
        skipAuthRedirect: true,
      });
      S.applyAuthPayload(data);
      window.location.replace(next);
    } catch (err) {
      fail(
        err.status === 429
          ? "Too many sign-in attempts. Wait a few minutes and try again."
          : err.message || "Google sign-in failed. Try again from the sign-in page."
      );
    }
  })();
})();
