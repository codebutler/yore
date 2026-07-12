// pager-window.ts — the small DOM driver for Pager's irreducibly-imperative
// composer bits, handed the raw <textarea> / color-input elements via the
// toolkit's `.hostEl()` escape hatch. Everything else in Pager (buddy list,
// message threads, room member list, dialogs) is toolkit widgets on signals;
// only these genuinely need the DOM:
//   1. the message <textarea> caret (smiley insertion, @mention commit,
//      enter-to-send, live format preview),
//   2. the <input type=color> (no color widget in the toolkit yet), and
//   3. the smiley-picker + @mention autocomplete popovers, body-mounted
//      floaters that need caret / anchor geometry.
// Same seam as cam/chirp/machines. DOM-typed driver: checked with the real
// `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it from
// the no-DOM gate), zero `any` — `.hostEl()` elements are cast once at entry.
// The body-mounted floater CSS lives in popover-styles.css, adopted globally.

import { PICKER_EMOJI } from "./pager-model.ts";
import { identiconSvg } from "../../identicon.js";

// popover-styles.css is a document.body floater sheet (the documented global
// exception): fetch + adopt it once so the smiley picker / mention popover /
// context items are styled outside every window's shadow root.
let popoverSheetPromise: Promise<void> | null = null;
function ensurePopoverCss(): Promise<void> {
  if (!popoverSheetPromise) {
    popoverSheetPromise = fetch(new URL("./popover-styles.css", import.meta.url))
      .then((r) => r.text())
      .then((css: string) => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      })
      .catch(() => {});
  }
  return popoverSheetPromise as Promise<void>;
}

// ── single-active body-mounted popover ──────────────────────────────────
let activePopover: {
  root: HTMLElement;
  anchorEl: EventTarget | null;
  onDismiss: (() => void) | null;
} | null = null;

export function closePopover(): void {
  if (!activePopover) return;
  const { root, onDismiss } = activePopover;
  activePopover = null;
  root.remove();
  document.removeEventListener("click", onDocClick, true);
  document.removeEventListener("keydown", onPopoverKey, true);
  if (onDismiss) {
    try {
      onDismiss();
    } catch {}
  }
}

function onDocClick(e: MouseEvent): void {
  if (!activePopover) return;
  const path = e.composedPath();
  if (path.includes(activePopover.root)) return;
  if (activePopover.anchorEl && path.includes(activePopover.anchorEl)) return;
  closePopover();
}
function onPopoverKey(e: KeyboardEvent): void {
  if (e.key === "Escape" && activePopover) {
    e.stopPropagation();
    closePopover();
  }
}

interface PopoverOpts {
  content: HTMLElement;
  at?: { x: number; y: number };
  anchor?: { left: number; top: number; bottom: number };
  anchorEl?: EventTarget | null;
  placement?: "above" | "below";
  className?: string;
  onDismiss?: () => void;
}

function openPopover(opts: PopoverOpts): { close: () => void } {
  closePopover();
  const root = document.createElement("div");
  root.className = "cb-popup" + (opts.className ? " " + opts.className : "");
  root.style.position = "fixed";
  root.style.zIndex = "10000";
  root.appendChild(opts.content);
  if (opts.at) {
    root.style.left = opts.at.x + "px";
    root.style.top = opts.at.y + "px";
  } else if (opts.anchor) {
    root.style.left = Math.max(8, opts.anchor.left) + "px";
    if (opts.placement === "below") root.style.top = opts.anchor.bottom + 4 + "px";
    else root.style.bottom = window.innerHeight - opts.anchor.top + 4 + "px";
  }
  document.body.appendChild(root);
  activePopover = { root, anchorEl: opts.anchorEl ?? null, onDismiss: opts.onDismiss ?? null };
  setTimeout(() => {
    if (!activePopover) return;
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onPopoverKey, true);
  }, 0);
  return { close: closePopover };
}

// ── composer ─────────────────────────────────────────────────────────────
export interface ComposerFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
}

export interface ComposerOpts {
  onSend: () => void;
  onTyping?: () => void;
  format: () => ComposerFormat;
  onColor?: (v: string) => void;
  mentionCandidates?: (fragment: string) => Array<{ pubkey: string; screenName: string }>;
  rows?: number;
}

export interface ComposerHandle {
  bindTextarea: (el: unknown) => void;
  bindColor: (el: unknown) => void;
  getText(): string;
  clear(): void;
  focus(): void;
  applyPreview(): void;
  insert(str: string): void;
  openSmileyPicker(anchor: { left: number; top: number; bottom: number }, anchorEl?: unknown): void;
  dispose(): void;
}

// Detect an in-progress `@mention` at the caret; returns { start, query } or null.
function mentionContext(el: HTMLTextAreaElement): { start: number; query: string } | null {
  const value = el.value || "";
  const caret = el.selectionStart ?? value.length;
  let i = caret;
  while (i > 0) {
    const ch = value[i - 1];
    if (ch === "@") {
      if (i - 1 > 0 && /[A-Za-z0-9_]/.test(value[i - 2])) return null;
      return { start: i - 1, query: value.slice(i, caret) };
    }
    if (!/[A-Za-z0-9_]/.test(ch)) return null;
    i--;
  }
  return null;
}

export function createComposer(opts: ComposerOpts): ComposerHandle {
  void ensurePopoverCss();
  let ta: HTMLTextAreaElement | null = null;
  let colorEl: HTMLInputElement | null = null;

  // — @mention autocomplete state —
  let menu: { close: () => void; list: HTMLElement; ctxStart: number } | null = null;
  let activeIndex = 0;
  let candidates: Array<{ pubkey: string; screenName: string }> = [];

  function applyPreview(): void {
    if (!ta) return;
    const f = opts.format();
    ta.style.fontWeight = f.bold ? "bold" : "";
    ta.style.fontStyle = f.italic ? "italic" : "";
    ta.style.textDecoration = f.underline ? "underline" : "";
    ta.style.color = f.color && f.color !== "#000000" ? f.color : "";
  }

  function insert(str: string): void {
    if (!ta) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + str + ta.value.slice(end);
    const pos = start + str.length;
    ta.setSelectionRange(pos, pos);
    ta.focus();
  }

  function renderMentionList(): void {
    if (!menu) return;
    menu.list.textContent = "";
    candidates.forEach((c, i) => {
      const li = document.createElement("li");
      li.className = "cb-pager-mention-item" + (i === activeIndex ? " active" : "");
      const img = document.createElement("img");
      img.width = 16;
      img.height = 16;
      identiconSvg(c.pubkey, 16).then((svg: string) => {
        img.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
      });
      li.appendChild(img);
      const name = document.createElement("span");
      name.textContent = c.screenName || "(unknown)";
      li.appendChild(name);
      li.addEventListener("mousedown", (e: MouseEvent) => {
        e.preventDefault();
        pickCandidate(i);
      });
      menu!.list.appendChild(li);
    });
  }

  function ensureMentionOpen(ctxStart: number): void {
    if (menu) {
      menu.ctxStart = ctxStart;
      renderMentionList();
      return;
    }
    const list = document.createElement("ul");
    list.className = "cb-pager-mention-menu";
    const rect = ta!.getBoundingClientRect();
    const handle = openPopover({
      content: list,
      anchor: { left: rect.left, top: rect.top, bottom: rect.bottom },
      anchorEl: ta,
      placement: "above",
      className: "cb-pager-mention-popover",
      onDismiss: () => {
        menu = null;
      },
    });
    menu = { close: handle.close, list, ctxStart };
    renderMentionList();
  }

  function pickCandidate(i: number): void {
    const c = candidates[i];
    if (!c || !menu) return;
    const start = menu.ctxStart;
    menu.close();
    menu = null;
    const value = ta!.value || "";
    const caret = ta!.selectionStart ?? value.length;
    const ins = "@" + c.screenName + " ";
    ta!.value = value.slice(0, start) + ins + value.slice(caret);
    const next = start + ins.length;
    ta!.setSelectionRange(next, next);
    ta!.focus();
  }

  function refreshMention(): void {
    if (!opts.mentionCandidates) return;
    const ctx = mentionContext(ta!);
    if (!ctx) {
      if (menu) {
        menu.close();
        menu = null;
      }
      return;
    }
    const all = opts.mentionCandidates(ctx.query);
    candidates = all.slice(0, 8);
    if (!candidates.length) {
      if (menu) {
        menu.close();
        menu = null;
      }
      return;
    }
    if (activeIndex >= candidates.length) activeIndex = 0;
    ensureMentionOpen(ctx.start);
  }

  function bindTextarea(raw: unknown): void {
    ta = raw as HTMLTextAreaElement;
    ta.rows = opts.rows ?? 3;
    // Capture-phase keydown for the mention popover so it runs before the
    // enter-to-send handler and can intercept Enter/Tab/Arrows while open.
    ta.addEventListener(
      "keydown",
      (e: KeyboardEvent) => {
        if (!menu) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          e.stopImmediatePropagation();
          activeIndex = (activeIndex + 1) % candidates.length;
          renderMentionList();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          e.stopImmediatePropagation();
          activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
          renderMentionList();
        } else if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          e.stopImmediatePropagation();
          pickCandidate(activeIndex);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          menu.close();
          menu = null;
        }
      },
      true,
    );
    // Enter-to-send + typing pulse.
    ta.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        opts.onSend();
      } else if (opts.onTyping) {
        opts.onTyping();
      }
    });
    if (opts.mentionCandidates) {
      ta.addEventListener("input", () => {
        activeIndex = 0;
        refreshMention();
      });
      ta.addEventListener("keyup", (e: KeyboardEvent) => {
        if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) refreshMention();
      });
      ta.addEventListener("blur", () => {
        if (menu) {
          menu.close();
          menu = null;
        }
      });
    }
  }

  function bindColor(host: unknown): void {
    // The toolkit has no color widget; create the <input type=color> inside the
    // host slot the view hands us and inline-style it to the classic swatch.
    colorEl = document.createElement("input");
    colorEl.type = "color";
    colorEl.value = opts.format().color || "#000000";
    colorEl.style.cssText =
      "border:0;padding:0;height:20px;width:24px;cursor:var(--cursor-pointer);background:transparent;";
    colorEl.addEventListener("input", () => {
      if (opts.onColor) opts.onColor(colorEl!.value);
      applyPreview();
    });
    (host as HTMLElement).appendChild(colorEl);
  }

  function openSmileyPicker(
    anchor: { left: number; top: number; bottom: number },
    anchorEl?: unknown,
  ): void {
    if (activePopover) {
      closePopover();
      return;
    }
    void ensurePopoverCss();
    const grid = document.createElement("div");
    for (const item of PICKER_EMOJI) {
      const choice = document.createElement("button");
      choice.type = "button";
      choice.className = "cb-pager-smiley-choice";
      choice.title = item.label + "   " + item.code;
      const img = document.createElement("img");
      img.src = item.src;
      img.alt = item.code;
      img.width = 16;
      img.height = 16;
      choice.appendChild(img);
      choice.addEventListener("click", () => {
        insert(item.code);
        closePopover();
      });
      grid.appendChild(choice);
    }
    openPopover({
      content: grid,
      anchor,
      anchorEl: anchorEl as EventTarget | null | undefined,
      placement: "above",
      className: "cb-pager-smiley-popover",
    });
  }

  return {
    bindTextarea,
    bindColor,
    getText: () => (ta ? ta.value : ""),
    clear() {
      if (ta) {
        ta.value = "";
        applyPreview();
      }
    },
    focus() {
      if (ta) ta.focus();
    },
    applyPreview,
    insert,
    openSmileyPicker,
    dispose() {
      if (menu) {
        menu.close();
        menu = null;
      }
    },
  };
}

// Scroll a log container (captured via `.hostEl()`) to the bottom.
export function scrollToBottom(raw: unknown): void {
  const el = raw as HTMLElement | null;
  if (el) el.scrollTop = el.scrollHeight;
}
