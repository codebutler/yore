import { itemAt } from "../../sdk/std/array.ts";
// Appearance control panel — a property sheet of three tabs (four where the
// desktop drives the monitors itself: ./monitors.ts): Theme (the
// system accent color and monospace font), Desktop (the desktop picture) and Windows (window
// effects — Compiz-era html-in-canvas extras — and snap-to-grid). Texture effects
// need permanent canvas hosts; when the browser lacks drawElementImage
// their controls stay disabled with a short explanation. UI sounds,
// snap-to-grid and accent remain available.

import { signal, computed, effect, onCleanup, type Signal } from "../../sdk/std/signal.ts";
import type { Bounds, Widget, Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Checkbox,
  FormRow,
  Icon,
  Input,
  openPopover,
  accentColor,
  windowColor,
  Select,
  foregroundColor as fg,
  rgbColor as rgb,
  transparentColor as transparent,
  Style,
  Text,
  Button,
  Frame,
  Image,
  TabbedPane,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { monitorsPage } from "./monitors.ts";
import { Color } from "../../sdk/std/color.ts";
import {
  codeFontId,
  codeFontSize,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  monoFontId,
  MONO_FONT_OPTIONS,
  setSystemCodeFont,
  setSystemCodeSize,
  setSystemMonoFont,
  setSystemMonoSize,
  terminalFontSize,
  type MonoFontId,
} from "../../sdk/system/typography.ts";
import {
  closeEffect,
  openEffect,
  fxEnabled,
  setCloseEffect,
  setOpenEffect,
  setFxEnabled,
  type CloseEffect,
  type OpenEffect,
  type FxName,
  accentSwatches,
  accentId,
  setAccent,
  colorSchemeChoice,
  setColorSchemeChoice,
  type ColorSchemeChoice,
  textCaretStyle,
  setTextCaretStyle,
  type TextCaretStyle,
  effectsAvailable,
  snapEnabled,
  setSnapEnabled,
  type AccentId,
  desktopPicture,
  desktopPictures,
  setDesktopPicture,
  setDesktopPictureFit,
  clearDesktopPicture,
  setDarkDesktopPicture,
  clearDarkDesktopPicture,
  type DesktopPicture,
  type DesktopPictureFit,
} from "../../sdk/system/appearance.ts";
import { openFileDialog } from "../../sdk/system/dialog.ts";
import { stat, folder } from "../../sdk/system/files.ts";

const FX_ROWS: ReadonlyArray<{ id: FxName; label: string; needsTextures?: boolean }> = [
  { id: "wobbly", label: "Wobbly windows", needsTextures: true },
  { id: "genie", label: "Genie minimize", needsTextures: true },
  { id: "uiSounds", label: "UI sounds" },
];

const OPEN_OPTIONS: ReadonlyArray<{ value: OpenEffect; label: string }> = [
  { value: "fade", label: "Fade" },
  { value: "interlace", label: "Interlace" },
];

// One choice, not a toggle: burn, dust and wipe are alternative looks for
// the same moment, so they share a dropdown; "Fade" is the plain close.
const CLOSE_OPTIONS: ReadonlyArray<{ value: CloseEffect; label: string }> = [
  { value: "fade", label: "Fade" },
  { value: "burn", label: "Burn" },
  { value: "dust", label: "Dust" },
  { value: "wipe", label: "Wipe" },
];

const FIT_OPTIONS: ReadonlyArray<{ value: DesktopPictureFit; label: string }> = [
  { value: "fill", label: "Fill screen" },
  { value: "fit", label: "Fit to screen" },
  { value: "stretch", label: "Stretch" },
];
const COLOR_SCHEME_OPTIONS: ReadonlyArray<{ value: ColorSchemeChoice; label: string }> = [
  { value: "automatic", label: "Automatic" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const NO_PICTURE = "";
// The dropdown entry that opens the file picker (a value no path can be).
const OTHER_PICTURE = "other:";
const IMAGE_FIT = { fill: "cover", fit: "contain", stretch: "fill" } as const;

function fontPickerButton(
  label: string,
  family: Signal<string>,
  size: Signal<number>,
  setFamily: (value: MonoFontId) => Promise<void>,
  setSize: (value: number) => Promise<void>,
): Box {
  const name = (id: string) => MONO_FONT_OPTIONS.find((option) => option.value === id)?.label ?? id;
  const open = signal(false);
  const faceName = new Text()
    .style("inline")
    .growAuto()
    .minW(0)
    .nowrap()
    .ellipsis()
    .noPointer()
    .bindText(computed(() => name(family.get())));
  if (label === "Terminal") faceName.mono();
  else faceName.codeFont();
  const sizeLabel = new Text()
    .style("inline")
    .flexNone()
    .nowrap()
    .opacity(0.6)
    .noPointer()
    .mL(6)
    .mR(2)
    .bindText(computed(() => `${String(size.get())} px`));
  const caret = new Icon("chevron-down-2").w(14).h(14).flexNone().noPointer().opacity(0.55);
  const trigger = new Box("select")
    .flexRow()
    .grow()
    .minW(0)
    .padR(3)
    .noDrag()
    .role("button")
    .tabIndex(0)
    .ariaLabel(`Choose ${label.toLowerCase()} font`)
    .tooltip(`Choose ${label.toLowerCase()} font and size`)
    .bindSelected(open)
    .selectedStyle(new Style().outline(accentColor(0.6), 1, -1))
    .children([faceName, sizeLabel, caret]);
  let close: (() => void) | null = null;
  const toggle = (anchor: Bounds) => {
    if (close) {
      close();
      return;
    }
    const sample = new Text("Aa Bb 0123  {} =>").size(size.get()).minW(0);
    if (label === "Terminal") sample.mono();
    else sample.codeFont();
    sample.own(effect(() => sample.size(size.get())));
    const familySelect = new Select(MONO_FONT_OPTIONS)
      .grow()
      .minW(0)
      .bindValue(family)
      .onChange((value) => {
        const choice = MONO_FONT_OPTIONS.find((option) => option.value === value);
        if (!choice) return;
        void setFamily(choice.value).then(() => {
          family.set(choice.value);
          size.set(label === "Terminal" ? terminalFontSize() : codeFontSize());
        });
      });
    const sizeInput = new Input()
      .numeric({ min: FONT_SIZE_MIN, max: FONT_SIZE_MAX, step: 1 })
      .w(72)
      .bindValue(computed(() => String(size.get())))
      .ariaLabel(`${label} font size`)
      .onInput((raw) => {
        const value = Number(raw);
        if (!Number.isInteger(value) || value < FONT_SIZE_MIN || value > FONT_SIZE_MAX) return;
        void setSize(value).then(() => {
          size.set(value);
        });
      });
    const content = new Box()
      .flexCol()
      .gap(9)
      .p(10)
      .w(246)
      .border(accentColor(0.55))
      .background(windowColor())
      .shadow(accentColor(0.2), 2, 2, 0)
      .children([
        new FormRow("Font", familySelect, { labelWidth: 40, gap: 8, labelAlign: "left" }),
        new FormRow("Size", sizeInput, { labelWidth: 40, gap: 8, labelAlign: "left" }),
        new Box().p(7).border(fg(0.25)).child(sample),
      ]);
    open.set(true);
    const handle = openPopover(
      { anchor, content, trigger, placement: "bottom-start", band: "menu" },
      environmentOf(trigger),
    ).onDismiss(() => {
      close = null;
      open.set(false);
    });
    close = () => {
      handle.close();
    };
    familySelect.focus();
  };
  trigger
    .onClick((event) => {
      toggle(event.bounds);
    })
    .onKeyDown((event) => {
      if ((event.key !== "Enter" && event.key !== " ") || event.composing) return;
      toggle(trigger.measure());
      event.consume();
    });
  onCleanup(() => close?.());
  return trigger;
}

function fileName(path: string): string {
  return (path.split("/").pop() || path).replace(/\.[^.]+$/, "");
}

// The desktop picture: previews, the shipped pictures (and the user's own,
// when one is set) in a dropdown whose Other… picks any picture file, an
// optional other picture for dark mode, and the fit.
function pictureSection(cx: ViewCx): Frame {
  const current = signal<DesktopPicture | null>(desktopPicture.get());
  onCleanup(
    desktopPicture.on((next) => {
      current.set(next);
    }),
  );
  const choices = desktopPictures();
  const hasDark = computed(() => !!current.get()?.dark);

  // A dropdown of pictures, showing `selected`; `pick` sets the chosen file.
  function pictureSelect(
    label: string,
    selected: () => string | null,
    allowNone: boolean,
    pick: (path: string | null) => unknown,
  ): Select {
    const value = computed(() => selected() ?? NO_PICTURE);
    const entries = computed(() => {
      const path = selected();
      const list = [
        ...(allowNone ? [{ value: NO_PICTURE, label: "None (blueprint)" }] : []),
        ...choices.map((c) => ({ value: c.path, label: c.label })),
      ];
      if (path && !choices.some((c) => c.path === path))
        list.push({ value: path, label: fileName(path) });
      list.push({ value: OTHER_PICTURE, label: "Other…" });
      return list;
    });
    const select: Select = new Select()
      .grow()
      .minW(0)
      .ariaLabel(label)
      .bindEntries(entries)
      .bindValue(value)
      .onChange((chosen) => {
        if (chosen !== OTHER_PICTURE) return pick(chosen || null);
        // Other… is a command, not a choice: the dropdown goes back to the
        // picture in use, and a picked file replaces it.
        select.value(value.get());
        void openFileDialog({
          title: `Choose a ${label}`,
          folder: folder("documents"),
          fileAccept: "image/*",
          okLabel: "Choose",
          parent: cx.window,
        }).then((path) => path && pick(path));
        return;
      });
    return select;
  }

  const lightSelect = pictureSelect(
    "Desktop Picture",
    () => current.get()?.path ?? null,
    true,
    (path) => {
      if (path) setDesktopPicture(path);
      else clearDesktopPicture();
    },
  );
  const darkSelect = pictureSelect(
    "Dark Mode Picture",
    () => current.get()?.dark ?? null,
    false,
    (path) => {
      if (!path) return path;
      setDarkDesktopPicture(path);
      return undefined;
    },
  );

  // Turning it on starts dark mode on the same picture, ready to change.
  const darkBox = new Checkbox("Different in dark mode")
    .bindEnabled(computed(() => current.get() !== null))
    .bindChecked(hasDark)
    .onChange((on) => {
      const picture = current.get();
      if (on && picture) setDarkDesktopPicture(picture.path);
      else clearDarkDesktopPicture();
    });

  const fitSelect = new Select(FIT_OPTIONS)
    .w(126)
    .ariaLabel("Picture fit")
    .bindEnabled(computed(() => current.get() !== null))
    .bindValue(computed(() => current.get()?.fit ?? "fill"))
    .onChange((raw) => {
      const fit = FIT_OPTIONS.find((o) => o.value === raw)?.value ?? "fill";
      setDesktopPictureFit(fit);
    });

  // A preview loads its picture file itself (on each change of picture); no
  // picture is the bare button colour the blueprint draws on. A file that is
  // gone leaves the desktop on its blueprint, and the credit line says so.
  const fit = computed(() => IMAGE_FIT[current.get()?.fit ?? "fill"]);
  const preview = () =>
    new Image()
      .alt("")
      .w(128)
      .h(80)
      .flexNone()
      .background(Color.button)
      .border(fg(0.35))
      .bindFit(fit);
  const lightPreview = preview();
  const darkPreview = preview();
  const caption = (text: string) =>
    new Text(text).size(12).opacity(0.65).textAlign("center").bindVisible(hasDark);
  const missing = signal(false);
  let checked = 0;
  onCleanup(
    desktopPicture.on((next) => {
      lightPreview.file(next?.path ?? null);
      darkPreview.file(next?.dark ?? null);
      const at = ++checked;
      missing.set(false);
      const paths = [next?.path, next?.dark].filter((p): p is string => !!p);
      void Promise.all(paths.map((p) => stat(p).catch(() => null))).then((entries) => {
        if (at !== checked) return false;
        missing.set(entries.some((e) => !e));
        return undefined;
      });
    }),
  );

  const credit = new Text()
    .size(13)
    .opacity(0.65)
    .lineHeight(1.3)
    .preWrap()
    .bindText(
      computed(() => {
        const picture = current.get();
        if (!picture) return "";
        if (missing.get()) return "A picture file is missing, so the desktop shows its blueprint.";
        const credits = [picture.path, picture.dark]
          .map((p) => choices.find((c) => c.path === p)?.credit)
          .filter((c): c is string => !!c);
        return [...new Set(credits)].join("\n");
      }),
    );

  const mobile = isMobile();
  const row = (text: string, control: Select) => {
    const r = new FormRow(text, control, { labelWidth: 52, gap: 6, labelAlign: "left" });
    r.labelWidget.size(14).foreground(fg(0.85));
    return r;
  };
  const controls = new Box()
    .flexCol()
    .gap(6)
    .grow()
    .minW(0)
    .child(row("Picture", lightSelect))
    .child(new Box().padL(mobile ? 0 : 58).child(darkBox))
    .child(row("Dark", darkSelect).bindVisible(hasDark))
    .child(row("Fit", fitSelect));
  if (mobile) controls.wFull();
  const previews = (
    mobile ? new Box().flexRow().justify("center").gap(10) : new Box().flexCol().gap(2)
  )
    .flexNone()
    .child(new Box().flexCol().gap(2).child(lightPreview).child(caption("Light")))
    .child(
      new Box().flexCol().gap(2).bindVisible(hasDark).child(darkPreview).child(caption("Dark")),
    );

  const layout = mobile
    ? new Box().flexCol().gap(10).minW(0).child(previews).child(controls)
    : new Box().flexRow().items("start").gap(10).minW(0).child(previews).child(controls);

  return new Frame("Desktop picture").gap(6).child(layout).child(credit);
}

type AppearanceTab = "theme" | "desktop" | "windows" | "monitors";
const TABS: ReadonlyArray<{ value: AppearanceTab; label: string }> = [
  { value: "theme", label: "Theme" },
  { value: "desktop", label: "Desktop" },
  { value: "windows", label: "Windows" },
];
const PAGE_HEIGHT = 340;

export interface DisplayView {
  refresh(): void;
  dispose(): void;
}

function accentPicker(current: Signal<AccentId>): Box {
  const row = new Box()
    .flexRow()
    .flexWrap("wrap")
    .minW(0)
    .grow()
    .items("start")
    .gap(4)
    .padT(4)
    .padB(2)
    .radioGroup()
    .ariaLabel("Accent color");

  for (const opt of accentSwatches()) {
    const on = computed(() => current.get() === opt.id);
    const swatchColor = Color.hex(opt.color);
    // Outer GhostButton is the hit target + selected color ring (padding
    // around the fill). Inner Box is the color circle; selected paints a
    // thin white inset via border — Style has no inset shadow.
    const swatch = new Button()
      .look("ghost")
      .w(28)
      .h(28)
      .p(3)
      .minW(0)
      .flexNone()
      .flexRow()
      .items("center")
      .justify("center")
      .rounded(999)
      .background(transparent())
      .cursor("pointer")
      .tooltip(opt.id === "lagoon" ? "Lagoon — full-color pixel icons" : opt.label)
      .ariaLabel(opt.label)
      .radioControl()
      .bindCheckedState(on)
      .focusStyle(new Style().focusRing("outside"))
      .bindSelected(on)
      .selectedStyle(new Style().background(swatchColor))
      .onClick(() => {
        setAccent(opt.id);
        current.set(opt.id);
      });
    const sample = new Box()
      .w(22)
      .h(22)
      .flexNone()
      .rounded(999)
      .background(swatchColor)
      .border(transparent())
      .bindSelected(on)
      .selectedStyle(new Style().border(rgb(255, 255, 255)));
    if (opt.id === "lagoon") {
      const gold = rgb(255, 205, 105);
      const coral = rgb(229, 76, 82);
      sample.linearGradient(135, [
        { color: swatchColor, position: 35 },
        { color: gold, position: 35 },
        { color: gold, position: 65 },
        { color: coral, position: 65 },
      ]);
    }
    swatch.child(sample);

    row.child(
      new Box()
        .flexCol()
        .items("center")
        .gap(4)
        .flexNone()
        .w(36)
        .minW(36)
        .child(swatch)
        .child(
          new Text()
            .size(11)
            .h(14)
            .lineHeight(1.2)
            .textAlign("center")
            .nowrap()
            .opacity(0.65)
            .bindText(computed(() => (on.get() ? opt.label : ""))),
        ),
    );
  }
  return row;
}

function displayView(cx: ViewCx): { root: Window } & Omit<DisplayView, "dispose"> {
  // hostsEnabled() is fixed for the page lifetime (flag + nested-canvas
  // probe at first paint). Snap + fx + accent prefs can change from the
  // console or another tab — refresh() re-reads them.
  const canFx = effectsAvailable();
  const fx = signal(FX_ROWS.map((r) => fxEnabled(r.id)));
  const open = signal<string>(openEffect());
  const close = signal<string>(closeEffect());
  const snap = signal(snapEnabled());
  const accent = signal(accentId());
  const colorScheme = signal<ColorSchemeChoice>(colorSchemeChoice());
  const monoFont = signal<string>(monoFontId());
  const codeFont = signal<string>(codeFontId());
  const monoSize = signal(terminalFontSize());
  const codeSize = signal(codeFontSize());
  const caretStyle = signal<TextCaretStyle>(textCaretStyle());

  function refresh(): void {
    fx.set(FX_ROWS.map((r) => fxEnabled(r.id)));
    open.set(openEffect());
    close.set(closeEffect());
    snap.set(snapEnabled());
    accent.set(accentId());
    colorScheme.set(colorSchemeChoice());
    monoFont.set(monoFontId());
    codeFont.set(codeFontId());
    monoSize.set(terminalFontSize());
    codeSize.set(codeFontSize());
    caretStyle.set(textCaretStyle());
  }

  const unsupportedNote = new Text()
    .size(14)
    .opacity(0.75)
    .lineHeight(1.35)
    .text(
      "This desktop can't draw windows as textures, so Wobbly windows, Genie " +
        "minimize and the open/close effects are unavailable.",
    );

  const fxBoxes = FX_ROWS.map((row, i) =>
    new Checkbox(row.label)
      .enabled(!row.needsTextures || canFx)
      .bindChecked(computed(() => !!itemAt(fx.get(), i)))
      .onChange((on) => {
        setFxEnabled(row.id, on);
        const next = fx.get().slice();
        next[i] = on;
        fx.set(next);
      }),
  );

  const openSelect = new Select(OPEN_OPTIONS)
    .w(126)
    .enabled(canFx)
    .bindValue(open)
    .onChange((raw) => {
      const style = OPEN_OPTIONS.find((o) => o.value === raw)?.value ?? "fade";
      setOpenEffect(style);
      open.set(style);
    });
  const openRow = new FormRow("On open", openSelect, {
    labelWidth: "auto",
    gap: 8,
    labelAlign: "left",
  });

  const closeSelect = new Select(CLOSE_OPTIONS)
    .w(126)
    .enabled(canFx)
    .bindValue(close)
    .onChange((raw) => {
      const style = CLOSE_OPTIONS.find((o) => o.value === raw)?.value ?? "fade";
      setCloseEffect(style);
      close.set(style);
    });
  const closeRow = new FormRow("On close", closeSelect, {
    labelWidth: "auto",
    gap: 8,
    labelAlign: "left",
  });

  const theme = new Frame("Theme")
    .gap(10)
    .child(
      new FormRow(
        "Mode",
        new Select(COLOR_SCHEME_OPTIONS)
          .w(150)
          .bindValue(colorScheme)
          .onChange((raw) => {
            const choice = COLOR_SCHEME_OPTIONS.find((option) => option.value === raw)?.value;
            if (!choice) return;
            setColorSchemeChoice(choice);
            colorScheme.set(choice);
          }),
        { labelWidth: 44, gap: 6, labelAlign: "left" },
      ),
    )
    .child(
      (() => {
        const colorRow = new FormRow("Color", accentPicker(accent), {
          labelWidth: 44,
          gap: 6,
          align: "start",
          labelAlign: "left",
        });
        colorRow.labelWidget.size(14).foreground(fg(0.85)).mT(8);
        return colorRow;
      })(),
    );

  const typography = new Frame("Typography")
    .gap(6)
    .child(
      new FormRow(
        "Text cursor",
        new Select([
          { value: "block", label: "Block" },
          { value: "bar", label: "Bar" },
          { value: "underline", label: "Underline" },
        ])
          .w(150)
          .ariaLabel("Text cursor style")
          .bindValue(caretStyle)
          .onChange((raw) => {
            if (raw !== "block" && raw !== "bar" && raw !== "underline") return;
            setTextCaretStyle(raw);
            caretStyle.set(raw);
          }),
        { labelWidth: 84, gap: 8, labelAlign: "left" },
      ),
    )
    .child(
      new FormRow(
        "Terminal",
        fontPickerButton("Terminal", monoFont, monoSize, setSystemMonoFont, setSystemMonoSize),
        { labelWidth: 84, gap: 8, labelAlign: "left" },
      ),
    )
    .child(
      new FormRow(
        "Code editor",
        fontPickerButton("Code editor", codeFont, codeSize, setSystemCodeFont, setSystemCodeSize),
        { labelWidth: 84, gap: 8, labelAlign: "left" },
      ),
    )
    .child(
      new Text()
        .size(14)
        .opacity(0.65)
        .lineHeight(1.3)
        .text(
          "Terminal font also styles general monospace text; code editor font styles code consoles.",
        ),
    );

  const effects = new Frame("Window effects")
    .gap(8)
    .children(canFx ? [] : [unsupportedNote])
    .children(fxBoxes.slice(0, 2))
    .child(openRow)
    .child(closeRow)
    .children(fxBoxes.slice(2));

  const snapBox = new Checkbox("Snap windows to grid").bindChecked(snap).onChange((on) => {
    setSnapEnabled(on);
    snap.set(on);
  });

  const placement = new Frame("Window placement")
    .gap(8)
    .child(snapBox)
    .child(
      new Text()
        .size(14)
        .opacity(0.65)
        .lineHeight(1.3)
        .text("Align window edges to the desktop’s 10px cell grid while dragging and resizing."),
    );

  const mobile = isMobile();
  const page = (...frames: Widget[]) => new Box().flexCol().gap(12).p(10).minW(0).children(frames);
  const tab = signal<AppearanceTab>("theme");
  const screens = monitorsPage(cx);
  const shown = screens ? [...TABS, { value: "monitors" as const, label: "Monitors" }] : TABS;
  const tabs = new TabbedPane<AppearanceTab>(shown, { variant: "connected" })
    .minW(0)
    .bindValue(tab)
    .onChange((value) => {
      tab.set(value);
    })
    .pane("theme", page(theme, typography))
    .pane("desktop", page(pictureSection(cx)))
    .pane("windows", page(effects, placement));
  if (screens) tabs.pane("monitors", page(screens));
  const root = cx.window;
  root.title("Appearance").p(8).size(16).foreground(fg(0.9)).child(tabs);
  if (mobile) {
    // Fluid full-width scrollable layout on phone viewports so nothing clips.
    tabs.grow().minH(0);
    tabs.panes.scrollY();
    root.wFull().minW(0).fill();
  } else {
    // Every page shares the tallest one's height (Windows), so switching tabs
    // never resizes the window.
    tabs.panes.h(PAGE_HEIGHT);
    root.minW(480).maxW(480);
  }

  return { root, refresh };
}

export function buildDisplayView(window: Window): DisplayView {
  const {
    handle: { refresh },
    dispose,
  } = mountView(window, (cx) => displayView(cx));
  return { refresh, dispose };
}
