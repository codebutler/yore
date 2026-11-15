// The properties G1.3c-1 added so each is a Wren property (a setter with a
// reader): visible, background/foreground, font, the readers on tooltip,
// text alignment and gap, Slider/Progress ranges, ListView/Select, and a
// Window's frame placement before it is shown.

import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Color } from "../../../std/color.ts";
import { Font } from "../../../std/font.ts";
import { effect, root } from "../../../std/signal.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Badge } from "./badge.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Select } from "./select.ts";
import { Input } from "./input.ts";
import { Text } from "./text.ts";
import { ListView } from "./list-view.ts";
import { Progress } from "./progress.ts";
import { Slider } from "./slider.ts";
import { Window } from "./window.ts";

test("visible is the inverse of hidden", () => {
  const w = new Box();
  expect(w.isVisible()).toBe(true);
  expect(w.visible(false).isHidden()).toBe(true);
  expect(w.visible().isVisible()).toBe(true);
});

test("background and foreground take Colors, and null restores the widget's own", () => {
  const input = new Input();
  const own = widgetKernel(input).state.paint.background;
  input.background(Color.accent);
  expect(input.getBackground()?.toString()).toBe("accent");
  expect(widgetKernel(input).state.paint.background).not.toEqual(own);
  input.background(null);
  expect(input.getBackground()).toBeNull();
  expect(widgetKernel(input).state.paint.background).toEqual(own);
  const label = new Text("x").foreground(Color.parse("#336699"));
  expect(label.getForeground()?.toString()).toBe("#336699");
});

test("a widget's own look is the default background(null) returns to", () => {
  // Badge paints its own accent fill as it builds (paintBackground): a
  // user's colour overrides it, and null brings the badge's fill back.
  const badge = new Badge("3");
  const own = widgetKernel(badge).state.paint.background;
  expect(own).toBeDefined();
  expect(badge.getBackground()).toBeNull();
  badge.background(Color.danger);
  expect(widgetKernel(badge).state.paint.background).not.toEqual(own);
  badge.background(null);
  expect(widgetKernel(badge).state.paint.background).toEqual(own);
  expect(badge.getBackground()).toBeNull();
});

test("font takes a Font value and reads one back", () => {
  const label = new Text("x").font(new Font("serif", 24, true, true, false));
  expect(label.getFont().toString()).toBe("serif 24px bold italic");
  expect(new Text("y").getFont().toString()).toBe("default 14px");
  // A chrome family name still works.
  expect(
    widgetKernel(new Text("z").font("monospace")).state.paint.typography?.family,
  ).toBeDefined();
});

test("readers for tooltip, text alignment, gap, read-only and max length", () => {
  const box = new Box().tooltip("Hi").textAlign("center").gap(6);
  expect([box.getTooltip(), box.getTextAlign(), box.getGap()]).toEqual(["Hi", "center", 6]);
  const input = new Input().readOnly().maxLen(5);
  expect([input.isReadOnly(), input.getMaxLen()]).toEqual([true, 5]);
  expect(input.maxLen(0).getMaxLen()).toBe(0);
});

test("Slider and Progress ranges", () => {
  const s = new Slider(5).min(2).max(8).step(2);
  expect([s.getMin(), s.getMax(), s.getStep(), s.getPageStep()]).toEqual([2, 8, 2, 0.6]);
  const p = new Progress(0, 100).min(10).max(20).value(15);
  expect([p.getMin(), p.getMax(), p.getValue()]).toEqual([10, 20, 15]);
  expect(widgetKernel(p).state.control).toMatchObject({ progress: 5, max: 10 });
});

test("ListView and Select share the string list", () => {
  const list = new ListView().options(["pear", "apple"]).sorted().addOption("fig");
  list.selectedOption("fig");
  expect([list.getOptions(), list.getSelectedIndex()]).toEqual([["apple", "fig", "pear"], 1]);
  expect(list.getOption(2)).toBe("pear");
  expect(() => list.getOption(3)).toThrow(/ListView.getOption/);
  const combo = new Select().options(["S", "M", "L"]).selectedIndex(2);
  expect(combo.getSelectedOption()).toBe("L");
  expect(combo.removeOptionAt(2).getSelectedIndex()).toBeNull();
});

test("a string list's setters inside an effect do not subscribe it to their own write", () => {
  // Wrench's designer pushes every stored property in an effect; a setter
  // that read its state tracked re-ran that effect forever.
  const list = new ListView().options(["a"]);
  let runs = 0;
  const dispose = root((done) => {
    effect(() => {
      runs++;
      list.options(["a", "b"]).addOption("c").selectedIndex(0).sorted(false);
    });
    return done;
  });
  expect(runs).toBe(1);
  expect(list.getOptions()).toEqual(["a", "b", "c"]);
  dispose();
});

test("a Window's placement before it is shown waits for the frame", () => {
  const win = new Window().move(40, 50).width(300).height(120);
  expect([win.getLeft(), win.getTop(), win.getWidth(), win.getHeight()]).toEqual([
    40, 50, 300, 120,
  ]);
  expect(new Window().getWidth()).toBe(320);
});

const key = (id: number, kind: "down" | "up", k: string) =>
  ({
    type: "key",
    id,
    kind,
    key: k,
    code: `Key${k.toUpperCase()}`,
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: true, meta: false },
  }) as const;

test("onKeyDown/onKeyUp report the key; preventDefault and consume are the response", () => {
  const box = new Box();
  const seen: string[] = [];
  box.onKeyDown((e) => {
    seen.push(`down ${e.key} ctrl=${String(e.ctrl)}`);
    if (e.key === "s") e.preventDefault();
    if (e.key === "q") e.consume();
  });
  box.onKeyUp((e) => void seen.push(`up ${e.key}`));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(box).mount(renderer, "root");
  expect(renderer.emit(key(box.id as number, "down", "s") as never)).toEqual({
    type: "prevent-default",
  });
  expect(renderer.emit(key(box.id as number, "down", "q") as never)).toEqual({ type: "consume" });
  renderer.emit(key(box.id as number, "up", "s") as never);
  expect(seen).toEqual(["down s ctrl=true", "down q ctrl=true", "up s"]);
  mounted.dispose();
});

test("onMouseDown names the button and places the point in the widget", () => {
  const box = new Box();
  const seen: string[] = [];
  box.onMouseDown(
    (e) =>
      void seen.push(`${String(e.button)} [${e.buttons.join(",")}] ${String(e.x)},${String(e.y)}`),
  );
  box.onMouseMove((e) => void seen.push(`move ${String(e.button)}`));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(box).mount(renderer, "root");
  const pointer = (phase: "down" | "move", button: number, buttons: number) =>
    renderer.emit({
      type: "pointer",
      id: box.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button,
      buttons,
      clientX: 25,
      clientY: 40,
      movementX: 0,
      movementY: 0,
      pressure: 0.5,
      bounds: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  pointer("down", 2, 2);
  pointer("move", -1, 0);
  expect(seen[0]).toBe("right [right] 25,40");
  expect(seen[1]).toBe("move null");
  mounted.dispose();
});

test("padX, padY and rounded read the effective value, the recipe's default included", () => {
  const button = new Button("x");
  expect(button.getPadX()).toBe(16);
  expect(button.getPadY()).toBe(3);
  expect(button.getRounded()).toBe(0);
  // An explicit zero is an authored value, not "unset".
  expect(new Button("x").padX(0).getPadX()).toBe(0);
  expect(new Button("x").padY(0).getPadY()).toBe(0);
  expect(new Button("x").padX(5).padY(7).getPadX()).toBe(5);
  expect(new Button("x").padX(5).padY(7).getPadY()).toBe(7);
  // An all-sides padding counts as authored too.
  expect(new Button("x").padding(9).getPadX()).toBe(9);
  expect(new Button("x").padding(9).getPadY()).toBe(9);
  expect(new Button("x").rounded(4).getRounded()).toBe(4);
  expect(new Button("x").rounded(0).getRounded()).toBe(0);
  // No recipe, no authored value: zero.
  const label = new Text("x");
  expect(label.getPadX()).toBe(0);
  expect(label.getPadY()).toBe(0);
  expect(label.getRounded()).toBe(0);
  expect(new Box().getRounded()).toBe(0);
  expect(new Box().rounded(6).getRounded()).toBe(6);
});
