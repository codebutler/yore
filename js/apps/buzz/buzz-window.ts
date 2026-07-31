// buzz-window.ts — the small DOM driver for Buzz's irreducibly-imperative
// composer bits, handed the raw <textarea> / color-input elements via the
// toolkit's `.hostEl()` escape hatch. Everything else in Buzz (buddy list,
// message threads, room member list, dialogs) is toolkit widgets on signals;
// only these genuinely need the DOM:
//   1. the message <textarea> caret (smiley insertion, @mention commit,
//      enter-to-send, live format preview),
//   2. the <input type=color> (no color widget in the toolkit yet), and
//   3. the smiley-picker + @mention autocomplete popovers.
// Same seam as cam/chirp/machines. DOM-typed driver: checked with the real
// `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it from
// the no-DOM gate), zero `any` — `.hostEl()` elements are cast once at entry.
//
// The two popovers ride the shared floating-layer engine (menu convergence
// #420 PR3): the smiley grid is a static `openPopover` (sdk/gui/surface.ts —
// dismiss-on-outside/Escape built in); the @mention autocomplete is
// `openListbox` (sdk/gui/listbox.ts) — the SAME controlled-highlight,
// update-in-place, no-focus-steal typeahead shape run-dialog's suggestion
// popup uses (proof it's a real engine primitive, not run-dialog-shaped).
// Only one of the two is ever open at a time (`activeFloater`), matching the
// classic single-active-popover behavior this replaces. Both stamp the
// `yore-popup` hit-test class (see sdk/gui/surface.ts's class-vocabulary
// contract), so window-manager/drop-targets/etc. keep treating a click on
// either as chrome, not "outside".

import { PICKER_EMOJI } from "./buzz-model.ts";
import { identiconSvg } from "../../identicon.ts";
import { openPopover, type PopoverHandle, type Bounds } from "../../../sdk/gui/surface.ts";
import { openListbox, type ListboxHandle } from "../../../sdk/gui/listbox.ts";
import { Box, Span, Widget, accent, bgWindow } from "../../../sdk/gui/toolkit.ts";

interface MentionCandidate {
  pubkey: string;
  screenName: string;
}

type ActiveFloater =
  | { kind: "smiley"; handle: PopoverHandle }
  | { kind: "mention"; handle: ListboxHandle<MentionCandidate> }
  | null;
let activeFloater: ActiveFloater = null;

function closeActiveFloater(): void {
  if (!activeFloater) return;
  const f = activeFloater;
  activeFloater = null;
  f.handle.close();
}

// ── smiley picker: a static openPopover grid ─────────────────────────────

function buildSmileyGrid(onPick: (code: string) => void): Widget {
  const grid = new Box()
    .gridCols("repeat(4, 28px)")
    .gap(2)
    .padX(4)
    .padY(4)
    .border(accent(0.55))
    .bg(bgWindow())
    .shadow(`2px 2px 0 ${accent(0.2)}`);
  for (const item of PICKER_EMOJI) {
    const choice = document.createElement("button");
    choice.type = "button";
    choice.title = item.label + "   " + item.code;
    choice.style.cssText =
      "width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;" +
      "border:1px solid transparent;background:transparent;padding:0;cursor:var(--cursor-pointer);";
    choice.addEventListener("pointerenter", () => {
      choice.style.background = accent(0.12);
      choice.style.borderColor = accent(0.4);
    });
    choice.addEventListener("pointerleave", () => {
      choice.style.background = "transparent";
      choice.style.borderColor = "transparent";
    });
    const img = document.createElement("img");
    img.src = item.src;
    img.alt = item.code;
    img.width = 16;
    img.height = 16;
    img.style.cssText = "image-rendering:pixelated;pointer-events:none;";
    choice.appendChild(img);
    choice.addEventListener("click", () => onPick(item.code));
    grid.el.appendChild(choice);
  }
  return grid;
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

// Build one @mention candidate row: a 16×16 identicon + the screen name.
function buildMentionRow(c: MentionCandidate): Widget {
  const row = new Box().flexRow().gap(6).padX(6).padY(3);
  const img = document.createElement("img");
  img.width = 16;
  img.height = 16;
  img.style.cssText = "image-rendering:pixelated;flex:0 0 auto;";
  void identiconSvg(c.pubkey, 16).then((svg: string) => {
    img.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  });
  row.el.appendChild(img);
  row.child(new Span(c.screenName || "(unknown)"));
  return row;
}

export function createComposer(opts: ComposerOpts): ComposerHandle {
  let ta: HTMLTextAreaElement | null = null;
  let colorEl: HTMLInputElement | null = null;

  // — @mention autocomplete state —
  let mentionCtxStart = 0;
  let activeIndex = 0;
  let candidates: MentionCandidate[] = [];

  function activeMention(): ListboxHandle<MentionCandidate> | null {
    return activeFloater?.kind === "mention" ? activeFloater.handle : null;
  }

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

  function ensureMentionOpen(ctxStart: number): void {
    mentionCtxStart = ctxStart;
    if (activeMention()) return; // already open — just tracking a new ctxStart
    closeActiveFloater(); // single-active-popover: closes an open smiley grid
    const handle = openListbox<MentionCandidate>({
      anchor: () => {
        const r = ta!.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      },
      placement: "top-start",
      className: "yore-buzz-mention-popover",
      maxHeight: 200,
      renderRow: buildMentionRow,
      onActivate: (_c, i) => pickCandidate(i),
    });
    activeFloater = { kind: "mention", handle };
  }

  function pickCandidate(i: number): void {
    const c = candidates[i];
    const handle = activeMention();
    if (!c || !handle) return;
    const start = mentionCtxStart;
    closeActiveFloater();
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
      if (activeMention()) closeActiveFloater();
      return;
    }
    const all = opts.mentionCandidates(ctx.query);
    candidates = all.slice(0, 8);
    if (!candidates.length) {
      if (activeMention()) closeActiveFloater();
      return;
    }
    if (activeIndex >= candidates.length) activeIndex = 0;
    ensureMentionOpen(ctx.start);
    const handle = activeMention()!;
    handle.setItems(candidates);
    handle.setHighlight(activeIndex);
  }

  function bindTextarea(raw: unknown): void {
    ta = raw as HTMLTextAreaElement;
    ta.rows = opts.rows ?? 3;
    // Capture-phase keydown for the mention popover so it runs before the
    // enter-to-send handler and can intercept Enter/Tab/Arrows while open.
    // The listbox never registers its own keyboard handling (controlled
    // highlight — see sdk/gui/listbox.ts's header comment), so this IS the
    // "ArrowDown" contract for the mention popup.
    ta.addEventListener(
      "keydown",
      (e: KeyboardEvent) => {
        const handle = activeMention();
        if (!handle) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          e.stopImmediatePropagation();
          activeIndex = (activeIndex + 1) % candidates.length;
          handle.setHighlight(activeIndex);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          e.stopImmediatePropagation();
          activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
          handle.setHighlight(activeIndex);
        } else if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          e.stopImmediatePropagation();
          pickCandidate(activeIndex);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeActiveFloater();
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
      // A click elsewhere blurs the textarea (rows activate on pointerdown +
      // preventDefault, so clicking a mention row does NOT reach here) —
      // this is the mention popup's outside-dismiss.
      ta.addEventListener("blur", () => {
        if (activeMention()) closeActiveFloater();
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
    _anchorEl?: unknown,
  ): void {
    // Toggle: reopening while already open just closes it (matches the
    // classic single-active-popover behavior).
    if (activeFloater?.kind === "smiley") {
      closeActiveFloater();
      return;
    }
    closeActiveFloater();
    const content = buildSmileyGrid((code) => {
      insert(code);
      closeActiveFloater();
    });
    const bounds: Bounds = {
      left: anchor.left,
      top: anchor.top,
      right: anchor.left,
      bottom: anchor.bottom,
    };
    const handle = openPopover({
      anchor: bounds,
      content,
      placement: "top-start",
      className: "yore-buzz-smiley-popover",
      onDismiss: () => {
        if (activeFloater?.kind === "smiley") activeFloater = null;
      },
    });
    activeFloater = { kind: "smiley", handle };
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
      // Only this composer's own mention popup — never an unrelated smiley
      // grid that happens to be the active floater (it may belong to a
      // DIFFERENT composer instance; `activeFloater` is shared module state,
      // matching the classic single-active-popover design).
      if (activeMention()) closeActiveFloater();
    },
  };
}

// Scroll a log container (captured via `.hostEl()`) to the bottom.
export function scrollToBottom(raw: unknown): void {
  const el = raw as HTMLElement | null;
  if (el) el.scrollTop = el.scrollHeight;
}
