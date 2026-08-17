// omnia/reader-host.ts — DOM-free owner of the reading pane's imperative
// work. content.ts renders HTML into the HtmlView's own nested shadow root and
// maps its delegated click intents (section/random/xref) to navigation
// callbacks; this module handles what that click/HTML model can't express:
// figure/nation-media hydration off the disc volumes, the double-click
// definition popover (both its lifecycle and positioning), and dblclick word
// lookup. #627 Phase 3: DOM-free — the toolkit `HtmlView` widget hands this
// module its own host element as an opaque handle via `.hostEl()`; every DOM
// read/write goes through `sdk/platform/dom.ts`'s `HTMLElement`/`ShadowRoot` handles and
// `wordAtPoint` (never a raw `document`/`HTMLElement`/`ShadowRoot`/`Event`).

import { readURL } from "../../vfs/index.ts";
import { CancelError } from "../../packages/install.ts";
import { corpusBase, imagesBase, imagesInstalled, escapeHtml } from "./sections.ts";
import { onElementDelegated, wordAtPoint, viewport, type Host } from "../../../sdk/platform/dom.ts";

export function createReaderHost(
  webviewEl: Host | null,
  hooks: {
    lookup: (word: string) => Promise<{ html: string } | null>;
    isCurrent: (token: number) => boolean;
    activeKey: () => string;
    isHome: () => boolean;
  },
) {
  // The HtmlView widget attaches its content shadow root in its own
  // constructor (sdk/gui/toolkit.ts), so it's already present by the time
  // `.hostEl()` fires this callback. Re-bound to a fresh `const` once
  // narrowed non-null — TS control-flow narrowing doesn't reach into the
  // nested functions below that close over it, but a `const` whose own
  // inferred type is already non-null needs no narrowing there.
  if (!webviewEl) throw new Error("[omnia] reader host: no HtmlView host");
  const maybeRoot = webviewEl.shadowContent();
  if (!maybeRoot) throw new Error("[omnia] reader host: HtmlView has no content root");

  const root = maybeRoot;

  function query(selector: string): HTMLElement | null {
    const match = root.querySelector(selector);
    return match instanceof HTMLElement ? match : null;
  }

  function queryAll(selector: string): HTMLElement[] {
    return Array.from(root.querySelectorAll(selector)).filter(
      (element): element is HTMLElement => element instanceof HTMLElement,
    );
  }

  function closePopover() {
    query(".omnia-defn-pop")?.remove();
  }
  function hasPopover() {
    return !!query(".omnia-defn-pop");
  }

  // World Nations profiles (#291) carry a flag + locator map that live on the
  // MAIN Omnia disc at /nations-media/. Resolve each <img data-omnia-nation>
  // off the mounted volume; hide any asset that isn't on this disc (e.g. a map
  // when the disc was built flags-only) so the header stays tidy.
  async function hydrateNationMedia(token: number) {
    const imgs = queryAll("img[data-omnia-nation]");
    if (!imgs.length) return;
    let base;
    try {
      base = await corpusBase();
    } catch {
      return; // install cancelled mid-flight
    }
    if (!hooks.isCurrent(token)) return;
    for (const img of imgs) {
      readURL(`${base}/nations-media/${img.dataset["omniaNation"]}`)
        .then((url) => {
          if (hooks.isCurrent(token) && url) img.setAttribute("src", url);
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
  function markFigureMissing(img: HTMLElement, installed: boolean) {
    const fig = img.closest(".omnia-fig");
    if (!(fig instanceof HTMLElement)) return;
    fig.classList.add("omnia-fig-missing");
    if (installed && !fig.querySelector(".omnia-fig-note")) {
      const note = document.createElement("div");
      note.classList.add("omnia-fig-note");
      note.textContent = "Figure not available on this disc.";
      fig.append(note);
    }
  }

  // Resolve a rendered article's <figure>/<img data-omnia-img> plates against
  // the optional "Omnia Images" disc (#291). When the disc is installed,
  // each img gets an object URL off the mounted volume; otherwise the figures
  // show their captions only and a one-click banner offers to install the disc.
  // The plates live under "<section-key>/" on the disc (encyclopedia/), so
  // resolve against the active section's dir — snapshotted up front since the
  // async resolves outlive the call.
  async function hydrateFigures(token: number) {
    const imgs = queryAll("img[data-omnia-img]");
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
      query(".omnia-fig-cta")?.remove(); // drop the install banner if present
      for (const img of imgs) {
        const name = img.dataset["omniaImg"];
        readURL(`${base}/${dir}/${name}`)
          .then((url) => {
            if (hooks.isCurrent(token) && url) {
              img.setAttribute("src", url);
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
    banner.classList.add("omnia-fig-cta");
    const n = imgs.length;
    banner.innerHTML = `<span>${n} figure${n === 1 ? "" : "s"} available on the Omnia Images disc.</span>`;
    const btn = document.createElement("button");
    btn.textContent = "Install figures";
    (() => {
      const controller = new AbortController();
      btn.addEventListener(
        "click",
        async () => {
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
        },
        { signal: controller.signal },
      );
      return () => controller.abort();
    })();
    banner.append(btn);
    // Place the banner just before the first figure. insertBefore requires the
    // reference node to be a DIRECT child of the article, but a rendered
    // figure is usually nested inside a block from the markdown — so walk up
    // to its top-level ancestor (and fall back to appending if there isn't one).
    const article = query(".omnia-article");
    const firstFig = query(".omnia-fig");
    let ref: HTMLElement | null = firstFig;
    while (ref && ref.parentElement !== article) ref = ref.parentElement;
    if (article) article.insertBefore(banner, ref);
    else root.insertBefore(banner, ref);
  }

  // Runs after content.ts renders a section entry — resolves the figure/
  // nation-media plates its raw HTML referenced.
  function hydrateEntry(token: number) {
    hydrateFigures(token);
    hydrateNationMedia(token);
  }

  // Any click in the content root that ISN'T inside the popover dismisses it
  // (content.ts's HtmlView.onIntent handles section/random/xref navigation
  // separately, off the same clicks).
  onElementDelegated(root, "click", (target) => {
    if (target.closest(".omnia-defn-pop")) return; // clicks inside the popover
    closePopover();
  });

  // ── In-article dictionary popover ────────────────────────────────────
  // Double-click a word in any article → Webster's 1913 definition in a
  // small floating card. Reuses the Dictionary section's lookup().

  onElementDelegated(root, "dblclick", async (_target, e) => {
    if (hooks.isHome()) return; // not on the Home splash
    let word = wordAtPoint(e.x, e.y);
    if (!word) {
      const selectionRoot = root as ShadowRoot & { getSelection?: () => Selection | null };
      word = (selectionRoot.getSelection?.() ?? window.getSelection())?.toString().trim() ?? "";
    }
    if (!/^[A-Za-z][A-Za-z'-]{1,30}$/.test(word)) return;
    const res = await hooks.lookup(word);
    closePopover();
    const pop = document.createElement("div");
    pop.classList.add("omnia-defn-pop");
    pop.innerHTML = `<div class="omnia-defn-pop-word">${escapeHtml(word)}</div>${
      res ? res.html : `<p class="omnia-defn">Not in Webster's 1913.</p>`
    }`;
    root.append(pop);
    // Clamp to the window viewport.
    const w = 280;
    const x = Math.min(e.x, viewport().width - w - 12);
    pop.style.setProperty("left", `${Math.max(8, x)}px`);
    pop.style.setProperty("top", `${e.y + 14}px`);
    pop.style.setProperty("width", `${w}px`);
  });

  return { hydrateEntry, closePopover, hasPopover };
}
