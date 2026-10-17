import { expect, test } from "bun:test";
import { FRAME_INACTIVE_PAINT, FRAME_PAPER, FRAME_UNSAVED_CLOSE } from "./frame-defaults.ts";
import { type FrameChromeEnvironment, frameChromeStyle } from "./frame-chrome-style.ts";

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
