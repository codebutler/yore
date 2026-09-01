// buzz-window.ts — shared DOM-free composer behavior for Buzz's IM and room
// views. The textarea, color input, smiley picker, and mention list are all
// toolkit widgets; caret state crosses only as value offsets.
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
import {
  Box,
  Span,
  Img,
  GhostButton,
  Input,
  TextArea,
  Widget,
  accent,
  bgWindow,
  rAccent,
  rTransparent,
} from "../../../sdk/gui/toolkit.ts";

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
      .hover((s) => s.bg(rAccent(0.12)).border(rAccent(0.4)));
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
  textarea: TextArea;
  colorInput: Input;
  getText(): string;
  clear(): void;
  focus(): void;
  insert(str: string): void;
  openSmileyPicker(anchor: { left: number; top: number; bottom: number }, anchorEl?: unknown): void;
  dispose(): void;
}

// Detect an in-progress `@mention` at the caret; returns { start, query } or null.
function mentionContext(textarea: TextArea): { start: number; query: string } | null {
  const value = textarea.getValue();
  const caret = textarea.getSelection()?.from ?? value.length;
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
  const img = new Img().w(16).h(16).flexNone();
  void identiconSvg(c.pubkey, 16).then((svg: string) => {
    img.src("data:image/svg+xml;utf8," + encodeURIComponent(svg));
  });
  row.child(img);
  row.child(new Span(c.screenName || "(unknown)"));
  return row;
}

export function createComposer(opts: ComposerOpts): ComposerHandle {
  const textarea = new TextArea().rows(opts.rows ?? 3);
  const colorInput = new Input({ bare: true })
    .type("color")
    .value(opts.format().color || "#000000")
    .noBorder()
    .padX(0)
    .padY(0)
    .h(20)
    .w(24)
    .cursor("pointer")
    .bg(rTransparent());

  // — @mention autocomplete state —
  let mentionCtxStart = 0;
  let activeIndex = 0;
  let candidates: MentionCandidate[] = [];

  function activeMention(): ListboxHandle<MentionCandidate> | null {
    return activeFloater?.kind === "mention" ? activeFloater.handle : null;
  }

  function insert(str: string): void {
    const value = textarea.getValue();
    const selection = textarea.getSelection();
    const start = selection?.from ?? value.length;
    const end = selection?.to ?? value.length;
    textarea.value(value.slice(0, start) + str + value.slice(end));
    const pos = start + str.length;
    textarea.setSelectionRange(pos, pos).focus();
  }

  function ensureMentionOpen(ctxStart: number): void {
    mentionCtxStart = ctxStart;
    if (activeMention()) return; // already open — just tracking a new ctxStart
    closeActiveFloater(); // single-active-popover: closes an open smiley grid
    const handle = openListbox<MentionCandidate>({
      anchor: () => {
        const r = textarea.rect();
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
    const value = textarea.getValue();
    const caret = textarea.getSelection()?.from ?? value.length;
    const ins = "@" + c.screenName + " ";
    textarea.value(value.slice(0, start) + ins + value.slice(caret));
    const next = start + ins.length;
    textarea.setSelectionRange(next, next).focus();
  }

  function refreshMention(): void {
    if (!opts.mentionCandidates) return;
    const ctx = mentionContext(textarea);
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
    const handle = activeMention();
    if (!handle) return;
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
  function handleKeyDown(k: { key: string; shift: boolean; preventDefault: () => void }): boolean {
    const handle = activeMention();
    if (handle) {
      if (k.key === "ArrowDown") {
        k.preventDefault();
        activeIndex = (activeIndex + 1) % candidates.length;
        handle.setHighlight(activeIndex);
        return true;
      } else if (k.key === "ArrowUp") {
        k.preventDefault();
        activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
        handle.setHighlight(activeIndex);
        return true;
      } else if (k.key === "Enter" || k.key === "Tab") {
        k.preventDefault();
        pickCandidate(activeIndex);
        return true;
      } else if (k.key === "Escape") {
        k.preventDefault();
        closeActiveFloater();
        return true;
      }
    }
    // Enter-to-send + typing pulse.
    if (k.key === "Enter" && !k.shift) {
      k.preventDefault();
      opts.onSend();
    } else if (opts.onTyping) {
      opts.onTyping();
    }
    return false;
  }

  textarea.onKeyDown((key) => {
    const consumed = handleKeyDown(key);
    if (
      !consumed &&
      opts.mentionCandidates &&
      (key.key === "ArrowLeft" ||
        key.key === "ArrowRight" ||
        key.key === "Home" ||
        key.key === "End")
    ) {
      setTimeout(refreshMention, 0);
    }
  });
  if (opts.mentionCandidates) {
    textarea.onInput(() => {
      activeIndex = 0;
      refreshMention();
    });
    textarea.onBlur(() => {
      if (activeMention()) closeActiveFloater();
    });
  }
  colorInput.onInput((value) => opts.onColor?.(value));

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
    textarea,
    colorInput,
    getText: () => textarea.getValue(),
    clear() {
      textarea.value("");
    },
    focus() {
      textarea.focus();
    },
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
