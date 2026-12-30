/* ==========================================================================
   Skeler Labs — legal.js
   Shared behaviour for the legal documents: guest shell, contents scroll-spy
   and the cookie-preference control.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("legal", { public: true });

  const links = Array.prototype.slice.call(document.querySelectorAll(".legal-rail a[href^='#']"));
  const sections = links
    .map(function (link) { return document.querySelector(link.getAttribute("href")); })
    .filter(Boolean);

  if (sections.length) {
    let queued = false;
    function spy() {
      queued = false;
      const line = window.innerHeight * 0.34;
      let current = sections[0];
      for (let i = 0; i < sections.length; i += 1) {
        if (sections[i].getBoundingClientRect().top - line <= 0) current = sections[i];
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
        current = sections[sections.length - 1];
      }
      links.forEach(function (link) {
        link.classList.toggle("is-active", link.getAttribute("href") === "#" + current.id);
      });
    }
    function onScroll() {
      if (queued) return;
      queued = true;
      setTimeout(spy, 80);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    spy();
  }

  document.querySelectorAll("[data-cookie-settings]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (window.Cookiebot && typeof window.Cookiebot.show === "function") {
        window.Cookiebot.show();
        return;
      }
      S.toast("Consent service not loaded yet — try again in a moment.", "warn");
    });
  });
})();
