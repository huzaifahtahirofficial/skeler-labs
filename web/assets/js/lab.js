/* ==========================================================================
   Skeler Labs — lab.js
   Detail page for every delivery type: download, hosted and challenge.
   ========================================================================== */
(function () {
  "use strict";

  const S = window.Skeler;
  S.mountShell("labs");

  const crumbsEl = document.querySelector("[data-crumbs]");
  const rootEl = document.querySelector("[data-lab-root]");
  const heroEl = document.querySelector("[data-hero]");
  const mainEl = document.querySelector("[data-main]");
  const asideEl = document.querySelector("[data-aside]");
  const errorEl = document.querySelector("[data-lab-error]");
  const relatedWrap = document.querySelector("[data-related-wrap]");
  const relatedEl = document.querySelector("[data-related]");

  const slug = S.param("slug", "");
  let lab = null;

  function renderDescription(text) {
    const blocks = String(text || "").trim().split(/\n\s*\n/);
    return blocks.map(function (block) {
      let lines = block.split("\n").map(function (line) { return line.trim(); }).filter(Boolean);
      if (!lines.length) return "";

      function isBullet(line) {
        return /^[-*•]\s+/.test(line);
      }
      function bulletList(rows) {
        return "<ul>" + rows.map(function (line) {
          return "<li>" + S.escape(line.replace(/^[-*•]\s+/, "")) + "</li>";
        }).join("") + "</ul>";
      }

      const bullets = lines.filter(isBullet);
      if (bullets.length === lines.length) return bulletList(lines);

      const first = lines[0];
      const headLike = lines.length > 1 && first.length < 64 && !/[.!?:]$/.test(first) && !isBullet(first);
      if (headLike) {
        const rest = lines.slice(1);
        if (rest.every(isBullet)) return "<h3>" + S.escape(first) + "</h3>" + bulletList(rest);
        const allBullets = rest.filter(isBullet);
        const prose = rest.filter(function (line) { return !isBullet(line); });
        let out = "<h3>" + S.escape(first) + "</h3>";
        if (prose.length) out += "<p>" + prose.map(S.escape).join("<br>") + "</p>";
        if (allBullets.length) out += bulletList(allBullets);
        return out;
      }

      if (bullets.length) {
        const prose = lines.filter(function (line) { return !isBullet(line); });
        let out = prose.length ? "<p>" + prose.map(S.escape).join("<br>") + "</p>" : "";
        return out + bulletList(bullets);
      }

      return "<p>" + lines.map(S.escape).join("<br>") + "</p>";
    }).join("");
  }

  function chipRow(lab) {
    const os = S.osMeta(lab.os);
    const points = Number(lab.points) || 0;
    const hot = lab.difficulty === "hard" || lab.difficulty === "insane";
    const access = S.accessMeta(lab);
    const chips = [
      '<span class="chip' + (hot ? " hot" : "") + '">' + S.icon("activity") + S.escape(S.diffLabel(lab.difficulty)) + "</span>",
      '<span class="chip">' + S.icon("target") + (points ? S.formatXP(points) : "No XP") + "</span>",
      '<span class="chip">' + S.icon(os.icon) + S.escape(os.label) + "</span>",
      '<span class="chip">' + S.icon("layers") + S.escape(lab.category) + "</span>",
      '<span class="chip">' + S.icon("star") + (Number(lab.rating) || 0).toFixed(1) + " rating</span>",
      '<span class="chip">' + S.icon("users") + S.formatCount(lab.solves) + " solves</span>",
    ];
    if (lab.season) {
      chips.push('<span class="chip">' + S.icon("spark") + S.escape(lab.season.name) + "</span>");
    }
    if (access.state === "locked") {
      chips.push('<span class="chip hot">' + S.icon("lock") + "Premium lab</span>");
    } else if (access.state === "early") {
      chips.push('<span class="chip hot">' + S.icon("clock") + "Early access</span>");
    } else if (access.state === "scheduled") {
      chips.push('<span class="chip">' + S.icon("calendar") + "Scheduled</span>");
    }
    if (lab.labType === "challenge") {
      chips.push('<span class="chip">' + S.icon("flag") + "Flag required</span>");
    }
    if (lab.isDemo) {
      chips.push('<span class="chip hot">' + S.icon("alert") + "Demo entry</span>");
    }
    if (lab.solved) {
      chips.push(
        '<span class="chip" style="border-color:rgba(154,209,163,.35);background:rgba(154,209,163,.08);color:var(--sage)">' +
          S.icon("check") + "Solved</span>"
      );
    }
    return chips.join("");
  }

  function primaryAction(lab) {
    const access = S.accessMeta(lab);
    if (access.state !== "open") {
      return '<a class="btn" href="#access">' + S.icon(access.icon) + S.escape(access.label) + "</a>";
    }
    if (lab.labType === "download") {
      return '<button class="btn btn-primary" type="button" data-download>' +
        S.icon("download") + "Download</button>";
    }
    if (lab.labType === "hosted" && lab.hosted) {
      return '<a class="btn btn-primary" href="' + S.escape(lab.hosted.url) + '" target="_blank" rel="noopener noreferrer">' +
        S.icon("external") + "Launch</a>";
    }
    if (lab.labType === "challenge" && !lab.solved) {
      return '<a class="btn btn-primary" href="#access">' + S.icon("flag") + "Submit flag</a>";
    }
    return '<a class="btn" href="labs.html">' + S.icon("layers") + "Catalog</a>";
  }

  function renderHero(lab) {
    return (
      '<div class="lab-hero-main">' +
        '<div class="eyebrow">' + S.escape(S.typeMeta(lab.labType).label) +
          ' <span class="slash">/</span> ' + S.escape(lab.category) + "</div>" +
        "<h1>" + S.escape(lab.title) + "</h1>" +
        '<p class="lab-tagline-lg">' + S.escape(lab.tagline) + "</p>" +
        '<div class="chip-row">' + chipRow(lab) + "</div>" +
      "</div>" +
      '<div class="head-actions">' +
        '<a class="btn btn-ghost" href="labs.html">Back to catalog</a>' +
        primaryAction(lab) +
      "</div>"
    );
  }

  function renderMain(lab) {
    let html = lab.thumbnail
      ? '<figure class="lab-cover" aria-hidden="true">' +
          '<span class="lab-cover-img" style="' + S.thumbStyle(lab.thumbnail) + '"></span>' +
        "</figure>"
      : "";

    html +=
      '<section class="card info-card">' +
        "<h2>" + S.icon("info") + "Briefing</h2>" +
        '<div class="prose">' + renderDescription(lab.description || lab.tagline) + "</div>" +
      "</section>";

    if (lab.hints && lab.hints.length) {
      html +=
        '<section class="card info-card">' +
          "<h2>" + S.icon("key") + "Hints" +
            '<span class="chip" style="margin-left:auto">' + lab.hints.length + " available</span></h2>" +
          '<div class="hints">' +
            lab.hints.map(function (hint) {
              return (
                '<details class="hint">' +
                  "<summary>" + S.icon("key") + "Hint " + String(hint.position).padStart(2, "0") +
                    S.icon("chevronDown", "chev") + "</summary>" +
                  '<div class="hint-body">' + S.escape(hint.body) + "</div>" +
                "</details>"
              );
            }).join("") +
          "</div>" +
          '<p class="form-hint" style="margin-top:10px">Progressive clues. Open one at a time — the solve still counts in full.</p>' +
        "</section>";
    }

    if (lab.tracks && lab.tracks.length) {
      html +=
        '<section class="card info-card">' +
          "<h2>" + S.icon("route") + "Part of these tracks</h2>" +
          '<div class="track-chips">' +
            lab.tracks.map(function (track) {
              return '<a class="track-chip" href="labs.html?track=' + encodeURIComponent(track.slug) + '">' +
                S.icon("route") + S.escape(track.title) + "</a>";
            }).join("") +
          "</div>" +
        "</section>";
    }

    return html;
  }

  function row(label, value) {
    return '<div class="access-row"><span>' + S.escape(label) + "</span><strong>" + value + "</strong></div>";
  }

  function solvedPanel(lab) {
    const points = Number(lab.points) || 0;
    return (
      '<div class="solved-panel">' +
        '<div class="badge-line">' + S.icon("check") + "Completed</div>" +
        "<p>" +
          (points
            ? "Flag accepted, " + S.formatXP(points) + " recorded against your account."
            : "Marked complete. This delivery type carries no XP, but it counts toward catalog clearance.") +
        "</p>" +
      "</div>"
    );
  }

  function accessNote(iconName, text) {
    return '<div class="access-note">' + S.icon(iconName || "info") + "<span>" + text + "</span></div>";
  }

  function gatePanel(lab) {
    const access = S.accessMeta(lab);
    const opens = access.opensAt ? S.shortDate(access.opensAt) : "";
    const pro = S.proPlan();
    const price = S.planPrice(pro);
    const accountLink = S.session()
      ? '<a class="btn btn-ghost btn-block" href="account.html">Membership status</a>'
      : '<a class="btn btn-ghost btn-block" href="' + S.loginPath() + '">Sign in to your account</a>';
    const whatsapp = function (verb) {
      return (
        '<a class="btn btn-primary btn-block" target="_blank" rel="noopener noreferrer" href="' +
          S.whatsappUrl("Hi Skeler Labs — I would like " + pro.name + " (" + price.label +
            ") to " + verb + ' "' + lab.title + '".') + '">' +
          S.icon("key") + "Upgrade — " + S.escape(price.price) + " / " + S.escape(price.period) + "</a>"
      );
    };
    const priceLine =
      '<div class="membership-price"><strong>' + S.escape(price.price) + "</strong><span>" +
        S.escape(price.period) + " · " + S.escape(pro.name) + "</span></div>";
    const number = S.config.whatsappDisplay
      ? '<p class="form-hint">Message <strong>' + S.escape(S.config.whatsappDisplay) +
        "</strong> on WhatsApp. An operator activates the plan on your account.</p>"
      : "";

    if (access.state === "locked") {
      return (
        '<div class="gate-panel">' +
          '<div class="gate-head">' +
            '<span class="gate-icon">' + S.icon("lock") + "</span>" +
            "<div><strong>Subscriber lab</strong><span>Active membership required</span></div>" +
          "</div>" +
          "<p>This drop is held back for subscribers. A membership opens it for good, along with the retired premium archive.</p>" +
          priceLine +
          '<ul class="gate-list">' +
            "<li>" + S.icon("clock") + "New free labs before they go public</li>" +
            "<li>" + S.icon("layers") + "Every old premium lab, permanently unlocked</li>" +
            "<li>" + S.icon("key") + "Hints and artifacts included with the lab</li>" +
          "</ul>" +
          whatsapp("unlock") + number + accountLink +
        "</div>"
      );
    }

    if (access.state === "early") {
      return (
        '<div class="gate-panel">' +
          '<div class="gate-head">' +
            '<span class="gate-icon">' + S.icon("clock") + "</span>" +
            "<div><strong>Early access</strong><span>Public unlock " + S.escape(opens || "shortly") + "</span></div>" +
          "</div>" +
          "<p>Subscribers are inside this lab now. Free accounts receive it on " +
            S.escape(opens || "the public release date") + " at no cost.</p>" +
          priceLine +
          whatsapp("play early") + number + accountLink +
        "</div>"
      );
    }

    return (
      '<div class="gate-panel">' +
        '<div class="gate-head">' +
          '<span class="gate-icon">' + S.icon("calendar") + "</span>" +
          "<div><strong>Scheduled</strong><span>Unlocks " + S.escape(opens || "soon") + "</span></div>" +
        "</div>" +
        "<p>This lab is staged but not live yet. It joins the public catalog on its release date.</p>" +
        '<a class="btn btn-ghost btn-block" href="labs.html">Back to catalog</a>' +
      "</div>"
    );
  }

  function renderAside(lab) {
    const type = S.typeMeta(lab.labType);
    const points = Number(lab.points) || 0;
    const access = S.accessMeta(lab);
    const open = access.state === "open";
    let rows = "";
    let action = "";

    if (lab.labType === "download" && lab.download) {
      rows =
        row("Delivery", S.escape(type.label)) +
        row("Format", S.escape(lab.download.format || "Archive")) +
        row("Size", S.escape(S.formatSize(lab.download.sizeMb))) +
        row("SHA256", lab.download.sha256
          ? '<code title="' + S.escape(lab.download.sha256) + '">' + S.escape(lab.download.sha256.slice(0, 16)) + "…</code>"
          : '<span class="muted">placeholder</span>') +
        row("Reward", points ? S.formatXP(points) : '<span class="muted">No XP</span>') +
        row("Released", S.escape(S.shortDate(lab.releaseDate))) +
        row("Solves", S.formatCount(lab.solves));

      if (open) {
        action =
          '<button class="btn btn-primary btn-block" type="button" data-download>' +
            S.icon("download") + "Download " + S.escape(lab.download.format || "artifact") + "</button>";

        if (lab.download.placeholder) {
          action += accessNote("info",
            "<strong>Demo artifact.</strong> This entry returns a short manifest instead of the real appliance. " +
            "Set <code>labs.download_url</code> to your hosted file to go live — the button switches automatically.");
        }

        action +=
          '<figure class="access-sticker">' +
            '<img src="assets/img/skully-holding-lab.webp" width="2000" height="2000" loading="lazy" decoding="async" alt="">' +
            "<figcaption><strong>Take it home.</strong> Verify the checksum, then boot the appliance on your own hardware.</figcaption>" +
          "</figure>";
      }
    } else if (lab.labType === "hosted" && lab.hosted) {
      rows =
        row("Delivery", S.escape(type.label)) +
        row("Provider", S.escape(lab.hosted.provider || "External")) +
        row("Reward", points ? S.formatXP(points) : '<span class="muted">No XP</span>') +
        row("Released", S.escape(S.shortDate(lab.releaseDate))) +
        row("Solves", S.formatCount(lab.solves));

      if (open) {
        action =
          '<a class="btn btn-primary btn-block" href="' + S.escape(lab.hosted.url) + '" ' +
            'target="_blank" rel="noopener noreferrer">' +
            S.icon("external") + "Launch environment</a>" +
          accessNote("globe",
            "Runs on a third-party public instance. Nothing is hosted by Skeler and no data you enter is stored by us.");
      }
    } else if (lab.labType === "challenge") {
      rows =
        row("Delivery", S.escape(type.label)) +
        row("Flag format", "<code>SKLER{...}</code>") +
        row("Hints", lab.challenge && lab.challenge.hints ? lab.challenge.hints + " available" : "None") +
        row("Reward", points ? S.formatXP(points) : '<span class="muted">No XP</span>') +
        row("Released", S.escape(S.shortDate(lab.releaseDate))) +
        row("Solves", S.formatCount(lab.solves));

      if (open) {
        if (lab.solved) {
          action = solvedPanel(lab);
        } else {
          action =
            '<form class="flag-form" data-flag-form>' +
              '<label for="flag">Submit flag</label>' +
              '<input class="flag-input" id="flag" name="flag" type="text" placeholder="SKLER{...}" ' +
                'autocomplete="off" spellcheck="false" required>' +
              '<button class="btn btn-primary btn-block" type="submit">' + S.icon("flag") + "Submit flag</button>" +
              '<p class="form-hint">Eight attempts per minute. One solve per account.</p>' +
              '<div class="form-msg" data-flag-msg role="status"></div>' +
            "</form>";
        }
      }
    }

    rows += row("Season", lab.season ? S.escape(lab.season.name) : '<span class="muted">Unassigned</span>');
    rows += row("Access",
      open
        ? '<span class="gate-open">' + S.icon("check") + "Open</span>"
        : '<span class="gate-flag">' + S.icon(access.icon) + S.escape(access.label) + "</span>");

    if (!open) {
      action = gatePanel(lab);
    } else if (lab.labType !== "challenge") {
      action += lab.solved
        ? solvedPanel(lab)
        : '<button class="btn btn-block" type="button" data-complete>' + S.icon("check") + "Mark complete</button>" +
          '<p class="form-hint">Self-reported. Hosted and download entries carry no XP; they count toward clearance.</p>';
    }

    return (
      '<div class="access-head"><h3>Access</h3>' +
        '<span class="chip">' + S.icon(type.icon) + S.escape(type.label) + "</span></div>" +
      '<div class="access-rows">' + rows + "</div>" +
      action
    );
  }

  function renderRelated(items) {
    if (!items.length) {
      relatedWrap.hidden = true;
      return;
    }
    relatedEl.innerHTML = items.map(function (item) {
      const type = S.typeMeta(item.labType);
      return (
        '<a class="related-card ' + type.tone + '" href="' + S.labHref(item) + '">' +
          '<span class="thumb">' + S.icon(type.glyph) + "</span>" +
          "<div><strong>" + S.escape(item.title) + "</strong>" +
            "<span>" + S.escape(type.label) + " · " + S.escape(S.diffLabel(item.difficulty)) + "</span></div>" +
        "</a>"
      );
    }).join("");
    relatedWrap.hidden = false;
    S.icons(relatedEl);
  }

  async function loadRelated(lab) {
    try {
      const data = await S.api("/api/labs?limit=50");
      const all = (data.items || []).filter(function (item) { return item.slug !== lab.slug; });
      const sameCategory = all.filter(function (item) { return item.category === lab.category; });
      const rest = all.filter(function (item) { return item.category !== lab.category; });
      renderRelated(sameCategory.concat(rest).slice(0, 3));
    } catch (err) {
      relatedWrap.hidden = true;
    }
  }

  function showFlagMessage(el, kind, message) {
    el.className = "form-msg show " + kind;
    el.textContent = message;
  }

  function bindDownload(root, lab) {
    root.querySelectorAll("[data-download]").forEach(function (button) {
      button.addEventListener("click", async function () {
        const original = button.innerHTML;
        button.disabled = true;
        button.textContent = "Preparing…";
        try {
          await S.downloadLab(lab.slug);
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
        } catch (err) {
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
          S.toast(err.message || "Could not prepare the download.", "warn");
        }
      });
    });
  }

  function bindAside(lab) {
    bindDownload(asideEl, lab);
    const form = asideEl.querySelector("[data-flag-form]");
    if (form) {
      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        const input = form.querySelector("input[name=flag]");
        const button = form.querySelector("button[type=submit]");
        const msg = form.querySelector("[data-flag-msg]");
        const value = (input.value || "").trim();
        if (!value) {
          showFlagMessage(msg, "bad", "Enter a flag first.");
          input.focus();
          return;
        }

        const original = button.innerHTML;
        button.disabled = true;
        button.textContent = "Checking…";

        try {
          const result = await S.api("/api/labs/" + encodeURIComponent(lab.slug) + "/submit", {
            method: "POST",
            body: JSON.stringify({ flag: value }),
          });
          showFlagMessage(msg, "ok",
            (result.message || "Flag accepted.") + " +" + result.pointsAwarded + " XP · " +
            S.formatCount(result.xp) + " XP total.");
          S.toast("Flag accepted — " + S.formatXP(result.pointsAwarded) + " awarded.", "ok");
          S.emitProgress();
          window.setTimeout(load, 900);
        } catch (err) {
          if (err.status === 409) {
            S.toast("This lab is already solved on your account.", "warn");
            window.setTimeout(load, 600);
            return;
          }
          showFlagMessage(msg, "bad",
            err.status === 429
              ? "Too many attempts. Wait a minute, then try again."
              : err.message || "Flag rejected. Check the format and try again.");
          button.disabled = false;
          button.innerHTML = original;
          S.icons(button);
        }
      });
    }

    const completeBtn = asideEl.querySelector("[data-complete]");
    if (completeBtn) {
      completeBtn.addEventListener("click", async function () {
        completeBtn.disabled = true;
        try {
          const result = await S.api("/api/labs/" + encodeURIComponent(lab.slug) + "/complete", { method: "POST" });
          S.toast(result.message || "Lab marked complete.", "ok");
          S.emitProgress();
          window.setTimeout(load, 700);
        } catch (err) {
          if (err.status === 409) {
            S.toast("This lab is already marked complete.", "warn");
            window.setTimeout(load, 500);
            return;
          }
          S.toast(err.message || "Could not mark the lab complete.", "warn");
          completeBtn.disabled = false;
        }
      });
    }

    S.icons(asideEl);
  }

  function renderError(title, message) {
    rootEl.hidden = true;
    relatedWrap.hidden = true;
    errorEl.hidden = false;
    errorEl.innerHTML = S.emptyState("alert", title, message,
      '<a class="btn btn-primary" href="labs.html">Back to catalog</a>');
    S.icons(errorEl);
  }

  function applyLab(lab) {
    document.title = lab.title + " · Skeler Labs";
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute("content", lab.tagline + " — " + S.typeMeta(lab.labType).label + " lab on Skeler Labs.");

    errorEl.hidden = true;
    rootEl.hidden = false;

    crumbsEl.innerHTML =
      '<a href="index.html">Dashboard</a>' + S.icon("chevronRight") +
      '<a href="labs.html">Catalog</a>' + S.icon("chevronRight") +
      "<span>" + S.escape(lab.title) + "</span>";

    heroEl.innerHTML = renderHero(lab);
    mainEl.innerHTML = renderMain(lab);
    asideEl.innerHTML = renderAside(lab);

    S.icons(crumbsEl);
    S.icons(heroEl);
    S.icons(mainEl);
    bindDownload(heroEl, lab);
    bindAside(lab);
    loadRelated(lab);
  }

  async function load() {
    if (!slug) {
      renderError("No lab selected", "Open a lab from the catalog to see its briefing and access panel.");
      return;
    }

    heroEl.innerHTML = '<div class="skel" style="height:140px;width:100%;border:0;background:transparent"></div>';
    mainEl.innerHTML = '<div class="skel" style="height:320px"></div>';
    asideEl.innerHTML = '<div class="skel" style="height:420px"></div>';
    asideEl.removeAttribute("id");

    try {
      const data = await S.api("/api/labs/" + encodeURIComponent(slug));
      lab = data;
      asideEl.id = "access";
      applyLab(data);
    } catch (err) {
      if (err.status === 404) {
        renderError("Lab not found", "That slug is not in the catalog. It may have been unpublished or renamed.");
      } else {
        renderError("Could not load this lab", err.message || "The API did not respond. Check the uplink and try again.");
      }
    }
  }

  load();
})();
