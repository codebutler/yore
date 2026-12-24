import { expect, test } from "bun:test";
import {
  FRAME_DEFAULTS,
  FRAME_INACTIVE_OPACITY,
  FRAME_INACTIVE_PAINT,
  FRAME_MOBILE_SEPARATOR,
  FRAME_PAPER,
  FRAME_SHEET_SHADOWS,
  FRAME_UNSAVED_CLOSE,
} from "./frame-defaults.ts";
import {
  type FrameChromeEnvironment,
  frameChromeStyle,
  frameControlMark,
  frameRootBase,
  frameRootOverride,
} from "./frame-chrome-style.ts";

const base = { layout: {}, paint: { background: { token: "button" } } } as const;
const env = (changes: Partial<FrameChromeEnvironment> = {}): FrameChromeEnvironment => ({
  options: {},
  active: true,
  unsaved: false,
  clientDecorated: false,
  ...changes,
});

test("an inactive window's titlebar and title lose their fill, a dialog's do not", () => {
  for (const kind of ["window-titlebar", "window-title"] as const) {
    expect(frameChromeStyle(kind, base, env({ active: false }), false).paint).toMatchObject({
      background: FRAME_INACTIVE_PAINT.background,
    });
    expect(
      frameChromeStyle(kind, base, env({ active: false, options: { dialog: "floating" } }), false)
        .paint.background,
    ).toEqual(base.paint.background);
  }
  // No accepted state yet is not inactive.
  expect(
    frameChromeStyle("window-titlebar", base, env({ active: undefined }), false).paint.background,
  ).toEqual(base.paint.background);
});

test("an unsaved window's close button is red, darker while pressed", () => {
  const close = (pressed: boolean) =>
    frameChromeStyle("window-close", base, env({ unsaved: true }), pressed).paint.background;
  expect(close(false)).toEqual(FRAME_UNSAVED_CLOSE.background);
  expect(close(true)).toEqual(FRAME_UNSAVED_CLOSE.pressedBackground);
});

test("a paper window stripes its active titlebar and hides it while inactive", () => {
  const paper = { paper: true } as const;
  expect(
    frameChromeStyle("window-titlebar", base, env({ options: paper }), false).paint,
  ).toMatchObject(FRAME_PAPER.activeTitlebar);
  expect(
    frameChromeStyle("window-titlebar", base, env({ options: paper, active: false }), false).layout
      .hidden,
  ).toBe(true);
  expect(
    frameChromeStyle("window-resize", base, env({ options: paper, active: false }), false).paint,
  ).toMatchObject({ opacity: 0, pointerEvents: "none" });
});

test("a client-decorated window hides the host's titlebar and grip", () => {
  for (const kind of ["window-titlebar", "window-resize"] as const)
    expect(frameChromeStyle(kind, base, env({ clientDecorated: true }), false).layout.hidden).toBe(
      true,
    );
});

test("the frame's own look: full chrome, none for CSD, the same while maximized", () => {
  expect(frameRootBase(env())).toEqual(FRAME_DEFAULTS);
  expect(frameRootBase(env({ active: false })).paint.opacity).toBe(FRAME_INACTIVE_OPACITY);
  expect(frameRootBase(env({ clientDecorated: true })).paint).toEqual({});
  // A maximized frame keeps its edge: its geometry puts the edge past the
  // working area, so a maximize slides it out of view instead of dropping it.
  expect(frameRootBase(env({ maximized: true }))).toEqual(FRAME_DEFAULTS);
});

test("a sheet keeps its edges and uses the double outline outside its border box", () => {
  const paint = frameRootBase(env({ options: { sheet: true } })).paint;
  expect(paint.shadows).toBe(FRAME_SHEET_SHADOWS);
  expect(paint.shadow).toBeUndefined();
  expect(paint.borderTop).toBe(FRAME_DEFAULTS.paint.borderTop);
  expect(paint.borderLeft).toBe(FRAME_DEFAULTS.paint.borderLeft);
  expect(paint.borderRight).toBe(FRAME_DEFAULTS.paint.borderRight);
  expect(frameRootBase(env()).paint).toEqual(FRAME_DEFAULTS.paint);
  expect(frameRootBase(env({ options: { sheet: true }, maximized: true })).paint).toEqual(paint);
});

test("the grip hides while collapsed or maximized; a phone stack draws its separator", () => {
  for (const state of [{ collapsed: true }, { maximized: true }])
    expect(frameChromeStyle("window-resize", base, env(state), false).layout.hidden).toBe(true);
  expect(frameRootOverride(env({ separator: "strong" })).borderTop).toEqual({
    width: 1,
    pattern: "solid",
    color: FRAME_MOBILE_SEPARATOR.strong,
  });
});

test("window-control marks: close glyph coloured by the frame state, rules for the rest", () => {
  const frame = { unsaved: false, paper: false, collapsed: false, touchDialog: false };
  expect(frameControlMark("window-close", { ...frame, unsaved: true })?.color).toEqual(
    FRAME_UNSAVED_CLOSE.mark,
  );
  expect(frameControlMark("window-close", { ...frame, paper: true })?.color).toEqual(
    FRAME_PAPER.closeMark,
  );
  expect(frameControlMark("window-close", { ...frame, touchDialog: true })).toMatchObject({
    inset: 9,
    alwaysShown: true,
  });
  expect(frameControlMark("window-collapse", { ...frame, collapsed: true })?.shape).toBe(
    "rule-double",
  );
  expect(frameControlMark("window-title", frame)).toBeNull();
});

test("a program that draws its frame without a shadow is given the desktop's", () => {
  const frame = { options: {}, active: true, unsaved: false };
  const shadow = FRAME_DEFAULTS.paint.shadow;
  expect(shadow).toBeDefined();
  expect(frameRootBase({ ...frame, clientDecorated: "no-shadow" }).paint).toEqual({ shadow });
  expect(frameRootBase({ ...frame, clientDecorated: true }).paint).toEqual({});
});
