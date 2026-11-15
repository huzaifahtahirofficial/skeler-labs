/* ==========================================================================
   Skeler Labs — onboarding.js
   A small flash-card deck for building a lab VM. Cards come from the API so
   the admin portal owns the copy, images and call to action.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("onboarding", { public: true });

  const cardEl = document.querySelector("[data-guide-card]");
  const indexEl = document.querySelector("[data-guide-index]");
  const dotsEl = document.querySelector("[data-guide-dots]");
  const metaEl = document.querySelector("[data-guide-meta]");
  const noteEl = document.querySelector("[data-guide-note]");
  const prevBtn = document.querySelector("[data-guide-prev]");
  const nextBtn = document.querySelector("[data-guide-next]");

  const STEP_KEY = "skeler.onboarding.step";

  const state = {
    cards: [],
    index: 0,
  };

  function readSavedStep() {
    try {
      const value = parseInt(localStorage.getItem(STEP_KEY), 10);
      return Number.isFinite(value) ? value : 0;
    } catch (err) {
      return 0;
    }
  }

  function saveStep(index) {
    try {
      localStorage.setItem(STEP_KEY, String(index));
    } catch (err) {
      /* private modes can reject storage; the deck still works */
    }
  }

  function stepFromHash() {
    const match = /^#card-(\d+)$/.exec(String(window.location.hash || ""));
    if (!match) return null;
    return parseInt(match[1], 10) - 1;
  }

  function writeHash(index) {
    try {
      const hash = "#card-" + (index + 1);
      if (window.location.hash !== hash) {
        history.replaceState(null, "", hash);
      }
    } catch (err) {
      /* embedded views can reject history writes */
    }
  }

  function pad(n) {
    return n < 10 ? "0" + n : String(n);
  }

  // Body text is plain text with a tiny convention: a block of "- " lines is a
  // list and a block of "1." lines is an ordered list. Everything is escaped.
  function renderBody(text) {
    const blocks = String(text || "")
      .replace(/\r\n/g, "\n")
      .split(/\n{2,}/)
      .map(function (block) { return block.trim(); })
      .filter(Boolean);

    if (!blocks.length) return "";

    return blocks
      .map(function (block) {
        const lines = block.split("\n").map(function (line) { return line.trim(); }).filter(Boolean);

        if (lines.length && lines.every(function (line) { return /^[-•]\s+/.test(line); })) {
          return (
            "<ul>" +
            lines.map(function (line) {
              return "<li>" + S.escape(line.replace(/^[-•]\s+/, "")) + "</li>";
            }).join("") +
            "</ul>"
          );
        }

        if (lines.length && lines.every(function (line) { return /^\d+[.)]\s+/.test(line); })) {
          return (
            "<ol>" +
            lines.map(function (line) {
              return "<li>" + S.escape(line.replace(/^\d+[.)]\s+/, "")) + "</li>";
            }).join("") +
            "</ol>"
          );
        }

        return "<p>" + lines.map(S.escape).join("<br>") + "</p>";
      })
      .join("");
  }

  function renderIndex() {
    if (!indexEl) return;
    indexEl.innerHTML = state.cards
      .map(function (card, i) {
        const active = i === state.index;
        return (
          "<li>" +
            '<button type="button" data-guide-go="' + i + '"' +
              (active ? ' class="is-active" aria-current="step"' : "") + ">" +
              '<span class="n">' + pad(i + 1) + "</span>" +
              "<span>" + S.escape(card.title) + "</span>" +
            "</button>" +
          "</li>"
        );
      })
      .join("");

    // On narrow screens the index becomes a horizontal rail. Centre the
    // current card in that rail without scrolling the page itself.
    const rail = indexEl.querySelector("ol");
    const active = indexEl.querySelector("button.is-active");
    if (rail && active && rail.scrollWidth > rail.clientWidth) {
      const railBox = rail.getBoundingClientRect();
      const buttonBox = active.getBoundingClientRect();
      rail.scrollLeft += buttonBox.left - railBox.left -
        (railBox.width - buttonBox.width) / 2;
    }
  }

  function renderDots() {
    if (!dotsEl) return;
    dotsEl.innerHTML = state.cards
      .map(function (card, i) {
        const active = i === state.index;
        return (
          '<button type="button" class="guide-dot' + (active ? " is-active" : "") + '"' +
            ' data-guide-go="' + i + '"' +
            ' aria-label="Card ' + (i + 1) + ": " + S.escape(card.title) + '"' +
            ' aria-selected="' + (active ? "true" : "false") + '" role="tab"></button>'
        );
      })
      .join("");
  }

  function renderCard() {
    if (!cardEl) return;
    const card = state.cards[state.index];
    if (!card) {
      cardEl.className = "guide-card is-text";
      cardEl.innerHTML = '<div class="guide-empty">No guide cards are published yet.</div>';
      return;
    }

    const hasImage = Boolean(card.imageUrl);
    cardEl.className = "guide-card" + (hasImage ? "" : " is-text");

    const art = hasImage
      ? '<figure class="guide-art">' +
          '<img src="' + S.escape(card.imageUrl) + '" alt="' + S.escape(card.imageAlt || "") +
            '" loading="lazy" decoding="async">' +
        "</figure>"
      : "";

    const external = /^https?:\/\//i.test(card.ctaUrl || "");
    const cta = card.ctaLabel && card.ctaUrl
      ? '<a class="btn btn-primary guide-cta" href="' + S.escape(card.ctaUrl) + '"' +
          (external ? ' target="_blank" rel="noopener"' : "") + ">" +
          S.escape(card.ctaLabel) + S.icon("arrowRight") +
        "</a>"
      : "";

    cardEl.innerHTML =
      art +
      '<div class="guide-copy">' +
        '<span class="guide-step">Step ' + pad(state.index + 1) + " / " + pad(state.cards.length) + "</span>" +
        "<h3>" + S.escape(card.title) + "</h3>" +
        '<div class="guide-body">' + renderBody(card.body) + "</div>" +
        cta +
      "</div>";
  }

  function renderControls() {
    if (prevBtn) prevBtn.disabled = state.index <= 0;
    if (nextBtn) nextBtn.disabled = state.index >= state.cards.length - 1;
    if (metaEl) {
      metaEl.textContent = state.cards.length
        ? "Card " + (state.index + 1) + " of " + state.cards.length
        : "Guide unavailable";
    }
    if (noteEl && state.cards.length) {
      noteEl.innerHTML =
        S.icon("check") + "<span>" + (state.index + 1) + " of " + state.cards.length +
        " read. Progress is saved in this browser.</span>";
    }
  }

  function render() {
    renderIndex();
    renderCard();
    renderDots();
    renderControls();
  }

  function show(next, options) {
    if (!state.cards.length) return;
    const clamped = Math.max(0, Math.min(state.cards.length - 1, next));
    if (clamped === state.index && options && options.force !== true) {
      writeHash(clamped);
      return;
    }
    state.index = clamped;
    saveStep(clamped);
    render();
    writeHash(clamped);
    if (options && options.focusCard && cardEl) {
      cardEl.focus({ preventScroll: true });
    }
  }

  async function load() {
    try {
      const data = await S.api("/api/onboarding");
      state.cards = (data && data.items) || [];
      if (!state.cards.length) {
        render();
        return;
      }
      const fromHash = stepFromHash();
      const start = fromHash === null ? readSavedStep() : fromHash;
      state.index = Math.max(0, Math.min(state.cards.length - 1, start));
      render();
      writeHash(state.index);
    } catch (err) {
      if (cardEl) {
        cardEl.className = "guide-card is-text";
        cardEl.innerHTML =
          '<div class="guide-empty">The guide could not load. ' +
          S.escape(err.message || "Check the uplink and try again.") +
          ' You can still read the <a href="about.html">manual</a>.</div>';
      }
      if (metaEl) metaEl.textContent = "Guide unavailable";
    }
  }

  function currentDeck() {
    return document.querySelector(".guide-stage");
  }

  if (indexEl) {
    indexEl.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-guide-go]");
      if (btn) show(parseInt(btn.getAttribute("data-guide-go"), 10) || 0, { focusCard: true });
    });
  }

  if (dotsEl) {
    dotsEl.addEventListener("click", function (event) {
      const btn = event.target.closest("[data-guide-go]");
      if (btn) show(parseInt(btn.getAttribute("data-guide-go"), 10) || 0);
    });
  }

  if (prevBtn) prevBtn.addEventListener("click", function () { show(state.index - 1); });
  if (nextBtn) nextBtn.addEventListener("click", function () { show(state.index + 1); });

  document.addEventListener("keydown", function (event) {
    const target = event.target;
    if (target && (target.closest("input, textarea, select, [contenteditable='true']"))) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      show(state.index + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      show(state.index - 1);
    }
  });

  // Swipe left/right on the card. Vertical movement is ignored so the page can
  // still scroll on touch screens.
  let swipe = null;
  const stage = currentDeck();
  if (stage) {
    stage.addEventListener("pointerdown", function (event) {
      if (event.pointerType === "mouse") return;
      swipe = { x: event.clientX, y: event.clientY };
    });
    stage.addEventListener("pointerup", function (event) {
      if (!swipe) return;
      const dx = event.clientX - swipe.x;
      const dy = event.clientY - swipe.y;
      swipe = null;
      if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      show(state.index + (dx < 0 ? 1 : -1));
    });
    stage.addEventListener("pointercancel", function () {
      swipe = null;
    });
  }

  window.addEventListener("hashchange", function () {
    const index = stepFromHash();
    if (index !== null) show(index);
  });

  load();
})();
