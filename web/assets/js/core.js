/* ==========================================================================
   Skeler Labs — core.js
   API client, session/auth helpers, icons, formatters and shared components.
   Everything hangs off window.Skeler so page scripts stay small.
   ========================================================================== */
(function () {
  "use strict";

  const cfg = window.SKELER_CONFIG || {};

  // ?api= is a development affordance. Honouring it on a production origin
  // would let a crafted link point the login form and bearer tokens at an
  // attacker's API, so it is limited to loopback pages unless the deployment
  // explicitly opts in with SKELER_CONFIG.apiOverride = true.
  function resolveApiBase(config) {
    const fallback = (config.apiBase || "http://localhost:8080").replace(/\/+$/, "");
    const override = new URLSearchParams(window.location.search).get("api");
    if (!override) return fallback;
    const host = window.location.hostname;
    const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    if (!loopback && config.apiOverride !== true) return fallback;
    try {
      const parsed = new URL(override, window.location.origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
      return parsed.href.replace(/\/+$/, "");
    } catch (err) {
      return fallback;
    }
  }

  const API_BASE = resolveApiBase(cfg);

  const CLIENT_KEY = "skeler.client.id";
  const CLIENT_RE = /^[A-Za-z0-9_-]{8,64}$/;
  const SESSION_KEY = "skeler.session";
  const SESSION_COOKIE = "skeler_session";

  /* ------------------------------------------------------------------ icons */

  const ICONS = {
    skull:
      '<path d="M12 2.6c-4.5 0-7.4 2.9-7.4 6.9 0 2.5 1.1 4.2 2.8 5.3v2.4c0 .8.6 1.4 1.4 1.4h6.4c.8 0 1.4-.6 1.4-1.4v-2.4c1.7-1.1 2.8-2.8 2.8-5.3 0-4-2.9-6.9-7.4-6.9Z"/><circle cx="9.1" cy="10.2" r="1.5"/><circle cx="14.9" cy="10.2" r="1.5"/><path d="m10.2 14.3 1.8-1.5 1.8 1.5"/><path d="M9.6 18.6v2.3M12 18.6v2.3M14.4 18.6v2.3"/>',
    grid:
      '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
    layers:
      '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
    route:
      '<circle cx="5.5" cy="6" r="2.3"/><circle cx="18.5" cy="18" r="2.3"/><path d="M7.8 6H14a3 3 0 0 1 0 6h-4a3 3 0 0 0 0 6h6.2"/>',
    trophy:
      '<path d="M8 21h8M12 17v4"/><path d="M7 3h10v5a5 5 0 0 1-10 0V3Z"/><path d="M7 5H4v1.5A3.5 3.5 0 0 0 7.5 10M17 5h3v1.5A3.5 3.5 0 0 1 16.5 10"/>',
    badge:
      '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m9 12 2 2 4-4"/>',
    book:
      '<path d="M4 19.5V5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2Z"/><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>',
    download:
      '<path d="M12 3v11"/><path d="m7.5 9.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/>',
    globe:
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z"/>',
    flag: '<path d="M6 21V4"/><path d="M6 4h11l-2.2 3.2L17 10.5H6"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronRight: '<path d="m9 6 6 6-6 6"/>',
    arrowRight: '<path d="M4 12h16"/><path d="m14 6 6 6-6 6"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3Z"/>',
    heart:
      '<path d="M12 20.4s-7.5-4.3-9.2-8.9A5.1 5.1 0 0 1 12 6.5a5.1 5.1 0 0 1 9.2 5c-1.7 4.6-9.2 8.9-9.2 8.9Z"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    shield:
      '<path d="M12 3 4.5 6v5.6c0 4.6 3.2 7.8 7.5 9.4 4.3-1.6 7.5-4.8 7.5-9.4V6L12 3Z"/>',
    flame:
      '<path d="M12 22c4 0 7-2.7 7-6.5 0-2.6-1.4-4.7-3.4-6.6-.6 1.7-1.7 2.8-3.1 3.3.2-2.7-1-5.2-3.5-7.2.2 3.5-4 5.4-4 10.5C5 19.3 8 22 12 22Z"/>',
    spark:
      '<path d="m12 2 2 6 6 2-6 2-2 6-2-6-6-2 6-2 2-6Z"/><path d="M19 15v4M17 17h4"/>',
    external:
      '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    lock:
      '<rect x="4.5" y="10" width="15" height="10" rx="2"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16.5 6.5l3 3M14 9l3 3"/>',
    terminal:
      '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
    radar:
      '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.3"/><path d="M12 12 18 6"/>',
    fingerprint:
      '<path d="M4.5 11a7.5 7.5 0 0 1 15 0v2"/><path d="M7.5 11a4.5 4.5 0 0 1 9 0v4a8 8 0 0 1-2.4 5.7"/><path d="M10.5 11a1.5 1.5 0 0 1 3 0v4a11 11 0 0 1-1.2 5"/><path d="M4.9 15.5A7.5 7.5 0 0 0 6 19"/>',
    box:
      '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    calendar:
      '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>',
    users:
      '<path d="M16 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20"/><circle cx="9" cy="7" r="3.5"/><path d="M22 20v-1.5a4 4 0 0 0-3-3.9M16 3.6a4 4 0 0 1 0 7"/>',
    userPlus:
      '<path d="M15 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20"/><circle cx="8.5" cy="7" r="3.5"/><path d="M19 8v6M16 11h6"/>',
    share:
      '<circle cx="18" cy="5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="19" r="2.6"/><path d="m8.4 10.8 7.2-4.2M8.4 13.2l7.2 4.2"/>',
    chat:
      '<path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.6L3 21l1.9-5.6A8.5 8.5 0 1 1 21 11.5Z"/><path d="M8.5 12h7M8.5 9h4"/>',
    alert:
      '<path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5"/><circle cx="12" cy="17.3" r=".6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.7" r=".6"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    server:
      '<rect x="3" y="4" width="18" height="6" rx="1.6"/><rect x="3" y="14" width="18" height="6" rx="1.6"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
    activity: '<path d="M3 12h4l2.5-7 4 14 2.5-7h5"/>',
    code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
    database:
      '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    copy:
      '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/>',
    receipt:
      '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
    mail:
      '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7.5 8.5 6 8.5-6"/>',
    trash:
      '<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7 7.6 20h8.8L17.5 7"/><path d="M10.5 11v5M13.5 11v5"/>',
    scale:
      '<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>',
    eye:
      '<path d="M2.2 12S6 5.5 12 5.5 21.8 12 21.8 12 18 18.5 12 18.5 2.2 12 2.2 12Z"/><circle cx="12" cy="12" r="3.2"/>',
    file:
      '<path d="M14 3v5h5"/><path d="M19 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5Z"/><path d="M9 13h6M9 17h4"/>',
    ticket:
      '<path d="M4 6.5h16V11a2 2 0 0 0 0 4v2.5H4V15a2 2 0 0 0 0-4V6.5Z"/><path d="M13.5 6.5v11"/>',
    upload:
      '<path d="M12 16V4.5"/><path d="m7.5 9 4.5-4.5L16.5 9"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    cpu:
      '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
    cap:
      '<path d="m12 4 10 5-10 5L2 9l10-5Z"/><path d="M6 11.2v4.3c0 1.6 2.7 2.9 6 2.9s6-1.3 6-2.9v-4.3"/><path d="M22 9v5.5"/>',
    building:
      '<path d="M3 21h18"/><path d="M5 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16"/><path d="M15 9h3a1 1 0 0 1 1 1v11"/><path d="M8 7.5h1M11 7.5h1M8 11h1M11 11h1M8 14.5h1M11 14.5h1"/>',
  };

  function icon(name, cls) {
    const inner = ICONS[name];
    if (!inner) return "";
    return (
      '<svg class="' + (cls || "") + '" width="16" height="16" viewBox="0 0 24 24" ' +
      'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + inner + "</svg>"
    );
  }

  function hydrateIcons(root) {
    const scope = root || document;
    scope.querySelectorAll("[data-icon]").forEach(function (el) {
      const name = el.getAttribute("data-icon");
      const cls = el.getAttribute("data-icon-class") || "";
      if (name) el.innerHTML = icon(name, cls);
    });
    scope.querySelectorAll("[data-emoji]").forEach(function (el) {
      const name = el.getAttribute("data-emoji");
      const cls = el.getAttribute("data-emoji-class") || "";
      if (name) el.innerHTML = emoji(name, cls);
    });
  }

  /* --------------------------------------------------------------- emoji */

  // Discord-style custom emoji used as semantic accents across the platform.
  // Absolute paths: nested routes like /u/<handle> serve pages from the root.
  const EMOJI = {
    verified: "RedCheckMark.gif",
    streak: "Fire.gif",
    xp: "sparkles_red.png",
    clear: "100_white.png",
    ticket: "diamond_ticket.png",
    staff: "staffs.png",
    alert: "warning.png",
    pending: "Loading.gif",
    heart: "White_Hearts.gif",
    flame: "Flame.gif",
    whatsapp: "Whatsapp_Icon.png",
    exam: "staff_trial.PNG",
    age18: "18.png",
    crown: "Admin.png",
    upvote: "BirdUpvote.gif",
    boost: "Booster.gif",
    butterfly: "Butterfly1.gif",
    tools: "CP.png",
    catjam: "CatJam.gif",
    catluv: "CatLuv.gif",
    clap: "Clap.gif",
    cool: "Cool_Pikachu.gif",
    cute: "Cute.gif",
    cry: "Neko.png",
    neon: "Neon_Fire.gif",
    violet: "Neysi.png",
    ghost: "Ogie.gif",
    partner: "Partner.webp",
    paw: "Paw_furry.gif",
    rules: "Rules_Purple.png",
    searching: "Tarkov_Search.gif",
    verify: "Verify.gif",
    rose: "White_rose.gif",
    heartPulse: "aw_white_heart.GIF",
    loading: "carregando_2.gif",
    cheer: "cheer10000.gif",
    developer: "developer.webp",
    dragon: "dragon_laugh.gif",
    shades: "emoji.png",
    devil: "emoji_7678.gif",
    inferno: "fogo_vermelho_aimlock10.GIF",
    gear: "gearSpinning.gif",
    kitten: "kittenlove.webp",
    ember: "l_flame.GIF",
    meow: "meowscary.gif",
    question: "question.png",
    hundred: "random.gif",
    darkrose: "rose76.GIF",
    star: "star.gif",
    typing: "typing11.GIF",
    verifiedPulse: "verified_red.gif",
    verifyPulse: "verify_animated.gif",
    vibe: "vibe.gif",
    magic: "white_magic82.GIF",
  };

  function emoji(name, cls) {
    const file = EMOJI[name];
    if (!file) return "";
    return (
      '<img class="emoji' + (cls ? " " + cls : "") + '" src="/assets/img/emojis/' + file +
      '" width="16" height="16" alt="" aria-hidden="true" loading="lazy" decoding="async">'
    );
  }

  /* -------------------------------------------------------------- identity */

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, function (b) {
      return b.toString(16).padStart(2, "0");
    }).join("");
    return (
      hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" +
      hex.slice(16, 20) + "-" + hex.slice(20)
    );
  }

  let cachedClientId = "";

  function clientId() {
    if (cachedClientId) return cachedClientId;
    try {
      let id = window.localStorage.getItem(CLIENT_KEY);
      if (!id || !CLIENT_RE.test(id)) {
        id = "sk_" + uuid().replace(/-/g, "").slice(0, 24);
        window.localStorage.setItem(CLIENT_KEY, id);
      }
      cachedClientId = id;
    } catch (err) {
      cachedClientId = "sk_" + uuid().replace(/-/g, "").slice(0, 24);
    }
    return cachedClientId;
  }

  function resetClientId() {
    try {
      window.localStorage.removeItem(CLIENT_KEY);
    } catch (err) {
      /* ignore */
    }
    cachedClientId = "";
    return clientId();
  }

  // Once an account is known, the browser uses its client id. The server
  // ignores the header while signed in, but this keeps a later login from
  // re-checking already merged progress on every request.
  function adoptClientId(id) {
    if (!id || !CLIENT_RE.test(id)) return;
    try {
      window.localStorage.setItem(CLIENT_KEY, id);
    } catch (err) {
      /* ignore */
    }
    cachedClientId = id;
  }

  /* --------------------------------------------------------------- session */

  let cachedSession = null;

  // app.skelersecurity.space and enterprise.skelersecurity.space are separate
  // deployments, so the session is mirrored into a first-party cookie scoped
  // to the shared parent domain. One sign-in then works on both hosts.
  function sessionCookieDomain() {
    const host = String(window.location.hostname || "").toLowerCase();
    if (host === "skelersecurity.space" || host.endsWith(".skelersecurity.space")) {
      return ".skelersecurity.space";
    }
    return "";
  }

  function normalizeSession(parsed) {
    if (!parsed || !parsed.token || !parsed.user) return null;
    if (parsed.expiresAt && new Date(parsed.expiresAt).getTime() < Date.now()) return null;
    return parsed;
  }

  function readCookieSession() {
    try {
      const parts = String(document.cookie || "").split("; ");
      for (let i = 0; i < parts.length; i++) {
        const pair = parts[i];
        const eq = pair.indexOf("=");
        if (eq === -1 || pair.slice(0, eq).trim() !== SESSION_COOKIE) continue;
        return normalizeSession(JSON.parse(decodeURIComponent(pair.slice(eq + 1))));
      }
    } catch (err) {
      /* ignore unreadable cookies */
    }
    return null;
  }

  function writeCookieSession(session) {
    try {
      let cookie = SESSION_COOKIE + "=" + encodeURIComponent(JSON.stringify(session)) +
        "; Path=/; SameSite=Lax";
      const domain = sessionCookieDomain();
      if (domain) cookie += "; Domain=" + domain;
      if (window.location.protocol === "https:") cookie += "; Secure";
      if (session.expiresAt) {
        const expires = new Date(session.expiresAt);
        if (!isNaN(expires.getTime())) cookie += "; Expires=" + expires.toUTCString();
      }
      document.cookie = cookie;
    } catch (err) {
      /* cookies can be blocked; local storage still covers this origin */
    }
  }

  function clearCookieSession() {
    try {
      document.cookie = SESSION_COOKIE + "=; Max-Age=0; Path=/; SameSite=Lax";
      const domain = sessionCookieDomain();
      if (domain) {
        document.cookie = SESSION_COOKIE + "=; Max-Age=0; Path=/; SameSite=Lax; Domain=" + domain;
      }
    } catch (err) {
      /* ignore */
    }
  }

  function readSession() {
    if (cachedSession) return cachedSession;
    // The shared cookie wins so a sign-in or sign-out on either host is
    // reflected on the other, even when this origin kept an older localStorage copy.
    let stored = readCookieSession();
    if (stored) {
      cachedSession = stored;
      try {
        window.localStorage.setItem(SESSION_KEY, JSON.stringify(stored));
      } catch (err) {
        /* the shared cookie alone carries the session */
      }
      return cachedSession;
    }
    try {
      const raw = window.localStorage.getItem(SESSION_KEY);
      if (raw) stored = normalizeSession(JSON.parse(raw));
      if (raw && !stored) window.localStorage.removeItem(SESSION_KEY);
    } catch (err) {
      stored = null;
    }
    if (stored) writeCookieSession(stored);
    cachedSession = stored;
    return cachedSession;
  }

  function setSession(payload) {
    cachedSession = {
      token: payload.token,
      expiresAt: payload.expiresAt,
      user: payload.user,
    };
    try {
      window.localStorage.setItem(SESSION_KEY, JSON.stringify(cachedSession));
    } catch (err) {
      /* storage can be unavailable; the in-memory session still works */
    }
    writeCookieSession(cachedSession);
    return cachedSession;
  }

  function updateUser(user) {
    const session = readSession();
    if (!session || !user) return session;
    return setSession({
      token: session.token,
      expiresAt: session.expiresAt,
      user: user,
    });
  }

  function clearSession() {
    cachedSession = null;
    try {
      window.localStorage.removeItem(SESSION_KEY);
    } catch (err) {
      /* ignore */
    }
    clearCookieSession();
    resetClientId();
  }

  function currentUser() {
    const session = readSession();
    return session ? session.user : null;
  }

  function authToken() {
    const session = readSession();
    return session ? session.token : "";
  }

  function isAdmin() {
    const user = currentUser();
    return Boolean(user && user.role === "admin");
  }

  function loginPath() {
    const here = window.location.pathname;
    if (here === "/login" || here === "/login.html") return "/login";
    return "/login?next=" + encodeURIComponent(here + window.location.search);
  }

  function requireAuth() {
    const session = readSession();
    if (!session) {
      window.location.replace(loginPath());
      return null;
    }
    return session;
  }

  function applyAuthPayload(data) {
    if (data && data.user) adoptClientId(data.user.clientId);
    return setSession({
      token: data.token,
      expiresAt: data.expiresAt,
      user: data.user,
    });
  }

  function login(email, password) {
    return api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: email, password: password }),
    }).then(applyAuthPayload);
  }

  function register(email, password, handle, invite) {
    const body = { email: email, password: password, handle: handle || "" };
    const code = String(invite || "").trim().toUpperCase();
    if (code) body.invite = code;
    return api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(body),
    }).then(applyAuthPayload);
  }

  async function logout() {
    try {
      if (authToken()) {
        await api("/api/auth/logout", { method: "POST", skipAuthRedirect: true });
      }
    } catch (err) {
      /* the local session is cleared regardless */
    }
    clearSession();
    window.location.replace("/login");
  }

  function safeNext() {
    const raw = new URLSearchParams(window.location.search).get("next") || "";
    if (!raw) return "/";
    let target;
    try {
      target = new URL(raw, window.location.origin);
    } catch (err) {
      return "/";
    }
    // Resolve before comparing so "//evil.test", "/\\evil.test" and encoded
    // variants are judged by their real origin rather than by string shape.
    if (target.origin !== window.location.origin) return "/";
    if (target.pathname === "/login" || target.pathname === "/login.html") return "/";
    return target.pathname + target.search + target.hash;
  }

  /* ------------------------------------------------------------- api client */

  function ApiError(message, status, code) {
    const err = new Error(message);
    err.name = "ApiError";
    err.status = status;
    err.code = code;
    return err;
  }

  async function api(path, options) {
    const opts = options || {};
    const headers = new Headers(opts.headers || {});
    headers.set("X-Client-Id", clientId());
    headers.set("Accept", "application/json");
    const token = authToken();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", "Bearer " + token);
    }
    if (opts.body && !headers.has("Content-Type") && !(window.FormData && opts.body instanceof window.FormData)) {
      headers.set("Content-Type", "application/json");
    }

    const fetchOpts = Object.assign({}, opts, { headers: headers });
    delete fetchOpts.skipAuthRedirect;

    let res;
    try {
      res = await fetch(API_BASE + path, fetchOpts);
    } catch (err) {
      throw ApiError("Cannot reach the Skeler API. Check that it is running and allowed to accept this origin.", 0, "network");
    }

    let data = null;
    const type = res.headers.get("content-type") || "";
    if (type.indexOf("application/json") !== -1) {
      data = await res.json().catch(function () {
        return null;
      });
    }

    if (!res.ok) {
      const message = (data && (data.message || data.error)) || "Request failed (" + res.status + ")";
      if (res.status === 401 && token && !opts.skipAuthRedirect &&
          path.indexOf("/api/auth/") !== 0 && !/login\.html$/.test(window.location.pathname)) {
        clearSession();
        window.location.replace(loginPath());
      }
      throw ApiError(message, res.status, data && data.error);
    }
    return data;
  }

  /* ------------------------------------------------------------- utilities */

  function escapeHtml(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function qs(params) {
    const search = new URLSearchParams();
    Object.keys(params).forEach(function (key) {
      const value = params[key];
      if (value !== undefined && value !== null && value !== "" && value !== false) {
        search.set(key, value);
      }
    });
    const str = search.toString();
    return str ? "?" + str : "";
  }

  function param(name, fallback) {
    const value = new URLSearchParams(window.location.search).get(name);
    return value === null || value === "" ? fallback : value;
  }

  function debounce(fn, wait) {
    let handle;
    return function () {
      const args = arguments;
      clearTimeout(handle);
      handle = setTimeout(function () {
        fn.apply(null, args);
      }, wait || 200);
    };
  }

  function plural(count, singular, pluralWord) {
    return count === 1 ? singular : pluralWord || singular + "s";
  }

  function formatCount(value) {
    return new Intl.NumberFormat("en-US").format(Number(value) || 0);
  }

  function formatXP(value) {
    return formatCount(value) + " XP";
  }

  // Human label for a rank payload. Elite carries its global board position,
  // so it renders as "Elite #37" instead of a grade.
  function rankLabel(profile) {
    if (!profile) return "";
    const base = profile.rankLabel || profile.rank || "Newbie";
    const position = Number(profile.rankPosition) || 0;
    return profile.rank === "Elite" && position ? base + " #" + position : base;
  }

  // Each rung of the ladder carries the same glyph the Manual uses, so the
  // dashboard crest reflects the current rank instead of one shared stamp.
  const RANK_GLYPHS = {
    Newbie: "skull",
    Prowler: "radar",
    Breaker: "target",
    Operator: "terminal",
    Reaper: "flame",
    Ghost: "fingerprint",
    Revenant: "spark",
    Elite: "trophy",
  };

  function rankGlyph(profile) {
    return (profile && RANK_GLYPHS[profile.rank]) || "skull";
  }

  // Rank insignia: admin-assigned artwork when present, otherwise the glyph
  // this rank uses in the ladder. Size and frame come from the calling
  // surface's CSS.
  function rankInsignia(profile, fallbackName, cls) {
    const url = profile && profile.rankIcon ? String(profile.rankIcon) : "";
    if (url) {
      return (
        '<img class="' + (cls || "") + '" src="' + escapeHtml(url) +
        '" alt="" loading="lazy" decoding="async">'
      );
    }
    return icon(fallbackName || rankGlyph(profile), cls);
  }

  function formatSize(mb) {
    const n = Number(mb) || 0;
    if (!n) return "—";
    return n >= 1024 ? (n / 1024).toFixed(1).replace(/\.0$/, "") + " GB" : n + " MB";
  }

  function shortDate(value) {
    if (!value) return "-";
    const date = new Date(value);
    if (isNaN(date.getTime())) return "-";
    return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  }

  // Deadlines (refund windows, receipt deletion) need the clock, not just the
  // day, so they get their own compact formatter.
  function shortDateTime(value) {
    if (!value) return "-";
    const date = new Date(value);
    if (isNaN(date.getTime())) return "-";
    return date.toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function timeAgo(value) {
    const date = new Date(value);
    if (isNaN(date.getTime())) return "";
    const seconds = Math.round((Date.now() - date.getTime()) / 1000);
    if (seconds < 60) return "just now";
    const units = [
      ["year", 31536000],
      ["month", 2592000],
      ["week", 604800],
      ["day", 86400],
      ["hour", 3600],
      ["minute", 60],
    ];
    for (let i = 0; i < units.length; i++) {
      const amount = Math.floor(seconds / units[i][1]);
      if (amount >= 1) return amount + " " + units[i][0] + (amount > 1 ? "s" : "") + " ago";
    }
    return "just now";
  }

  function percent(part, total) {
    if (!total) return 0;
    return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
  }

  function initials(handle) {
    const raw = String(handle || "agent").replace(/^agent[_-]?/i, "");
    const clean = raw.replace(/[^a-z0-9]/gi, "");
    return (clean.slice(0, 2) || "AG").toUpperCase();
  }

  function avatar(subject, size) {
    // Accounts may pick a portrait from the admin-curated library. Without one
    // the fallback is a flat stamped initials badge — no generated gradients.
    const isObject = subject && typeof subject === "object";
    const handle = isObject ? subject.handle || subject.name || "" : subject;
    const url = isObject ? subject.avatarUrl || "" : "";
    const cls = "avatar" + (size ? " " + size : "");
    if (url) {
      return (
        '<span class="' + cls + ' has-img">' +
          '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(handle) + '" loading="lazy" decoding="async">' +
        "</span>"
      );
    }
    return (
      '<span class="' + cls + '" aria-hidden="true">' + escapeHtml(initials(handle)) + "</span>"
    );
  }

  function stars(rating) {
    const filled = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
    let out = '<span class="stars" aria-label="' + filled + ' out of 5">';
    for (let i = 0; i < 5; i++) {
      out += icon("star", i < filled ? "" : "off");
    }
    return out + "</span>";
  }

  const TYPE_META = {
    download: { label: "Download", icon: "download", glyph: "box", tone: "tone-red" },
    hosted: { label: "Hosted", icon: "globe", glyph: "terminal", tone: "tone-red" },
    challenge: { label: "Challenge", icon: "flag", glyph: "skull", tone: "tone-red" },
  };

  const DIFF_META = {
    "very-easy": "Very easy",
    easy: "Easy",
    medium: "Medium",
    hard: "Hard",
    insane: "Insane",
  };

  const OS_META = {
    web: { label: "Web", icon: "globe" },
    linux: { label: "Linux", icon: "terminal" },
    windows: { label: "Windows", icon: "grid" },
    android: { label: "Android", icon: "cpu" },
    network: { label: "Network", icon: "activity" },
    multi: { label: "Multi", icon: "layers" },
  };

  function typeMeta(type) {
    return TYPE_META[type] || { label: type || "Lab", icon: "box", glyph: "box", tone: "tone-bone" };
  }

  function diffLabel(diff) {
    return DIFF_META[diff] || diff || "Unrated";
  }

  function diffEmoji(diff, cls) {
    const key = diff === "easy" ? "ember"
      : diff === "medium" ? "flame"
        : diff === "hard" ? "inferno"
          : diff === "insane" ? "devil" : "";
    return key ? emoji(key, cls) : "";
  }

  function osMeta(os) {
    return OS_META[os] || { label: os || "—", icon: "server" };
  }

  const ACCESS_META = {
    locked: { label: "Premium", icon: "lock", note: "Active subscription required" },
    early: { label: "Early access", icon: "clock", note: "Subscribers play now" },
    scheduled: { label: "Scheduled", icon: "calendar", note: "Not released yet" },
    open: { label: "Open", icon: "check", note: "" },
  };

  function accessMeta(lab) {
    const access = lab && lab.access;
    const state = access && access.state ? access.state : "open";
    const meta = ACCESS_META[state] || ACCESS_META.open;
    const tier = (access && access.tier) || (lab && lab.accessTier) || "free";
    const advanceLocked = state === "locked" && tier === "advance";
    const enterpriseLocked = advanceLocked && lab && lab.category === "Enterprise Environments";
    return {
      state: state,
      label: enterpriseLocked ? "Enterprise Environments" : advanceLocked ? "Advance Labs" : meta.label,
      icon: meta.icon,
      note: advanceLocked ? "Advance Labs subscription required" : meta.note,
      tier: tier,
      opensAt: (access && access.opensAt) || "",
    };
  }

  function monthLabel(lab) {
    return lab && lab.monthLabel ? lab.monthLabel : "";
  }

  // Older demo rows carried " ( DEMO LAB )" inside the title. The catalogue
  // shows a pill instead, so the suffix is stripped wherever a title renders.
  function labTitle(lab) {
    const title = String((lab && lab.title) || "");
    return title.replace(/\s*\(\s*demo(?:\s*lab)?\s*\)\s*$/i, "").trim() || title;
  }

  // The current calendar month, used for chapter labels in the shell.
  function currentMonthLabel() {
    return new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" });
  }

  function whatsappUrl(message) {
    const number = String(cfg.whatsapp || "").replace(/[^0-9]/g, "");
    const text = message || "Hi Skeler Labs — I would like to start a membership.";
    return "https://wa.me/" + number + "?text=" + encodeURIComponent(text);
  }

  // The Pro plan is served by /api/plans so price and benefits stay editable
  // from the admin portal. This fallback keeps CTAs usable while it loads.
  const FALLBACK_PRO = {
    slug: "pro",
    name: "Pro / Student",
    tagline: "For serious students: drop-day labs on a priority queue with 90-minute sessions.",
    pricePkr: 1000,
    priceUsd: 4,
    periodDays: 30,
    features: [
      "40 machine-hours per month",
      "Priority queue when the pool is busy",
      "90-minute lab sessions",
      "WireGuard VPN + TCP relay fallback",
      "New labs on drop day",
      "Retired premium labs included",
    ],
    paymentTill: "860008826",
    paymentQr: "assets/img/payment-qr.webp",
    paymentNote: "Scan the QR or pay to the till ID, or send USD by bank transfer, then upload the receipt screenshot for verification.",
  };

  const FALLBACK_SQUAD = {
    slug: "squad",
    name: "Squad",
    tagline: "For friends and university groups: three Pro accounts with invite codes.",
    pricePkr: 2500,
    priceUsd: 9,
    periodDays: 30,
    features: [
      "3 accounts on Pro",
      "Two invite codes for friends at sign-up",
      "40 machine-hours per month per account",
      "Priority queue and 90-minute sessions",
      "New labs on drop day",
    ],
    paymentTill: "860008826",
    paymentQr: "assets/img/payment-qr.webp",
    paymentNote: "Scan the QR or pay to the till ID, or send USD by bank transfer, then upload the receipt screenshot for verification.",
  };

  const FALLBACK_ADVANCE = {
    slug: "advance",
    name: "Advance Labs",
    tagline: "Enterprise Environments, Lightsaber and heavy VPN labs only.",
    pricePkr: 2000,
    priceUsd: 7,
    periodDays: 30,
    features: [
      "Enterprise Environments and Lightsaber",
      "Heavy VPN lab machines",
      "Exclusive to Advance Labs — not included in Pro or Squad",
      "Separate subscription, independent of Pro and Squad",
    ],
    paymentTill: "860008826",
    paymentQr: "assets/img/payment-qr.webp",
    paymentNote: "Scan the QR or pay to the till ID, or send USD by bank transfer, then upload the receipt screenshot for verification.",
  };

  function planBySlug(slug) {
    const list = state.plans || [];
    const found = list.filter(function (plan) { return plan.slug === slug; })[0];
    if (found) return found;
    if (slug === "advance") return FALLBACK_ADVANCE;
    if (slug === "squad") return FALLBACK_SQUAD;
    if (slug === "pro") return FALLBACK_PRO;
    return null;
  }

  // premiumActive refers to the Pro/Squad membership specifically. Advance Labs
  // is a separate subscription reported by currentTier.
  function premiumActive(user) {
    if (!user) return false;
    if (user.role === "admin") return true;
    if (user.planTier === "advance") return false;
    if (user.planTier === "pro" || user.planTier === "squad") {
      return !user.subscriptionEndsAt || new Date(user.subscriptionEndsAt).getTime() > Date.now();
    }
    if (user.plan !== "premium") return false;
    return !user.planExpiresAt || new Date(user.planExpiresAt).getTime() > Date.now();
  }

  // currentTier collapses the legacy plan flag into the tier model the API
  // returns. Admins are shown as their own state by callers that care.
  function currentTier(user) {
    if (!user) return "free";
    if (user.role === "admin") return "pro";
    if (user.planTier === "advance") {
      const active = !user.subscriptionEndsAt || new Date(user.subscriptionEndsAt).getTime() > Date.now();
      return active ? "advance" : "free";
    }
    if (!premiumActive(user)) return "free";
    return user.planTier === "squad" ? "squad" : "pro";
  }

  function phoneVerified(user) {
    return Boolean(user && user.phoneVerified);
  }

  function proPlan() {
    if (state.proPlan) return state.proPlan;
    const list = state.plans || [];
    return (
      list.filter(function (plan) { return plan.slug === "pro"; })[0] ||
      list[0] ||
      FALLBACK_PRO
    );
  }

  // Plan prices live in PKR with an explicit USD amount set in the admin
  // portal. Older rows without a USD price fall back to the floor conversion.
  function pkrToUsd(pkr) {
    const rate = Number(cfg.usdRate) || 280;
    const amount = Number(pkr) || 0;
    if (amount <= 0) return 0;
    return Math.max(1, Math.floor(amount / rate));
  }

  function planUsd(plan) {
    const subject = plan || {};
    const explicit = Number(subject.priceUsd);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    return pkrToUsd(subject.pricePkr);
  }

  function usdPrice(pkr) {
    return "$" + formatCount(pkrToUsd(pkr));
  }

  function pkrPrice(pkr) {
    return "PKR " + formatCount(pkr);
  }

  function dualPrice(pkr) {
    const amount = Number(pkr) || 0;
    return amount > 0 ? usdPrice(amount) + " (" + pkrPrice(amount) + ")" : "$0";
  }

  // dualMoney renders an explicit USD amount beside its PKR amount, used by
  // plans and Machine Hunt seats whose USD price is operator-set.
  function dualMoney(usd, pkr) {
    const usdAmount = Number(usd) || 0;
    const pkrAmount = Number(pkr) || 0;
    if (usdAmount <= 0 && pkrAmount <= 0) return "$0";
    if (usdAmount <= 0) return pkrPrice(pkrAmount);
    if (pkrAmount <= 0) return "$" + formatCount(usdAmount);
    return "$" + formatCount(usdAmount) + " (" + pkrPrice(pkrAmount) + ")";
  }

  function bankTransfer() {
    const b = cfg.bankTransfer || {};
    return {
      accountNumber: String(b.accountNumber || "089120241296"),
      iban: String(b.iban || "PK17MSHQ000008912"),
      swift: String(b.swift || "MSHQPKKK"),
    };
  }

  const BANK_ROWS = [
    { key: "accountNumber", label: "Account number", toast: "Account number copied." },
    { key: "iban", label: "IBAN", toast: "IBAN copied." },
    { key: "swift", label: "SWIFT", toast: "SWIFT code copied." },
  ];

  function bankTransferHTML() {
    const details = bankTransfer();
    return (
      '<dl class="bank-rows">' +
        BANK_ROWS.map(function (row) {
          return (
            '<div class="bank-row">' +
              "<dt>" + escapeHtml(row.label) + "</dt>" +
              "<dd><code>" + escapeHtml(details[row.key]) + "</code>" +
                '<button class="btn btn-sm btn-ghost" type="button" data-bank-copy="' + row.key +
                  '" aria-label="Copy ' + escapeHtml(row.label) + '">' + icon("copy") + "Copy</button>" +
              "</dd>" +
            "</div>"
          );
        }).join("") +
      "</dl>"
    );
  }

  function wireBankCopy(root) {
    const scope = root || document;
    scope.querySelectorAll("[data-bank-copy]").forEach(function (button) {
      if (button.getAttribute("data-bank-wired")) return;
      button.setAttribute("data-bank-wired", "1");
      button.addEventListener("click", function () {
        const key = button.getAttribute("data-bank-copy");
        const row = BANK_ROWS.filter(function (item) { return item.key === key; })[0];
        const value = bankTransfer()[key] || "";
        if (!value) return;
        copyText(value).then(function () {
          toast((row && row.toast) || "Copied.", "ok");
        }).catch(function () {
          toast("Could not copy. Select the value manually.", "warn");
        });
      });
    });
  }

  function planPrice(plan) {
    const subject = plan || proPlan();
    const amount = Number(subject.pricePkr) || 0;
    const days = Number(subject.periodDays) || 30;
    const period = days === 7 ? "week" : days === 365 ? "year" : days === 30 ? "month" : days + " days";
    const usdAmount = planUsd(subject);
    const usd = "$" + formatCount(usdAmount);
    const pkr = pkrPrice(amount);
    return {
      amount: amount,
      usdAmount: usdAmount,
      period: period,
      price: usd,
      pkr: pkr,
      pkrLabel: pkr + " / " + period,
      label: usd + " / " + period,
      both: usd + " / " + period + " · " + pkr,
    };
  }

  function upgradeMessage(subject, subjectPlan) {
    const plan = subjectPlan || proPlan();
    const price = planPrice(plan);
    const who = subject ? " for the account " + (subject.email || subject.handle) + "." : ".";
    return "Hi Skeler Labs — I would like " + plan.name + " (" + price.both + ")" + who;
  }

  function labHref(lab) {
    return "/lab?slug=" + encodeURIComponent(lab.slug);
  }

  /* --------------------------------------------------------------- toasts */

  function ensureToasts() {
    let host = document.getElementById("toasts");
    if (!host) {
      host = document.createElement("div");
      host.id = "toasts";
      host.className = "toasts";
      host.setAttribute("role", "status");
      host.setAttribute("aria-live", "polite");
      document.body.appendChild(host);
    }
    return host;
  }

  function toast(message, kind) {
    const host = ensureToasts();
    const type = kind || "info";
    const el = document.createElement("div");
    el.className = "toast " + (type === "info" ? "" : type);
    el.innerHTML =
      icon(type === "ok" ? "check" : type === "warn" ? "alert" : "info") +
      "<span>" + escapeHtml(message) + "</span>";
    host.appendChild(el);
    window.setTimeout(function () {
      el.classList.add("leaving");
      window.setTimeout(function () {
        el.remove();
      }, 220);
    }, 4200);
    return el;
  }

  /* ---------------------------------------------------------- shared views */

  // Turns a thumbnail link into a safe CSS background-image declaration.
  // Quotes, parentheses, backslashes and whitespace are percent-encoded so the
  // value cannot break out of the style attribute.
  // Stored media paths like "assets/img/x.png" are root-relative in intent;
  // anchor them so pages served from /lab/<slug> or /module/<slug> resolve them.
  function assetURL(url) {
    const value = String(url || "").trim();
    if (!value) return "";
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(value)) return value;
    return "/" + value;
  }

  function thumbStyle(url) {
    const value = assetURL(url);
    if (!value) return "";
    const safe = value.replace(/["'()\\\s]/g, function (ch) {
      return "%" + ch.charCodeAt(0).toString(16).toUpperCase();
    });
    return "background-image:url(&quot;" + escapeHtml(safe) + "&quot;)";
  }

  // Whole-day countdown used for the weekly Monday drops. Returns an empty
  // string when the timestamp is missing or unreadable.
  function dropCountdown(when) {
    if (!when) return "";
    const target = new Date(when);
    if (isNaN(target.getTime())) return "";
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    target.setHours(0, 0, 0, 0);
    const days = Math.round((target.getTime() - today.getTime()) / 86400000);
    if (days <= 0) return "today";
    if (days === 1) return "tomorrow";
    return "in " + days + " days";
  }

  function labCard(lab) {
    const type = typeMeta(lab.labType);
    const os = osMeta(lab.os);
    const title = labTitle(lab);
    const points = Number(lab.points) || 0;
    const href = labHref(lab);
    const access = accessMeta(lab);
    const gated = access.state !== "open";
    const accessLabel = access.state === "early" && access.opensAt
      ? "Drop " + dropCountdown(access.opensAt)
      : access.label;
    const solved = lab.solved
      ? '<span class="solved-mark">' + emoji("verified") + "Solved</span>"
      : "";
    const art = lab.solved && lab.labType === "download"
      ? '<span class="lab-art-bg" aria-hidden="true"></span>'
      : lab.thumbnail
        ? '<span class="lab-art-spot" aria-hidden="true"></span>' +
          '<span class="lab-art-glyph is-img" style="' + thumbStyle(lab.thumbnail) + '"></span>'
        : '<span class="lab-art-glyph">' + icon(type.glyph) + "</span>";
    return (
      '<article class="lab-card ' + type.tone + (lab.solved ? " is-solved" : "") +
        (gated ? " is-gated" : "") + '">' +
        '<a class="lab-art" href="' + href + '" aria-label="Open ' + escapeHtml(title) + '">' +
          '<span class="lab-badges">' +
            '<span class="type-badge type-' + escapeHtml(lab.labType) + '">' +
              icon(type.icon) + escapeHtml(type.label) +
            "</span>" +
            (lab.isDemo ? '<span class="demo-pill">Demo</span>' : "") +
          "</span>" +
          (gated ? '<span class="access-mark access-' + escapeHtml(access.state) + '">' +
            icon(access.icon) + escapeHtml(accessLabel) + "</span>" : solved) +
          art +
          '<span class="lab-art-code">' + escapeHtml(lab.category || "Skeler Labs") + "</span>" +
        "</a>" +
        '<div class="lab-body">' +
          '<div class="lab-kicker">' +
            '<span class="diff diff-' + escapeHtml(lab.difficulty) + '">' +
              diffEmoji(lab.difficulty) + escapeHtml(diffLabel(lab.difficulty)) +
            "</span>" +
            (monthLabel(lab) ? '<span class="lab-month">' + escapeHtml(monthLabel(lab)) + "</span>" : "") +
            '<span class="lab-points' + (points ? "" : " zero") + '">' +
              (points ? emoji("xp") + "+" + formatCount(points) + " XP" : "PRACTICE") +
            "</span>" +
          "</div>" +
          '<h3><a href="' + href + '">' + escapeHtml(title) + "</a></h3>" +
          '<p class="lab-tagline">' + escapeHtml(lab.tagline) + "</p>" +
          '<div class="lab-foot">' +
            '<span class="meta-item">' + icon(os.icon) + escapeHtml(os.label) + "</span>" +
            '<span class="meta-item">' + icon("users") + formatCount(lab.solves) + "</span>" +
            '<span class="meta-item star">' + emoji("star") + (Number(lab.rating) || 0).toFixed(1) + "</span>" +
            '<a class="go" href="' + href + '" aria-label="Open ' + escapeHtml(title) + '">' +
              icon("arrowRight") +
            "</a>" +
          "</div>" +
        "</div>" +
      "</article>"
    );
  }

  function skeletonCards(count) {
    let out = "";
    for (let i = 0; i < count; i++) {
      out += '<div class="skel" style="height:312px"></div>';
    }
    return out;
  }

  function emptyState(iconName, title, text, action) {
    const key = iconName || "search";
    const mark = key.indexOf("emoji:") === 0 ? emoji(key.slice(6)) : icon(key);
    return (
      '<div class="empty-state">' +
        mark +
        "<h3>" + escapeHtml(title) + "</h3>" +
        "<p>" + escapeHtml(text) + "</p>" +
        (action || "") +
      "</div>"
    );
  }

  function copyText(text) {
    const fallback = function () {
      return new Promise(function (resolve, reject) {
        try {
          const area = document.createElement("textarea");
          area.value = text;
          area.setAttribute("readonly", "");
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          const ok = document.execCommand("copy");
          area.remove();
          if (ok) resolve();
          else reject(new Error("copy command was rejected"));
        } catch (err) {
          reject(err);
        }
      });
    };

    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(fallback);
    }
    return fallback();
  }

  function downloadUrl(slug) {
    return API_BASE + "/api/labs/" + encodeURIComponent(slug) + "/download";
  }

  // Downloads behind the paywall need a short-lived signed ticket because a
  // browser navigation cannot carry the bearer token. Open free labs fall back
  // to the plain URL, which also works for signed-out visitors. Premium labs
  // always need a ticket, so a signed-out visitor is sent to sign in instead.
  async function downloadLab(lab) {
    const value = typeof lab === "string" ? lab : lab && lab.slug;
    if (!value) throw new Error("Unknown lab.");
    const premium = typeof lab === "object" && lab &&
      (lab.accessTier === "premium" ||
        lab.category === "Advance Labs" ||
        lab.category === "Enterprise Environments");
    try {
      const data = await api("/api/labs/" + encodeURIComponent(value) + "/download-ticket", {
        method: "POST",
      });
      window.location.href = API_BASE + data.url;
    } catch (err) {
      if (err && err.status === 401) {
        window.location.href = premium ? loginPath() : downloadUrl(value);
        return;
      }
      throw err;
    }
  }

  function emitProgress() {
    document.dispatchEvent(new CustomEvent("skeler:progress"));
  }

  /* ---------------------------------------------------------------- dialogs */

  // openDialog builds a scrim + centered card, wires Escape/scrim dismissal
  // and restores focus. Every modal on the site uses this so behavior stays
  // consistent.
  function openDialog(html, options) {
    const opts = options || {};
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    const card = document.createElement("div");
    card.className = "modal-card" + (opts.wide ? " is-wide" : "");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.innerHTML = html;
    document.body.appendChild(scrim);
    document.body.appendChild(card);

    const previousFocus = document.activeElement;
    let closed = false;

    function close(value) {
      if (closed) return;
      closed = true;
      scrim.remove();
      card.remove();
      document.removeEventListener("keydown", onKey);
      if (previousFocus && previousFocus.focus) previousFocus.focus();
      if (typeof opts.onClose === "function") opts.onClose(value);
    }

    function onKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        close(null);
      }
    }

    document.addEventListener("keydown", onKey);
    scrim.addEventListener("click", function () { close(null); });
    hydrateIcons(card);

    const first = card.querySelector("input, button, select, textarea");
    if (first) window.setTimeout(function () { first.focus(); }, 30);

    return { card: card, close: close };
  }

  /* ---------------------------------------------------------- phone verify */

  let phoneDialog = null;

  // verifyPhone opens the one-time-code flow and resolves with the refreshed
  // account, or null when dismissed. Callers use it when the API answers
  // phone_verification_required.
  function verifyPhone() {
    if (phoneDialog) {
      phoneDialog.card.querySelector("input")?.focus();
      return Promise.resolve(null);
    }
    const account = currentUser() || {};
    return new Promise(function (resolve) {
      const dialog = openDialog(
        '<div class="modal-head">' +
          '<div><div class="eyebrow">Security <span class="slash">/</span> Phone</div>' +
          "<h3>Confirm your phone</h3></div>" +
          '<button class="icon-btn" type="button" data-otp-close aria-label="Close">' + icon("x") + "</button>" +
        "</div>" +
        '<p class="modal-lead">Verify a US or Canada number and get 7 days of Pro free. ' +
          "We text a six-digit code and never show the number on your profile.</p>" +
        '<form class="modal-form" data-phone-form novalidate>' +
          '<label class="field"><span class="field-label">Phone number</span>' +
            '<input type="tel" name="phone" inputmode="tel" autocomplete="tel" ' +
              'placeholder="+14155550123" value="' + escapeHtml(account.phoneNumber || "") + '" ' +
              "required data-phone-input>" +
            '<span class="field-help">US or Canada (+1) numbers only.</span></label>' +
          '<button class="btn btn-primary btn-block" type="submit" data-phone-submit>' +
            icon("chat") + "Send code</button>" +
        "</form>" +
        '<form class="modal-form" data-code-form novalidate hidden>' +
          '<label class="field"><span class="field-label">Six-digit code</span>' +
            '<input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" ' +
              'pattern="[0-9]{6}" maxlength="6" required data-code-input>' +
            '<span class="field-help" data-code-help>Check your messages. The code expires in 10 minutes.</span></label>' +
          '<button class="btn btn-primary btn-block" type="submit" data-code-submit>' +
            icon("check") + "Verify phone</button>" +
          '<button class="btn btn-sm btn-ghost btn-block" type="button" data-code-resend>Send a new code</button>' +
        "</form>" +
        '<div class="form-msg" data-otp-msg role="status"></div>',
        {
          onClose: function (value) {
            phoneDialog = null;
            resolve(value || null);
          },
        }
      );
      phoneDialog = dialog;

      const card = dialog.card;
      const phoneForm = card.querySelector("[data-phone-form]");
      const codeForm = card.querySelector("[data-code-form]");
      const phoneInput = card.querySelector("[data-phone-input]");
      const codeInput = card.querySelector("[data-code-input]");
      const help = card.querySelector("[data-code-help]");
      const msg = card.querySelector("[data-otp-msg]");

      function showMsg(text, kind) {
        msg.textContent = text || "";
        msg.className = "form-msg" + (text ? " show" : "") + (kind ? " " + kind : "");
      }

      function setBusy(button, busy, label) {
        button.disabled = busy;
        if (busy) button.dataset.label = button.innerHTML;
        if (busy) button.textContent = label || "Working…";
        else if (button.dataset.label) button.innerHTML = button.dataset.label;
      }

      async function sendCode(button) {
        const phone = (phoneInput.value || "").trim();
        if (phone.replace(/[^0-9]/g, "").length < 8) {
          showMsg("Enter the full number with its country code.", "bad");
          phoneInput.focus();
          return;
        }
        setBusy(button, true, "Sending…");
        showMsg("", "");
        try {
          const data = await api("/api/auth/send-otp", {
            method: "POST",
            body: JSON.stringify({ phone: phone }),
          });
          if (data.alreadyVerified) {
            if (data.user) updateUser(data.user);
            toast("This number is already verified.", "ok");
            dialog.close(data.user || true);
            return;
          }
          phoneForm.hidden = true;
          codeForm.hidden = false;
          help.textContent = "Sent to " + (data.phone || phone) + ". It expires in 10 minutes.";
          showMsg(data.message || "Code sent.", "ok");
          window.setTimeout(function () { codeInput.focus(); }, 30);
        } catch (err) {
          showMsg(err.message || "The code could not be sent. Try again.", "bad");
        } finally {
          setBusy(button, false);
        }
      }

      phoneForm.addEventListener("submit", function (event) {
        event.preventDefault();
        sendCode(card.querySelector("[data-phone-submit]"));
      });

      card.querySelector("[data-code-resend]").addEventListener("click", function (event) {
        sendCode(event.currentTarget);
      });

      codeForm.addEventListener("submit", async function (event) {
        event.preventDefault();
        const code = (codeInput.value || "").trim();
        if (!/^[0-9]{6}$/.test(code)) {
          showMsg("Enter the six digits from the message.", "bad");
          codeInput.focus();
          return;
        }
        const button = card.querySelector("[data-code-submit]");
        setBusy(button, true, "Verifying…");
        showMsg("", "");
        try {
          const data = await api("/api/auth/verify-otp", {
            method: "POST",
            body: JSON.stringify({ code: code }),
          });
          if (data.user) updateUser(data.user);
          toast("Phone verified.", "ok");
          dialog.close(data.user || true);
        } catch (err) {
          showMsg(err.message || "That code did not work. Try again.", "bad");
          setBusy(button, false);
        }
      });

      card.querySelector("[data-otp-close]").addEventListener("click", function () {
        dialog.close(null);
      });
    });
  }

  /* ------------------------------------------------------------ share card */

  function labShareURL(lab) {
    try {
      return new URL("/lab?slug=" + encodeURIComponent(lab.slug), window.location.origin).href;
    } catch (err) {
      return "https://skelerlabs.vercel.app/lab?slug=" + encodeURIComponent(lab.slug || "");
    }
  }

  function wrapCanvasText(ctx, text, maxWidth, maxLines) {
    const words = String(text || "").split(/\s+/);
    const lines = [];
    let line = "";
    words.forEach(function (word) {
      const next = line ? line + " " + word : word;
      if (ctx.measureText(next).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    });
    if (line) lines.push(line);
    if (lines.length > maxLines) {
      const kept = lines.slice(0, maxLines);
      kept[maxLines - 1] = kept[maxLines - 1].replace(/\s+\S*$/, "") + "…";
      return kept;
    }
    return lines;
  }

  // The completion card uses the studio artwork as its stock. The copy sits in
  // the empty left third of the piece; a soft scrim keeps it legible without
  // covering the characters on the right.
  let shareBackgroundPromise = null;
  function loadShareBackground() {
    if (!shareBackgroundPromise) {
      shareBackgroundPromise = new Promise(function (resolve) {
        const image = new Image();
        image.decoding = "async";
        image.onload = function () { resolve(image); };
        image.onerror = function () { resolve(null); };
        image.src = "/assets/img/background-completion-card.webp";
      });
    }
    return shareBackgroundPromise;
  }

  function paintShareCard(canvas, data, image) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#07070a";
    ctx.fillRect(0, 0, w, h);

    if (image && image.naturalWidth) {
      const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
      const dw = image.naturalWidth * scale;
      const dh = image.naturalHeight * scale;
      ctx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);

      const left = ctx.createLinearGradient(0, 0, 620, 0);
      left.addColorStop(0, "rgba(6,7,11,0.60)");
      left.addColorStop(0.28, "rgba(6,7,11,0.44)");
      left.addColorStop(0.52, "rgba(6,7,11,0.22)");
      left.addColorStop(1, "rgba(6,7,11,0)");
      ctx.fillStyle = left;
      ctx.fillRect(0, 0, w, h);

      const bottom = ctx.createLinearGradient(0, 430, 0, h);
      bottom.addColorStop(0, "rgba(6,7,11,0)");
      bottom.addColorStop(1, "rgba(6,7,11,0.50)");
      ctx.fillStyle = bottom;
      ctx.fillRect(0, 430, w, h - 430);
    }

    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    ctx.fillStyle = "#ffffff";
    ctx.font = '600 22px "JetBrains Mono", monospace';
    ctx.fillText("SKELERLABS.SECURITY", 64, 50);
    ctx.fillStyle = "#9a9aa6";
    ctx.font = '400 18px "JetBrains Mono", monospace';
    ctx.fillText(String(data.date || "").toUpperCase(), 64, 82);

    ctx.fillStyle = "#ff2d36";
    ctx.font = '600 18px "JetBrains Mono", monospace';
    const eyebrow = "MACHINE SOLVED";
    ctx.fillText(eyebrow, 64, 210);
    ctx.fillRect(64, 236, Math.round(ctx.measureText(eyebrow).width), 2);

    ctx.fillStyle = "#ffffff";
    ctx.font = '700 58px "Space Grotesk", Inter, sans-serif';
    const lines = wrapCanvasText(ctx, data.title, 372, 3);
    let y = 266;
    lines.forEach(function (line) {
      ctx.fillText(line, 64, y);
      y += 64;
    });

    const metaY = Math.max(y + 22, 470);
    ctx.fillStyle = "#ff2d36";
    ctx.font = '600 18px "JetBrains Mono", monospace';
    const tag = ([data.category, data.difficulty].filter(Boolean).join("  ·  ").toUpperCase() || "LAB");
    ctx.fillText(tag, 64, metaY);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(data.points ? "+" + data.points + " XP" : "FLAG CAPTURED",
      64 + Math.round(ctx.measureText(tag).width) + 28, metaY);

    ctx.fillStyle = "#ffffff";
    ctx.font = '600 24px Inter, sans-serif';
    ctx.fillText("@" + (data.handle || "operator"), 64, metaY + 34);

    ctx.fillStyle = "#ffffff";
    ctx.font = '600 18px "JetBrains Mono", monospace';
    ctx.fillText("SKELERLABS.SECURITY", 64, h - 58);
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.font = '400 15px "JetBrains Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText("VERIFIED FLAG // OPERATOR DOSSIER", w - 64, h - 54);
    ctx.textAlign = "left";
  }

  function profileShareURL(handle) {
    try {
      return new URL("/u/" + encodeURIComponent(handle), window.location.origin).href;
    } catch (err) {
      return "https://skelerlabs.vercel.app/u/" + encodeURIComponent(handle || "");
    }
  }

  // The operator dossier card reuses the studio artwork. The left third holds
  // the handle, rank and totals; the characters stay clear on the right.
  function paintProfileCard(canvas, data, image) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#07070a";
    ctx.fillRect(0, 0, w, h);

    if (image && image.naturalWidth) {
      const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
      const dw = image.naturalWidth * scale;
      const dh = image.naturalHeight * scale;
      ctx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);

      const left = ctx.createLinearGradient(0, 0, 700, 0);
      left.addColorStop(0, "rgba(6,7,11,0.62)");
      left.addColorStop(0.3, "rgba(6,7,11,0.46)");
      left.addColorStop(0.56, "rgba(6,7,11,0.22)");
      left.addColorStop(1, "rgba(6,7,11,0)");
      ctx.fillStyle = left;
      ctx.fillRect(0, 0, w, h);

      const bottom = ctx.createLinearGradient(0, 430, 0, h);
      bottom.addColorStop(0, "rgba(6,7,11,0)");
      bottom.addColorStop(1, "rgba(6,7,11,0.52)");
      ctx.fillStyle = bottom;
      ctx.fillRect(0, 430, w, h - 430);
    }

    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    ctx.fillStyle = "#ffffff";
    ctx.font = '600 22px "JetBrains Mono", monospace';
    ctx.fillText("SKELERLABS.SECURITY", 64, 50);
    ctx.fillStyle = "#9a9aa6";
    ctx.font = '400 18px "JetBrains Mono", monospace';
    ctx.fillText("MEMBER SINCE " + String(data.memberSince || "—").toUpperCase(), 64, 82);

    ctx.fillStyle = "#ff2d36";
    ctx.font = '600 18px "JetBrains Mono", monospace';
    const eyebrow = "OPERATOR DOSSIER";
    ctx.fillText(eyebrow, 64, 196);
    ctx.fillRect(64, 222, Math.round(ctx.measureText(eyebrow).width), 2);

    ctx.fillStyle = "#ffffff";
    ctx.font = '700 60px "Space Grotesk", Inter, sans-serif';
    ctx.fillText("@" + String(data.handle || "operator"), 64, 246);

    ctx.fillStyle = "#ff2d36";
    ctx.font = '600 20px "JetBrains Mono", monospace';
    ctx.fillText(String(data.rank || "").toUpperCase(), 64, 322);
    ctx.fillStyle = "#ffffff";
    ctx.font = '600 20px "JetBrains Mono", monospace';
    ctx.fillText("LEVEL " + (data.level || 1), 64 + Math.round(ctx.measureText(String(data.rank || "")).width) + 22, 322);

    const stats = [
      [formatCount(data.xp || 0), "TOTAL XP"],
      [formatCount(data.solves || 0), "SOLVES"],
      [formatCount(data.streak || 0), "WEEK STREAK"],
      [formatCount(data.rankPosition || 0) || "—", "GLOBAL RANK"],
    ];
    let x = 64;
    stats.forEach(function (pair) {
      ctx.fillStyle = "#ffffff";
      ctx.font = '700 36px "Space Grotesk", Inter, sans-serif';
      ctx.fillText(String(pair[0]), x, 382);
      ctx.fillStyle = "#9a9aa6";
      ctx.font = '400 14px "JetBrains Mono", monospace';
      ctx.fillText(pair[1], x, 430);
      x += 190;
    });

    ctx.fillStyle = "#ffffff";
    ctx.font = '600 18px "JetBrains Mono", monospace';
    ctx.fillText("SKELERLABS.SECURITY", 64, h - 58);
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.font = '400 15px "JetBrains Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText("VERIFIED PROGRESS // OPERATOR PROFILE", w - 64, h - 54);
    ctx.textAlign = "left";
  }

  function shareProfile(profile) {
    const handle = profile.handle || "operator";
    const url = profileShareURL(handle);
    const caption =
      "@" + handle + " on Skeler Labs — " + (profile.rankLabel || "Operator") +
      ", level " + (profile.level || 1) + ", " + formatCount(profile.xp || 0) + " XP across " +
      formatCount(profile.solves || 0) + " machines." + (url ? " " + url : "");
    const data = {
      handle: handle,
      rank: profile.rankLabel || "",
      level: Number(profile.level) || 1,
      xp: Number(profile.xp) || 0,
      solves: Number(profile.solves) || 0,
      streak: Number(profile.streakWeeks) || 0,
      rankPosition: Number(profile.rankPosition) || 0,
      memberSince: profile.memberSince
        ? new Date(profile.memberSince).toLocaleDateString("en-GB", { month: "short", year: "numeric" })
        : "",
    };

    const dialog = openDialog(
      '<div class="modal-head">' +
        '<div><div class="eyebrow">Operator <span class="slash">/</span> Share</div>' +
          "<h3>Share your dossier</h3></div>" +
        '<button class="icon-btn" type="button" data-share-close aria-label="Close">' + icon("x") + "</button>" +
      "</div>" +
      '<p class="modal-lead">Download the card or share the public profile link.</p>' +
      '<div class="share-card-wrap"><canvas class="share-canvas" width="1200" height="630" ' +
        'aria-label="Dossier card for @' + escapeHtml(handle) + '"></canvas></div>' +
      '<p class="share-caption">' + escapeHtml(caption) + "</p>" +
      '<div class="share-actions">' +
        '<button class="btn btn-primary" type="button" data-share-download>' + icon("download") + "Download PNG</button>" +
        '<a class="btn" data-share-linkedin target="_blank" rel="noopener noreferrer" ' +
          'href="https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(url) + '">' +
          icon("share") + "LinkedIn</a>" +
        '<button class="btn btn-ghost" type="button" data-share-copy>' + icon("copy") + "Copy caption</button>" +
      "</div>" +
      '<div class="form-msg" data-share-msg role="status"></div>',
      { wide: true }
    );

    const canvas = dialog.card.querySelector("canvas");
    let cardImage = null;
    const paint = function () { paintProfileCard(canvas, data, cardImage); };
    paint();
    loadShareBackground().then(function (image) {
      cardImage = image;
      paint();
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(paint);
    }

    const msg = dialog.card.querySelector("[data-share-msg]");
    dialog.card.querySelector("[data-share-close]").addEventListener("click", function () {
      dialog.close(null);
    });
    dialog.card.querySelector("[data-share-download]").addEventListener("click", function () {
      canvas.toBlob(function (blob) {
        if (!blob) {
          msg.textContent = "The card could not be generated. Try again.";
          return;
        }
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "skeler-" + handle + ".png";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(function () { URL.revokeObjectURL(link.href); }, 5000);
        msg.textContent = "Card downloaded.";
        msg.className = "form-msg show ok";
      }, "image/png");
    });
    dialog.card.querySelector("[data-share-copy]").addEventListener("click", function () {
      copyText(caption).then(function () {
        msg.textContent = "Caption copied. Paste it with the card.";
        msg.className = "form-msg show ok";
      }).catch(function () {
        msg.textContent = "Could not copy the caption.";
        msg.className = "form-msg show bad";
      });
    });
  }

  function shareWin(lab, result) {
    const account = currentUser() || {};
    const points = result ? Number(result.pointsAwarded) || 0 : Number(lab.points) || 0;
    const url = labShareURL(lab);
    const solvedTitle = labTitle(lab) || "a machine";
    const caption =
      "Just solved " + solvedTitle + " on Skeler Labs" +
      (points ? " — +" + points + " XP" : "") + "." + (url ? " " + url : "");
    const data = {
      title: solvedTitle || "Machine",
      category: lab.category || "",
      difficulty: diffLabel(lab.difficulty),
      points: points,
      handle: account.handle || "operator",
      date: new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }),
    };

    const dialog = openDialog(
      '<div class="modal-head">' +
        '<div><div class="eyebrow">Congratulations <span class="slash">/</span> Share</div>' +
          "<h3>You popped " + escapeHtml(data.title) + "</h3></div>" +
        '<button class="icon-btn" type="button" data-share-close aria-label="Close">' + icon("x") + "</button>" +
      "</div>" +
      '<p class="modal-lead">Download the card for your post, or share the machine link directly.</p>' +
      '<div class="share-card-wrap"><canvas class="share-canvas" width="1200" height="630" ' +
        'aria-label="Congratulations card for ' + escapeHtml(data.title) + '"></canvas></div>' +
      '<p class="share-caption">' + escapeHtml(caption) + "</p>" +
      '<div class="share-actions">' +
        '<button class="btn btn-primary" type="button" data-share-download>' + icon("download") + "Download PNG</button>" +
        '<a class="btn" data-share-linkedin target="_blank" rel="noopener noreferrer" ' +
          'href="https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(url) + '">' +
          icon("share") + "LinkedIn</a>" +
        '<button class="btn btn-ghost" type="button" data-share-copy>' + icon("copy") + "Copy caption</button>" +
      "</div>" +
      '<div class="form-msg" data-share-msg role="status"></div>',
      { wide: true }
    );

    const canvas = dialog.card.querySelector("canvas");
    let cardImage = null;
    const paint = function () { paintShareCard(canvas, data, cardImage); };
    paint();
    loadShareBackground().then(function (image) {
      cardImage = image;
      paint();
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(paint);
    }

    const msg = dialog.card.querySelector("[data-share-msg]");
    dialog.card.querySelector("[data-share-close]").addEventListener("click", function () {
      dialog.close(null);
    });
    dialog.card.querySelector("[data-share-download]").addEventListener("click", function () {
      canvas.toBlob(function (blob) {
        if (!blob) {
          msg.textContent = "The card could not be generated. Try again.";
          return;
        }
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "skeler-" + (lab.slug || "win") + ".png";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(function () { URL.revokeObjectURL(link.href); }, 5000);
        msg.textContent = "Card downloaded.";
        msg.className = "form-msg show ok";
      }, "image/png");
    });
    dialog.card.querySelector("[data-share-copy]").addEventListener("click", function () {
      copyText(caption).then(function () {
        msg.textContent = "Caption copied. Paste it with the card.";
        msg.className = "form-msg show ok";
      }).catch(function () {
        msg.textContent = "Could not copy the caption.";
        msg.className = "form-msg show bad";
      });
    });
  }

  const state = {
    stats: null,
    profile: null,
    health: null,
    months: [],
    plans: [],
    proPlan: null,
  };

  window.Skeler = {
    apiBase: API_BASE,
    config: cfg,
    state: state,
    api: api,
    clientId: clientId,
    resetClientId: resetClientId,
    session: readSession,
    currentUser: currentUser,
    authToken: authToken,
    isAdmin: isAdmin,
    login: login,
    register: register,
    applyAuthPayload: applyAuthPayload,
    logout: logout,
    requireAuth: requireAuth,
    setSession: setSession,
    updateUser: updateUser,
    clearSession: clearSession,
    safeNext: safeNext,
    loginPath: loginPath,
    icon: icon,
    icons: hydrateIcons,
    emoji: emoji,
    escape: escapeHtml,
    qs: qs,
    param: param,
    debounce: debounce,
    plural: plural,
    formatCount: formatCount,
    formatXP: formatXP,
    rankLabel: rankLabel,
    rankInsignia: rankInsignia,
    formatSize: formatSize,
    shortDate: shortDate,
    shortDateTime: shortDateTime,
    timeAgo: timeAgo,
    percent: percent,
    avatar: avatar,
    stars: stars,
    typeMeta: typeMeta,
    diffLabel: diffLabel,
    diffEmoji: diffEmoji,
    osMeta: osMeta,
    accessMeta: accessMeta,
    monthLabel: monthLabel,
    labTitle: labTitle,
    currentMonthLabel: currentMonthLabel,
    whatsappUrl: whatsappUrl,
    proPlan: proPlan,
    planBySlug: planBySlug,
    premiumActive: premiumActive,
    currentTier: currentTier,
    phoneVerified: phoneVerified,
    planPrice: planPrice,
    pkrToUsd: pkrToUsd,
    planUsd: planUsd,
    usdPrice: usdPrice,
    pkrPrice: pkrPrice,
    dualPrice: dualPrice,
    dualMoney: dualMoney,
    bankTransfer: bankTransfer,
    bankTransferHTML: bankTransferHTML,
    wireBankCopy: wireBankCopy,
    openDialog: openDialog,
    verifyPhone: verifyPhone,
    shareWin: shareWin,
    shareProfile: shareProfile,
    profileShareURL: profileShareURL,
    upgradeMessage: upgradeMessage,
    labHref: labHref,
    labCard: labCard,
    dropCountdown: dropCountdown,
    thumbStyle: thumbStyle,
    assetURL: assetURL,
    skeletonCards: skeletonCards,
    emptyState: emptyState,
    toast: toast,
    copyText: copyText,
    downloadUrl: downloadUrl,
    downloadLab: downloadLab,
    emitProgress: emitProgress,
  };
})();
