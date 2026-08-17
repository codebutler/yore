// buzz-window.ts — the small driver for Buzz's irreducibly-imperative
// composer bits, handed the message <textarea> / color-input elements via
// the toolkit's `.hostEl()` escape hatch. Everything else in Buzz (buddy
// list, message threads, room member list, dialogs) is toolkit widgets on
// signals; only these genuinely need direct element control:
//   1. the message <textarea> caret (smiley insertion, @mention commit,
//      enter-to-send, live format preview),
//   2. the <input type=color> (no color widget in the toolkit yet), and
//   3. the smiley-picker + @mention autocomplete popovers.
//
// DOM-FREE (#627 Phase 3): checked with the no-DOM lib by
// tsconfig.nodom.json. The `.hostEl()` handouts (the textarea/color-input
// elements the VIEW already built as toolkit widgets) arrive as `Host`
// handles (sdk/platform/dom.ts) and are unwrapped to a full `HTMLElement` via
// `Host.node()` — the one unavoidable driver-only escape hatch, living in
// platform. The smiley grid + @mention row are built as toolkit widgets
// (`GhostButton`/`Img`/`Box`/`Span`) rather than raw markup, since
// `openPopover`/`openListbox` both take widget content.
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
import { Box, Span, Img, GhostButton, Widget, accent, bgWindow } from "../../../sdk/gui/toolkit.ts";
import { type Host, type KeySample, onElementKeys } from "../../../sdk/platform/dom.ts";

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
    const choice = new GhostButton()
      .w(28)
      .h(28)
      .inlineFlex()
      .items("center")
      .justify("center")
      .padX(0)
      .padY(0)
      .tooltip(item.label + "   " + item.code)
      // Overrides the base hover(bg:transparent) GhostButton set — the
      // hover layer is a shared map, so this only touches bg/border,
      // leaving GhostButton's other defaults (minW 0, transparent rest
      // state) intact.
      .hover((s) => s.bg(accent(0.12)).border(accent(0.4)));
    choice.child(new Img().alt(item.code).src(item.src).w(16).h(16));
    choice.onClick(() => onPick(item.code));
    grid.child(choice);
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
  bindTextarea: (el: Host) => void;
  bindColor: (el: Host) => void;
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
  const caret = el.selectionStart ?? el.value.length;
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
  const img = new Img().w(16).h(16).flex("0 0 auto");
  void identiconSvg(c.pubkey, 16).then((svg: string) => {
    img.src("data:image/svg+xml;utf8," + encodeURIComponent(svg));
  });
  row.child(img);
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
    ta.style.setProperty("font-weight", f.bold ? "bold" : "");
    ta.style.setProperty("font-style", f.italic ? "italic" : "");
    ta.style.setProperty("text-decoration", f.underline ? "underline" : "");
    ta.style.setProperty("color", f.color && f.color !== "#000000" ? f.color : "");
  }

  function insert(str: string): void {
    if (!ta) return;
    const value = ta.value;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = value.slice(0, start) + str + value.slice(end);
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
      maxHeight: 200,
      renderRow: buildMentionRow,
      onActivate: (_c, i) => pickCandidate(i),
      onDismiss: () => {
        if (activeFloater?.kind === "mention" && activeFloater.handle === handle) {
          activeFloater = null;
        }
      },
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
    const caret = ta!.selectionStart ?? ta!.value.length;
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

  // Merges what used to be TWO keydown listeners (a capture-phase mention-
  // popover interceptor + a bubble-phase enter-to-send/typing-pulse
  // listener, the second cut short via stopImmediatePropagation when the
  // first intercepted a key) into one function on one `onKeys` binding: with
  // both halves in the same call, an early `return` after the mention branch
  // is the exact same "don't reach the second half" effect
  // stopImmediatePropagation gave two separate same-element listeners.
  function handleKeyDown(k: KeySample): void {
    const handle = activeMention();
    if (handle) {
      if (k.key === "ArrowDown") {
        k.consume();
        activeIndex = (activeIndex + 1) % candidates.length;
        handle.setHighlight(activeIndex);
        return;
      } else if (k.key === "ArrowUp") {
        k.consume();
        activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
        handle.setHighlight(activeIndex);
        return;
      } else if (k.key === "Enter" || k.key === "Tab") {
        k.consume();
        pickCandidate(activeIndex);
        return;
      } else if (k.key === "Escape") {
        k.consume();
        closeActiveFloater();
        return;
      }
    }
    // Enter-to-send + typing pulse.
    if (k.key === "Enter" && !k.shift) {
      k.preventDefault();
      opts.onSend();
    } else if (opts.onTyping) {
      opts.onTyping();
    }
  }

  function bindTextarea(raw: Host): void {
    const element = raw.node();
    if (!(element instanceof HTMLTextAreaElement)) {
      throw new Error("Buzz composer host must be a textarea");
    }
    ta = element;
    ta.setAttribute("rows", String(opts.rows ?? 3));

    onElementKeys(ta, (k) => {
      if (k.kind === "down") {
        handleKeyDown(k);
        return;
      }
      // keyup — re-evaluate the mention popover on caret movement (arrow/
      // home/end keys move the caret without an "input" event).
      if (
        opts.mentionCandidates &&
        (k.key === "ArrowLeft" || k.key === "ArrowRight" || k.key === "Home" || k.key === "End")
      ) {
        refreshMention();
      }
    });

    if (opts.mentionCandidates) {
      (() => {
        const controller = new AbortController();
        ta.addEventListener(
          "input",
          () => {
            activeIndex = 0;
            refreshMention();
          },
          { signal: controller.signal },
        );
        return () => controller.abort();
      })();
      // A click elsewhere blurs the textarea (rows activate on pointerdown +
      // preventDefault, so clicking a mention row does NOT reach here) —
      // this is the mention popup's outside-dismiss.
      (() => {
        const controller = new AbortController();
        ta.addEventListener(
          "blur",
          () => {
            if (activeMention()) closeActiveFloater();
          },
          { signal: controller.signal },
        );
        return () => controller.abort();
      })();
    }
  }

  function bindColor(host: Host): void {
    // The toolkit has no color widget; create the <input type=color> and
    // inline-style it to the classic swatch, mounted into the host slot the
    // view hands us.
    const hostHandle = host.node();
    colorEl = document.createElement("input");
    colorEl.setAttribute("type", "color");
    colorEl.value = opts.format().color || "#000000";
    colorEl.style.setProperty("border", "0");
    colorEl.style.setProperty("padding", "0");
    colorEl.style.setProperty("height", "20px");
    colorEl.style.setProperty("width", "24px");
    colorEl.style.setProperty("cursor", "var(--cursor-pointer)");
    colorEl.style.setProperty("background", "transparent");
    (() => {
      const controller = new AbortController();
      colorEl.addEventListener(
        "input",
        () => {
          if (opts.onColor) opts.onColor(colorEl!.value);
          applyPreview();
        },
        { signal: controller.signal },
      );
      return () => controller.abort();
    })();
    hostHandle.append(colorEl);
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
export function scrollToBottom(raw: Host | null): void {
  if (raw == null) return;
  const el = raw.node();
  el.scrollTop = el.scrollHeight;
}
