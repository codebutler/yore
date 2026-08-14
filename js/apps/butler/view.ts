// view.ts — Butler's toolkit chrome. The PlainTalk-style companion window: the
// left column holds the animated robot (a `.hostEl()` box filled by the DOM
// driver, butler-window.ts) over the state label; the right column holds the
// reply area (a second `.hostEl()` box the driver reveals text into, since the
// per-character playback-synced reveal + <em> stage directions are irreducibly
// imperative DOM) over the chevron + input row. Zero app CSS: fluent widget
// styles + token colors; the driver adopts the sprite/keyframes sheet itself.
//
// The character panel is a FIXED 120px decorative column (not a resizable
// SplitView) — matching the classic utility window; it's a fixed sprite, not a
// nav rail, so there's nothing to resize.

import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import type { Host } from "../../../sdk/platform/dom.ts";
import {
  Window,
  Box,
  Label,
  Glyph,
  TextArea,
  Select,
  Checkbox,
  Button,
  Spacer,
  fg,
  accent,
  type Widget,
  type WindowChrome,
  type SelectEntry,
} from "../../../sdk/gui/toolkit.ts";
import type { ButlerStore } from "./store.ts";

export interface ButlerViewOpts {
  store: ButlerStore;
  onSend: (text: string) => void;
  onEscape: () => void;
  // Hand the two host elements (character face, reply area) to the DOM driver.
  makeDriver: (charEl: Host, replyEl: Host) => void;
}

export interface ButlerViewHandle {
  root: Widget;
  focusInput(): void;
  clearInput(): void;
}

export function buildButlerView(chrome: WindowChrome, opts: ButlerViewOpts): ButlerViewHandle {
  return mountView(chrome, (cx) => butlerView(cx, opts));
}

function butlerView(cx: ViewCx, opts: ButlerViewOpts): ButlerViewHandle {
  const { store } = opts;

  // Left column: the 64×64 character face (driver-filled) over the state label.
  const faceHost = new Box().w(64).h(64);
  const stateLabel = new Label()
    .size(12)
    .letterSpacing(0.05)
    .lineHeight("1")
    .color(fg(0.6))
    .align("center")
    .bindText(store.statusLabel);
  const side = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(4)
    .w(120)
    .padX(8)
    .padY(8)
    .borderRight(fg(0.25))
    .child(faceHost)
    .child(stateLabel);

  // Right column: reply (driver-filled, scrolls) over the input row.
  const replyHost = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .preWrap()
    .wrapAnywhere()
    .padX(8)
    .padY(8)
    .borderBottom(fg(0.25));

  const input = new TextArea()
    .rows(1)
    .placeholder("Enter query…")
    .spellcheck(false)
    .grow()
    .minW(0)
    .resize("none")
    .bg("transparent")
    .borderNone()
    .padY(4)
    .lineHeight(1.3)
    .autoGrow(5)
    .bindDisabled(store.inputDisabled)
    .bindReadOnly(store.inputReadOnly)
    .focusStyle((t) => t.outline("none"))
    .onKeyDown((e) => {
      if (e.key === "Enter" && !e.shift) {
        e.preventDefault();
        if (store.inputReadOnly.get()) return; // a turn is in flight
        opts.onSend(input.getValue());
      } else if (e.key === "Escape") {
        e.preventDefault();
        opts.onEscape();
      }
    });

  const prompt = new Glyph("px-chevron-right").color(fg(0.7));
  const inputRow = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .padX(4)
    .bg("var(--bg-input)")
    .child(prompt)
    .child(input);

  const main = new Box().grow().flexCol().minW(0).child(replyHost).child(inputRow);

  const root = new Window(cx.chrome)
    .flexRow()
    .items("stretch")
    .boxBorder()
    .fill()
    .bg("var(--bg-window)")
    .child(side)
    .child(main);

  // hostEl runs synchronously — the driver is built inside this reactive owner
  // root (so its effects auto-dispose), before build returns.
  faceHost.hostEl((faceEl) => replyHost.hostEl((replyEl) => opts.makeDriver(faceEl, replyEl)));

  // Track the input-row prompt tint to focus / disabled state (classic
  // :focus-within / :has(:disabled) rules).
  input.on("focus", () => prompt.color(accent()));
  input.on("blur", () => prompt.color(fg(0.7)));

  return {
    root,
    focusInput: () => input.focus(),
    clearInput: () => input.clear(),
  };
}

// ── Settings window ─────────────────────────────────────────────────────────
// The classic settings sheet (customDialog attached to the main window) becomes
// a small utility window here: Model + Voice-engine pickers, tool-calling +
// voice toggles. Every control auto-applies on change (no Save/Cancel); Done
// closes. refresh() re-syncs the controls to the live state on each open.

export interface ButlerSettingsState {
  model: string;
  tools: boolean;
  engine: string;
  voice: boolean;
  proactive: "off" | "tray" | "tips";
  proactiveVoice: boolean;
}
export interface ButlerSettingsOpts {
  modelOptions: SelectEntry[];
  engineOptions: SelectEntry[];
  proactiveOptions: SelectEntry[];
  onModel: (id: string) => void;
  onTools: (on: boolean) => void;
  onEngine: (id: string) => void;
  onVoice: (on: boolean) => void;
  onProactive: (mode: "off" | "tray" | "tips") => void;
  onProactiveVoice: (on: boolean) => void;
  onResetDismissed: () => void;
  onClose: () => void;
}
export interface ButlerSettingsHandle {
  root: Widget;
  refresh(state: ButlerSettingsState): void;
}

export function buildButlerSettingsView(
  chrome: WindowChrome,
  opts: ButlerSettingsOpts,
): ButlerSettingsHandle {
  return mountView(chrome, (cx) => settingsView(cx, opts));
}

function settingsView(cx: ViewCx, opts: ButlerSettingsOpts): ButlerSettingsHandle {
  const modelSel = new Select(opts.modelOptions).onChange((v) => opts.onModel(v));
  const modelRow = new Box().flexCol().gap(2).child(new Label().text("Model")).child(modelSel);

  const toolsBox = new Checkbox("Enable tool calling (recommended only on 3B+ models)").onChange(
    (on) => opts.onTools(on),
  );

  const engineSel = new Select(opts.engineOptions).onChange((v) => opts.onEngine(v));
  const engineRow = new Box().flexCol().gap(2).child(new Label().text("Voice")).child(engineSel);

  const voiceBox = new Checkbox("Enable voice").onChange((on) => opts.onVoice(on));

  const proactiveSel = new Select(opts.proactiveOptions).onChange((v) => {
    if (v === "off" || v === "tray" || v === "tips") opts.onProactive(v);
  });
  const proactiveRow = new Box()
    .flexCol()
    .gap(2)
    .child(new Label().text("Proactive tips"))
    .child(proactiveSel);
  const proactiveVoiceBox = new Checkbox("Speak proactive tips").onChange((on) =>
    opts.onProactiveVoice(on),
  );
  const resetDismissedBtn = new Button("Reset dismissed tips").onClick(() =>
    opts.onResetDismissed(),
  );

  const doneBtn = new Button("Done").onClick(() => opts.onClose());
  const footer = new Box().flexRow().items("center").child(new Spacer()).child(doneBtn);

  const root = new Window(cx.chrome)
    .flexCol()
    .gap(10)
    .padX(14)
    .padY(14)
    .bg("var(--bg-window)")
    .child(modelRow)
    .child(toolsBox)
    .child(engineRow)
    .child(voiceBox)
    .child(proactiveRow)
    .child(proactiveVoiceBox)
    .child(resetDismissedBtn)
    .child(footer);

  return {
    root,
    refresh(state) {
      modelSel.value(state.model);
      toolsBox.checked(state.tools);
      engineSel.value(state.engine);
      voiceBox.checked(state.voice);
      proactiveSel.value(state.proactive);
      proactiveVoiceBox.checked(state.proactiveVoice);
    },
  };
}
