// omnia/reader-host.js — DOM-side owner of the reading pane. The toolkit view
// hands the reader/article/empty elements over as opaque hostEl handles; this
// module (plain .js — outside the no-DOM gate) owns article innerHTML, the
// figure/nation-media hydration off the disc volumes, reader click/dblclick
// delegation (Home tiles, cross-references, the double-click definition
// popover), and the popover lifecycle.

import { readURL } from "../../vfs/index.js";
import { CancelError } from "../../packages/install.js";
import { corpusBase, imagesBase, imagesInstalled, escapeHtml } from "./sections.ts";

/**
 * @param {any} readerEl   the scrolling reader pane
 * @param {any} articleEl  the <article> content host
 * @param {any} emptyEl    the <cb-empty> placeholder
 * @param {{
 *   onSection: (key: string) => void,
 *   onRandom: () => void,
 *   onXref: (title: string) => void,
 *   lookup: (word: string) => Promise<{ html: string } | null>,
 *   isCurrent: (token: number) => boolean,
 *   activeKey: () => string,
 *   isHome: () => boolean,
 * }} hooks
 */
export function createReaderHost(readerEl, articleEl, emptyEl, hooks) {
  const reader = /** @type {HTMLElement} */ (readerEl);
  const article = /** @type {HTMLElement} */ (articleEl);
  const empty = /** @type {HTMLElement} */ (emptyEl);
  const root = /** @type {any} */ (reader.getRootNode());

  function closePopover() {
    root?.querySelector(".omnia-defn-pop")?.remove();
  }
  function hasPopover() {
    return !!root?.querySelector(".omnia-defn-pop");
  }

  function showEmpty() {
    article.hidden = true;
    empty.hidden = false;
  }

  function renderEntry(title, html, token) {
    article.innerHTML = `<h1>${escapeHtml(title)}</h1>${html}`;
    article.hidden = false;
    empty.hidden = true;
    reader.scrollTop = 0;
    hydrateFigures(token);
    hydrateNationMedia(token);
  }

  function renderHome(html) {
    empty.hidden = true;
    article.hidden = false;
    article.scrollTop = 0;
    article.innerHTML = html;
  }

  // World Nations profiles (#291) carry a flag + locator map that live on the
  // MAIN Omnia disc at /nations-media/. Resolve each <img data-omnia-nation>
  // off the mounted volume; hide any asset that isn't on this disc (e.g. a map
  // when the disc was built flags-only) so the header stays tidy.
  async function hydrateNationMedia(token) {
    const imgs = /** @type {HTMLImageElement[]} */ ([
      ...article.querySelectorAll("img[data-omnia-nation]"),
    ]);
    if (!imgs.length) return;
    let base;
    try {
      base = await corpusBase();
    } catch {
      return; // install cancelled mid-flight
    }
    if (!hooks.isCurrent(token)) return;
    for (const img of imgs) {
      readURL(`${base}/nations-media/${img.dataset.omniaNation}`)
        .then((url) => {
          if (hooks.isCurrent(token) && url) img.src = url;
          else img.remove();
        })
        .catch(() => img.remove());
    }
  }

  // Mark a figure as having no image bytes. When the disc IS installed, the
  // plate is genuinely absent (a Commons 404 a fresh disc still won't carry, or
  // disc/corpus drift) — say so inline, so an installed-but-empty figure reads
  // as "not on this disc" rather than a silent blank. When the disc is NOT
  // installed, the install CTA already explains it, so just collapse the <img>.
  function markFigureMissing(img, installed) {
    const fig = img.closest(".omnia-fig");
    if (!fig) return;
    fig.classList.add("omnia-fig-missing");
    if (installed && !fig.querySelector(".omnia-fig-note")) {
      const note = document.createElement("div");
      note.className = "omnia-fig-note";
      note.textContent = "Figure not available on this disc.";
      fig.appendChild(note);
    }
  }

  // Resolve a rendered article's <figure>/<img data-omnia-img> plates against
  // the optional "Omnia Images" disc (#291). When the disc is installed,
  // each img gets an object URL off the mounted volume; otherwise the figures
  // show their captions only and a one-click banner offers to install the disc.
  // The plates live under "<section-key>/" on the disc (encyclopedia/), so
  // resolve against the active section's dir — snapshotted up front since the
  // async resolves outlive the call.
  async function hydrateFigures(token) {
    const imgs = /** @type {HTMLImageElement[]} */ ([
      ...article.querySelectorAll("img[data-omnia-img]"),
    ]);
    if (!imgs.length) return;
    const dir = hooks.activeKey();
    if (await imagesInstalled()) {
      let base;
      try {
        base = await imagesBase();
      } catch {
        return; // install cancelled mid-flight
      }
      if (!hooks.isCurrent(token)) return;
      article.querySelector(".omnia-fig-cta")?.remove(); // drop the install banner if present
      for (const img of imgs) {
        const name = img.dataset.omniaImg;
        readURL(`${base}/${dir}/${name}`)
          .then((url) => {
            if (hooks.isCurrent(token) && url) {
              img.src = url;
              // Clear a "missing" mark/note left by an earlier no-disc render
              // (the Install-figures flow re-hydrates the same figures in place).
              const fig = img.closest(".omnia-fig");
              fig?.classList.remove("omnia-fig-missing");
              fig?.querySelector(".omnia-fig-note")?.remove();
            } else markFigureMissing(img, true);
          })
          .catch(() => markFigureMissing(img, true));
      }
      return;
    }
    // Not installed: collapse the broken <img>s and offer to install.
    for (const img of imgs) markFigureMissing(img, false);
    const banner = document.createElement("div");
    banner.className = "omnia-fig-cta";
    const n = imgs.length;
    banner.innerHTML = `<span>${n} figure${n === 1 ? "" : "s"} available on the Omnia Images disc.</span>`;
    const btn = document.createElement("button");
    btn.textContent = "Install figures";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Installing…";
      try {
        await imagesBase();
      } catch (err) {
        if (err instanceof CancelError) {
          btn.disabled = false;
          btn.textContent = "Install figures";
          return;
        }
        btn.textContent = "Install failed";
        return;
      }
      if (hooks.isCurrent(token)) hydrateFigures(token);
    });
    banner.appendChild(btn);
    // Place the banner just before the first figure. insertBefore requires the
    // reference node to be a DIRECT child of `article`, but a rendered figure is
    // usually nested inside a block from the markdown — so walk up to its
    // top-level ancestor (and fall back to appending if there isn't one).
    const firstFig = article.querySelector(".omnia-fig");
    let ref = /** @type {Node | null} */ (firstFig);
    while (ref && ref.parentNode !== article) ref = ref.parentNode;
    article.insertBefore(banner, ref ?? null);
  }

  // Reader-pane clicks: Home tiles/random, and in-article cross-references.
  reader.addEventListener("click", (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (t.closest(".omnia-defn-pop")) return; // clicks inside the popover
    closePopover();
    const tile = t.closest("[data-section]");
    if (tile) {
      hooks.onSection(/** @type {HTMLElement} */ (tile).dataset.section);
      return;
    }
    if (t.closest("[data-random]")) {
      hooks.onRandom();
      return;
    }
    const x = t.closest("[data-xref]");
    if (!x) return;
    e.preventDefault();
    hooks.onXref(/** @type {HTMLElement} */ (x).dataset.xref);
  });

  // ── In-article dictionary popover ────────────────────────────────────
  // Double-click a word in any article → Webster's 1913 definition in a
  // small floating card. Reuses the Dictionary section's lookup().

  // The word at a point, expanded from the caret position. More reliable
  // than reading the selection (and works headless), and pierces the shadow.
  function wordAtPoint(x, y) {
    const range = document.caretRangeFromPoint?.(x, y);
    if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return "";
    const text = range.startContainer.textContent ?? "";
    const isW = (c) => c && /[A-Za-z'-]/.test(c);
    let s = range.startOffset;
    let end = s;
    while (s > 0 && isW(text[s - 1])) s--;
    while (end < text.length && isW(text[end])) end++;
    return text.slice(s, end).replace(/^['-]+|['-]+$/g, "");
  }

  reader.addEventListener("dblclick", async (e) => {
    if (hooks.isHome()) return; // not on the Home splash
    let word = wordAtPoint(e.clientX, e.clientY);
    if (!word) {
      const sel = root.getSelection ? root.getSelection() : window.getSelection();
      word = (sel?.toString() || "").trim();
    }
    if (!/^[A-Za-z][A-Za-z'-]{1,30}$/.test(word)) return;
    const res = await hooks.lookup(word);
    closePopover();
    const pop = document.createElement("div");
    pop.className = "omnia-defn-pop";
    pop.innerHTML = `<div class="omnia-defn-pop-word">${escapeHtml(word)}</div>${
      res ? res.html : `<p class="omnia-defn">Not in Webster's 1913.</p>`
    }`;
    reader.appendChild(pop);
    // Clamp to the window viewport.
    const w = 280;
    const x = Math.min(e.clientX, window.innerWidth - w - 12);
    pop.style.left = `${Math.max(8, x)}px`;
    pop.style.top = `${e.clientY + 14}px`;
    pop.style.width = `${w}px`;
  });

  return { renderEntry, renderHome, showEmpty, closePopover, hasPopover };
}
