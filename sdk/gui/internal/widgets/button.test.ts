import { accentColor, calculatedLength, percent, px } from "./widget.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Button } from "./button.ts";
import { Style } from "../style.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import {
  MENU_CARET_TRAILING,
  resolveWidgetStyle,
} from "../../../platform/renderer/widget-defaults.ts";

const bounds = { left: 10, top: 20, right: 40, bottom: 50, width: 30, height: 30 };
const modifiers = { shift: true, alt: false, ctrl: true, meta: false };

test("Button keeps semantic labels distinct from paint recipes", () => {
  const labeled = new Button("Save");
  const ghost = new Button().look("ghost");

  expect(widgetKernel(labeled).state.content.text).toBe("Save");
  expect(widgetKernel(labeled).state.paint.recipe).toBe("button");
  expect(widgetKernel(labeled).state.control).toMatchObject({
    enabled: true,
    buttonType: "button",
  });
  expect(widgetKernel(ghost).state.content.text).toBeUndefined();
  expect(widgetKernel(ghost).state.paint.recipe).toBe("ghost-button");
});

test("Button exposes native type, enabled binding, and dialog recipes semantically", () => {
  const enabled = signal(true);
  const button = new Button("Run")
    .type("submit")
    .bindEnabled(enabled)
    .dialog({ primary: true, mobile: true });

  expect(widgetKernel(button).state.control.buttonType).toBe("submit");
  expect(button.isEnabled()).toBe(true);
  expect(widgetKernel(button).state.layout).toMatchObject({
    minWidth: { unit: "px", value: 0 },
    minHeight: { unit: "px", value: 48 },
    grow: 1,
    shrink: 1,
  });
  expect(widgetKernel(button).state.paint.background).toEqual({ token: "accent", opacity: 0.18 });

  enabled.set(false);
  expect(button.isEnabled()).toBe(false);
});

test("ordinary dialog buttons use the shared face in every interaction state", () => {
  const plain = new Button("Cancel");
  const dialog = new Button("Cancel").dialog();
  for (const context of [
    {},
    { hovered: true },
    { pressed: true },
    { enabled: false },
    { focused: true, focusVisible: true },
  ]) {
    expect(resolveWidgetStyle(plain.state.layout, plain.state.paint, context)).toEqual(
      resolveWidgetStyle(dialog.state.layout, dialog.state.paint, context),
    );
  }
  expect(plain.getFont().size).toBe(15);
  expect(plain.getPadX()).toBe(16);
  expect(new Button().look("tool").getFont().size).toBe(14);
  expect(new Button().size(18).getFont().size).toBe(18);
});

test("the shared hover face preserves authored border and ink", () => {
  const button = new Button().noBorder().foreground(accentColor(0.5));
  const hovered = resolveWidgetStyle(button.state.layout, button.state.paint, { hovered: true });
  expect(hovered.paint.border?.width).toBe(0);
  expect(hovered.paint.foreground).toEqual({ token: "accent", opacity: 0.5 });
});

test("Button click callbacks retain legacy-compatible coordinates and event control", () => {
  const renderer = new RecordingRenderer();
  const samples: Array<{ x: number; y: number; left: number; bottom: number; shift: boolean }> = [];
  const button = new Button("Open").onClick((event) => {
    samples.push({
      x: event.x,
      y: event.y,
      left: event.left,
      bottom: event.bottom,
      shift: event.shift,
    });
    event.consume();
  });
  const mounted = widgetKernel(button).mount(renderer, "root");

  const response = renderer.emit({
    type: "press",
    id: button.id,
    button: 0,
    clientX: 15,
    clientY: 25,
    clickCount: 1,
    bounds,
    modifiers,
  });

  expect(samples).toEqual([{ x: 15, y: 25, left: 10, bottom: 50, shift: true }]);
  expect(response).toEqual({ type: "consume" });
  mounted.dispose();
});

test("Button accepts content-sized width and auto right margin without raw CSS", () => {
  const button = new Button("Browse…").w("fit-content").mR("auto");

  expect(widgetKernel(button).state.layout.width).toEqual({ unit: "content" });
  expect(widgetKernel(button).state.layout.marginRight).toEqual({ unit: "auto" });
});

test("Button preserves calculated flex bases as typed layout state", () => {
  expect(() => new Button("Toggle").flex("1 1 calc(50% - 3px)")).toThrow(
    "unsupported retained length",
  );
  const button = widgetKernel(new Button("Toggle")).layout({
    grow: 1,
    shrink: 1,
    basis: calculatedLength(percent(50), "subtract", px(3)),
  });

  expect(widgetKernel(button).state.layout).toMatchObject({
    grow: 1,
    shrink: 1,
    basis: {
      unit: "calculation",
      left: { unit: "percent", value: 50 },
      operator: "subtract",
      right: { unit: "px", value: 3 },
    },
  });
});

test("Widget hideScrollbar uses the typed hidden scrollbar paint state", () => {
  const button = new Button("Scroll").hideScrollbar();

  expect(widgetKernel(button).state.paint.scrollbar).toBe("none");
});

test("a look sets the face and takes it back; the caller's own settings stay", () => {
  const tool = new Button("Start").look("tool").icon("play").shortcut("F5").tooltip("Start");
  expect(tool.getLook()).toBe("tool");
  expect(widgetKernel(tool).state.paint.recipe).toBe("tool-button");
  expect(tool.getIconName()).toBe("play");
  expect(widgetKernel(tool).state.content.tooltip).toBe("Start (F5)");
  // The glyph, then the caption.
  expect(tool.childNodes).toHaveLength(2);

  const icon = new Button("Refresh").look("icon").iconName("reload");
  expect(widgetKernel(icon).state.content.text).toBe("");
  expect(widgetKernel(icon).state.content.tooltip).toBe("Refresh");
  expect(widgetKernel(icon).state.semantics.label).toBe("Refresh");
  expect(widgetKernel(icon).state.layout.minWidth).toEqual({ unit: "px", value: 28 });

  const labeled = new Button("Open").look("iconLabel").iconName("folder");
  expect(labeled.childNodes.map((c) => widgetKernel(c).state.content.text)).toEqual([
    undefined,
    "Open",
  ]);
  expect(widgetKernel(labeled).state.layout.mode).toBe("column");

  const back = new Button("x").look("icon").look("standard");
  expect(widgetKernel(back).state.paint.recipe).toBe("button");
  expect(widgetKernel(back).state.layout.minWidth).toBeUndefined();
  expect(widgetKernel(back).state.content.text).toBe("x");

  const kept = new Button("x").minW(40).look("icon").look("ghost");
  expect(widgetKernel(kept).state.layout.minWidth).toEqual({ unit: "px", value: 40 });
  expect(widgetKernel(kept).state.paint.recipe).toBe("ghost-button");
});

test("a glyph given after the tool look is taken back with it", () => {
  const late = new Button("x").look("tool").iconName("play").look("standard");
  expect(widgetKernel(late).state.paint.recipe).toBe("button");
  expect(widgetKernel(late).state.layout.padding).toBeUndefined();
  expect(widgetKernel(late).state.paint.border).toBeUndefined();
  expect(widgetKernel(late).state.paint.background).toBeUndefined();
  expect(widgetKernel(late).state.paint.states?.hover).toBeUndefined();
  expect(late.getIconName()).toBe("play");
});

test("a pressed icon tool button keeps an accent wash over its clear face", () => {
  const toggle = new Button().look("tool").icon("bold-solid").pressed(true);
  const context = { kind: "button" as const, selected: true, semanticPressed: true };
  const on = resolveWidgetStyle(
    widgetKernel(toggle).state.layout,
    widgetKernel(toggle).state.paint,
    context,
  );
  expect(on.paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
  expect(on.paint.overlay).toEqual({ token: "accent", opacity: 0.22 });
  const off = resolveWidgetStyle(
    widgetKernel(toggle).state.layout,
    widgetKernel(toggle).state.paint,
    { kind: "button" },
  );
  expect(off.paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
});

test("dropdown(false) gives back the button's own right padding", () => {
  const padded = new Button("Run: Form1").look("tool").padR(7);
  padded.dropdown();
  expect(widgetKernel(padded).state.paint.menuCaret).toBe("trailing");
  expect(widgetKernel(padded).state.layout.paddingRight).toBe(MENU_CARET_TRAILING.padRight);
  // Turning it on twice keeps the first padding to give back.
  padded.dropdown();
  padded.dropdown(false);
  expect(widgetKernel(padded).state.paint.menuCaret).toBeUndefined();
  expect(widgetKernel(padded).state.layout.paddingRight).toBe(7);
  // A button with no right padding of its own goes back to none.
  const plain = new Button("Pick").dropdown().dropdown(false);
  expect(widgetKernel(plain).state.layout.paddingRight).toBeUndefined();
  // dropdown(false) on a button that never had the caret leaves its padding.
  expect(widgetKernel(new Button("x").padR(5).dropdown(false)).state.layout.paddingRight).toBe(5);
});

const hoveredPaint = (button: Button) =>
  resolveWidgetStyle(widgetKernel(button).state.layout, widgetKernel(button).state.paint, {
    kind: "button",
    hovered: true,
  }).paint;

test("an icon button's hover wash survives an authored background", () => {
  const tint = accentColor(0.07);
  const icon = hoveredPaint(new Button().look("icon").icon("x").background(tint));
  expect(icon.background).toEqual({ token: "accent", opacity: 0.07 });
  expect(icon.overlay).toEqual({ token: "foreground", opacity: 0.08 });

  const tool = hoveredPaint(new Button().look("tool").icon("x").background(tint));
  expect(tool.background).toEqual({ token: "accent", opacity: 0.07 });
  expect(tool.overlay).toEqual({ token: "accent", opacity: 0.12 });

  const iconLabel = hoveredPaint(new Button().look("iconLabel").icon("x").background(tint));
  expect(iconLabel.background).toEqual({ token: "accent", opacity: 0.07 });
  expect(iconLabel.overlay).toEqual({ token: "foreground", opacity: 0.06 });
});

test("an untinted icon button's hover washes over its clear fill", () => {
  const icon = hoveredPaint(new Button().look("icon").icon("x"));
  expect(icon.background).toMatchObject({ opacity: 0 });
  expect(icon.overlay).toEqual({ token: "foreground", opacity: 0.08 });
});

test("an authored state background replaces the face's wash", () => {
  const faces = [
    () => new Button().look("icon").icon("x"),
    () => new Button().look("iconLabel").icon("x"),
    () => new Button().look("tool").icon("x"),
  ];
  const x = accentColor(0.3);
  for (const make of faces) {
    const hover = make().hover(new Style().background(x));
    const h = resolveWidgetStyle(
      widgetKernel(hover).state.layout,
      widgetKernel(hover).state.paint,
      {
        kind: "button",
        hovered: true,
      },
    ).paint;
    expect(h.background).toEqual({ token: "accent", opacity: 0.3 });
    expect(h.overlay).toBeUndefined();

    const active = make().active(new Style().background(x));
    const a = resolveWidgetStyle(
      widgetKernel(active).state.layout,
      widgetKernel(active).state.paint,
      {
        kind: "button",
        hovered: true,
        pressed: true,
      },
    ).paint;
    expect(a.background).toEqual({ token: "accent", opacity: 0.3 });
    expect(a.overlay).toBeUndefined();
  }
});

test("a caller's state looks stay over the face through a look change", () => {
  const accent = new Style().background(accentColor(0.5));
  const button = new Button("x").look("tool").iconName("play").hover(accent);
  // The tool face's hover border shows under the caller's background.
  expect(widgetKernel(button).state.paint.states?.hover?.background).toEqual({
    token: "accent",
    opacity: 0.5,
  });
  expect(widgetKernel(button).state.paint.states?.hover?.border).toBeDefined();
  button.look("standard");
  // The face's states are taken back; the caller's look is not.
  expect(widgetKernel(button).state.paint.states?.hover).toEqual({
    background: { token: "accent", opacity: 0.5 },
  });
  button.look("icon");
  expect(widgetKernel(button).state.paint.states?.hover?.background).toEqual({
    token: "accent",
    opacity: 0.5,
  });
  expect(widgetKernel(button).state.paint.states?.pressed?.overlay).toBeDefined();
});

test("state overrides replace as a layer; clearing them shows the widget's own", () => {
  const button = new Button("x").look("icon");
  const own = widgetKernel(button).state.paint.states;
  const kernel = widgetKernel(button);
  kernel.setStateOverrides({ hover: { opacity: 0.5 }, selected: { opacity: 0.25 } });
  expect(widgetKernel(button).state.paint.states?.hover).toEqual({ ...own?.hover, opacity: 0.5 });
  expect(widgetKernel(button).state.paint.states?.selected).toEqual({ opacity: 0.25 });
  // The widget restyling itself keeps the overrides.
  button.look("iconLabel");
  expect(widgetKernel(button).state.paint.states?.hover?.opacity).toBe(0.5);
  expect(kernel.ownStates.hover?.opacity).toBeUndefined();
  kernel.setStateOverrides({});
  expect(widgetKernel(button).state.paint.states).toEqual(kernel.ownStates);
});

test("a glyph comes before the caption, whichever is set first", () => {
  const kinds = (button: Button) => button.childNodes.map((child) => child.constructor.name);
  for (const button of [
    new Button("Find").iconName("search"),
    new Button().iconName("search").text("Find"),
  ]) {
    expect(kinds(button)).toEqual(["Icon", "Text"]);
    expect(button.getText()).toBe("Find");
    // The caption is the child's: a widget's own text would come first.
    expect(widgetKernel(button).state.content.text ?? "").toBe("");
    button.text("");
    expect(kinds(button)).toEqual(["Icon"]);
  }
});
