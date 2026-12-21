// buzz-window.ts — shared DOM-free composer behavior for Buzz's IM and room
// views. The textarea, color input, smiley picker, and mention list are all
// toolkit widgets; caret state crosses only as value offsets.
//
// The two popovers ride the shared retained floating-layer widgets: the
// smiley grid is a static `openPopover` (dismiss-on-outside/Escape built in);
// the @mention autocomplete is `openListbox` — the SAME controlled-highlight,
// update-in-place, no-focus-steal typeahead shape run-dialog's suggestion
// popup uses (proof it's a real engine primitive, not run-dialog-shaped).
// Only one of the two is ever open at a time (`activeFloater`), matching the
// classic single-active-popover behavior this replaces. Both stamp the
// `yore-popup` hit-test class through the renderer's retained `popover` kind,
// so window-manager/drop-targets/etc. keep treating a click on either as
// chrome, not "outside".

import { PICKER_EMOJI } from "./buzz-model.ts";
import { identiconSvg } from "../../sdk/std/identicon.ts";
import {
  Box,
  Widget,
  Color,
  ColorPicker,
  TextArea,
  openListbox,
  openPopover,
  px,
  accentColor as accent,
  resolveColorHex,
  windowColor as bgWindow,
  type Bounds,
  type Listbox,
  type Popover,
  Style,
  Text,
  Button,
  Image,
} from "../../sdk/gui/toolkit.ts";
import {
  messageColorOf,
  messageStyleOf,
  sanitizeMessageStyle,
  type MessageFormat,
  type MessageStyle,
} from "../../sdk/net/chat/message.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { itemAt } from "../../sdk/std/array.ts";

interface MentionCandidate {
  pubkey: string;
  screenName: string;
}

type ActiveFloater =
  | { kind: "smiley"; handle: Popover }
  | { kind: "mention"; handle: Listbox }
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
    .gridTracks([px(28), px(28), px(28), px(28)])
    .gap(2)
    .padX(4)
    .padY(4)
    .border(accent(0.55))
    .background(bgWindow())
    .shadow(accent(0.2), 2, 2, 0);
  for (const item of PICKER_EMOJI) {
    const choice = new Button()
      .look("ghost")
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
      .hover(new Style().background(accent(0.12)).border(accent(0.4)));
    choice.child(
      new Text(item.emoji).style("inline").uiFont().size(14).lineHeight(1).letterSpacing(0),
    );
    choice.onClick(() => {
      onPick(item.code);
    });
    grid.child(choice);
  }
  return grid;
}

// ── message style ────────────────────────────────────────────────────────

/**
 * Paint a message's text style onto its text run — one rule for the IM
 * thread and the room log. The style is sanitized again here, so a line
 * stored before its ingress validated (or by an older build) cannot paint
 * anything the validator would have refused. A theme colour (`themeColor`,
 * preferred over the `color` hex fallback) paints in this reader's theme.
 */
export function applyMessageStyle(span: Text, raw: unknown): Text {
  const style = sanitizeMessageStyle(raw);
  if (!style) return span;
  if (style.bold) span.weight(700);
  if (style.italic) span.italic();
  if (style.underline) span.underline();
  const color = messageColorOf(style);
  if (color) span.foreground(color);
  return span;
}

// ── composer ─────────────────────────────────────────────────────────────
/** The format toolbar's state. The colour is sent as its `Color` text so a
 *  theme colour shows in each reader's own theme (`messageStyleOf`). */
export type ComposerFormat = MessageFormat;

export interface ComposerOpts {
  onSend: () => void;
  onTyping?: () => void;
  format: () => ComposerFormat;
  onColor?: (color: Color) => void;
  mentionCandidates?: (fragment: string) => Array<{ pubkey: string; screenName: string }>;
  rows?: number;
}

export interface ComposerHandle {
  textarea: TextArea;
  colorInput: ColorPicker;
  getText(): string;
  clear(): void;
  focus(): void;
  insert(str: string): void;
  /** The style to send for the composer's format (`messageStyleOf`): a theme
   *  colour carries the hex it paints here now, for builds that read only hex. */
  messageStyle(): MessageStyle | undefined;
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
      const beforeMention = value[i - 2];
      if (beforeMention && /[A-Za-z0-9_]/.test(beforeMention)) return null;
      return { start: i - 1, query: value.slice(i, caret) };
    }
    if (!ch || !/[A-Za-z0-9_]/.test(ch)) return null;
    i--;
  }
  return null;
}

// Build one @mention candidate row: a 16×16 identicon + the screen name.
function buildMentionRow(c: MentionCandidate): Widget {
  const row = new Box().flexRow().gap(6).padX(6).padY(3);
  const img = new Image().lazy().fill().pixelated().w(16).h(16).flexNone();
  void identiconSvg(c.pubkey, 16).then((svg: string) => {
    img.source("data:image/svg+xml;utf8," + encodeURIComponent(svg));
  });
  row.child(img);
  row.child(new Text(c.screenName || "(unknown)").style("inline"));
  return row;
}

export function createComposer(opts: ComposerOpts): ComposerHandle {
  const textarea = new TextArea().rows(opts.rows ?? 3);
  // The composer's text colour. Committed choices only: a preview would tint
  // the next message with a colour the user was still browsing past.
  const colorInput = new ColorPicker(opts.format().color).noBorder().h(20).w(24);

  // — @mention autocomplete state —
  let mentionCtxStart = 0;
  let activeIndex = 0;
  let candidates: MentionCandidate[] = [];

  function activeMention(): Listbox | null {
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
    const handle = openListbox(
      { anchor: textarea, placement: "top-start", maxHeight: 200 },
      environmentOf(textarea),
    )
      .onActivate(({ index }) => {
        pickCandidate(index);
      })
      .onDismiss(() => {
        if (activeFloater?.kind === "mention" && activeFloater.handle === handle) {
          activeFloater = null;
        }
      });
    activeFloater = { kind: "mention", handle };
  }

  function pickCandidate(i: number): void {
    const c = itemAt(candidates, i);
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
    handle.rows(candidates.map(buildMentionRow));
    handle.highlight(activeIndex);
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
        handle.highlight(activeIndex);
        return true;
      } else if (k.key === "ArrowUp") {
        k.preventDefault();
        activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
        handle.highlight(activeIndex);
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
  // Single-active-popover discipline: the colour panel joins the smiley grid
  // and the mention list in the one-at-a-time rule this composer has always had.
  colorInput.onOpen(() => {
    closeActiveFloater();
  });
  colorInput.onChange((change) => {
    if (change.phase === "commit") opts.onColor?.(change.value);
  });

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
    const handle = openPopover(
      {
        anchor: bounds,
        content,
        placement: "top-start",
      },
      environmentOf(textarea),
    ).onDismiss(() => {
      if (activeFloater?.kind === "smiley") activeFloater = null;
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
    messageStyle: () =>
      messageStyleOf(opts.format(), (color) => resolveColorHex(color, environmentOf(colorInput))),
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
