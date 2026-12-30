import { expect, test } from "bun:test";
import type {
  WindowFrameBooleanSource,
  WindowFrameCommand,
  WindowFrameAppearance,
  WindowFrameEvent,
  WindowFrameOptions,
  WindowFrameRect,
  WindowFrameGeometry,
} from "./window-frame-contract.ts";
import {
  copyWindowFramePaperAppearance,
  copyWindowFramePaperSnapshot,
  normalizeWindowFrameGeometry,
  resolveWindowFrameLength,
  validateWindowFrameBodySize,
  validateWindowFrameInitialGeometry,
  windowFramePartPresentation,
} from "./window-frame-contract.ts";

const frame: WindowFrameRect = { left: 10, top: 20, width: 600, height: 420 };
const paperAppearance = () => ({
  colorId: "yellow",
  palette: {
    accent: { rgb: [200, 168, 0] as [number, number, number], opacity: 1 },
    paper: { rgb: [255, 248, 196] as [number, number, number], opacity: 1 },
    ink: { rgb: [74, 59, 0] as [number, number, number], opacity: 1 },
    lineColor: { rgb: [200, 168, 0] as [number, number, number], opacity: 0.25 },
    thumb: { rgb: [200, 168, 0] as [number, number, number], opacity: 1 },
  },
});

test("paper appearance admission owns values and rejects malformed channels", () => {
  const source = paperAppearance();
  const accepted = copyWindowFramePaperAppearance(source);
  source.palette.paper.rgb[0] = 1;
  expect(accepted.palette.paper.rgb).toEqual([255, 248, 196]);
  expect(Object.isFrozen(accepted)).toBe(true);
  expect(Object.isFrozen(accepted.palette.paper.rgb)).toBe(true);

  const sparse = paperAppearance();
  sparse.palette.paper.rgb = Array(3) as [number, number, number];
  expect(() => copyWindowFramePaperAppearance(sparse)).toThrow("valid RGB color");
  for (const malformed of [null, false, 0])
    expect(() => Reflect.apply(copyWindowFramePaperAppearance, undefined, [malformed])).toThrow(
      "must be an object",
    );
});

test("paper appearance getters are sampled once into the accepted snapshot", () => {
  const acceptedValue = paperAppearance();
  let reads = 0;
  const content = {
    get windowPaper() {
      reads++;
      return reads === 1 ? acceptedValue : null;
    },
  };
  const snapshot = {
    id: 1,
    kind: "application-window" as const,
    state: { layout: {}, paint: {}, content, control: {}, semantics: {}, interactions: {} },
    children: [],
  };
  const accepted = copyWindowFramePaperSnapshot(snapshot);
  expect(reads).toBe(1);
  expect(accepted.state.content.windowPaper?.colorId).toBe("yellow");
});

test("paper part presentation emits only restrictive accepted-state overrides", () => {
  expect(windowFramePartPresentation({}, { active: false }, "window-titlebar")).toEqual({});
  expect(windowFramePartPresentation({ paper: true }, { active: true }, "window-titlebar")).toEqual(
    {},
  );
  expect(
    windowFramePartPresentation({ paper: true }, { active: false }, "window-titlebar"),
  ).toEqual({ hidden: true });
  expect(windowFramePartPresentation({ paper: true }, { active: false }, "window-resize")).toEqual({
    opacity: 0,
    pointerEvents: "none",
  });
  expect(windowFramePartPresentation({ paper: true }, { active: true }, "window-collapse")).toEqual(
    { hidden: true },
  );
});

test("window frame options cover the current mount configuration", () => {
  const options: WindowFrameOptions = {
    name: "notes.txt",
    label: "Notes",
    labelSuffix: " / ARCHIVE",
    group: "amp",
    groupLead: true,
    independentClose: true,
    mobileClusterSeparator: "strong",
    minId: "notes-task",
    dockTo: "amp",
    dockSide: "bottom",
    dockAlign: "center",
    dockFitHeight: "column",
    dockFitWidth: false,
    noResize: false,
    resizeY: true,
    noClose: false,
    noMinimize: false,
    noMaximize: false,
    noCollapse: false,
    noTitlebar: false,
    dragAnywhere: true,
    noActivate: false,
    opensInactive: false,
    noTaskButton: false,
    utility: false,
    compact: true,
    sticky: false,
    alwaysOnTop: false,
    minWidth: "content",
    minHeight: 60,
    aspectBody: "16/9",
    document: true,
    documentIcon: "text",
    paper: true,
    mobile: false,
    minimized: false,
    width: frame.width,
    height: frame.height,
    left: frame.left,
    top: frame.top,
  };

  expect(options.dockSide).toBe("bottom");
});

test("frame geometry normalization preserves presence and owns percent values", () => {
  const percent = { unit: "percent" as const, value: 25 };
  const normalized = normalizeWindowFrameGeometry({
    left: percent,
    top: -12,
    width: undefined,
    zIndex: 7,
  });
  percent.value = 90;
  expect(normalized).toEqual({
    left: { unit: "percent", value: 25 },
    top: -12,
    width: null,
    zIndex: 7,
  });
  expect(normalizeWindowFrameGeometry({})).toEqual({});
  expect(resolveWindowFrameLength(normalized.left, 400)).toBe(100);
  expect(() => normalizeWindowFrameGeometry({ width: -1 })).toThrow("nonnegative");
  expect(() => normalizeWindowFrameGeometry({ zIndex: 1.5 })).toThrow("integer");
  expect(() => resolveWindowFrameLength({ unit: "percent", value: Number.MAX_VALUE }, 2)).toThrow(
    "finite",
  );
  const arbitraryCss: WindowFrameGeometry = {
    // @ts-expect-error Arbitrary host CSS is outside the closed frame contract.
    width: "calc(100% - 1px)",
  };
  expect(arbitraryCss.width).toBe("calc(100% - 1px)");
});

test("initial frame geometry admits finite pixels without widening mount options", () => {
  expect(() => {
    validateWindowFrameInitialGeometry({ name: "negative", left: -20, top: -10 });
  }).not.toThrow();
  expect(() => {
    validateWindowFrameInitialGeometry({ name: "intrinsic" });
  }).not.toThrow();
  expect(() => {
    validateWindowFrameInitialGeometry({ name: "bad", width: -1 });
  }).toThrow("nonnegative");
  expect(() => {
    validateWindowFrameInitialGeometry({ name: "bad", left: Number.POSITIVE_INFINITY });
  }).toThrow("finite");
  expect(() => {
    validateWindowFrameInitialGeometry({
      name: "bad",
      width: { unit: "percent", value: 50 },
    } as never);
  }).toThrow("numeric");
  expect(() => {
    validateWindowFrameInitialGeometry({ name: "bad-paper", paper: "paper" } as never);
  }).toThrow("paper option must be boolean");
  const inherited = Object.assign(Object.create({ width: Number.NaN }), {
    name: "inherited",
  }) as WindowFrameOptions;
  expect(() => {
    validateWindowFrameInitialGeometry(inherited);
  }).toThrow("finite");
});

test("Window body sizes admit finite positive content dimensions", () => {
  expect(() => {
    validateWindowFrameBodySize(123.5, 77.5);
  }).not.toThrow();
  for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    expect(() => {
      validateWindowFrameBodySize(value, 80);
    }).toThrow("finite and positive");
});

test("frame events and commands are closed, value-only protocols", () => {
  const events: WindowFrameEvent[] = [
    { type: "intent", intent: { type: "activate" } },
    { type: "intent", intent: { type: "snap-menu", anchor: frame } },
    {
      type: "drag-start",
      gesture: { pointer: { x: 30, y: 40 }, frame },
    },
    { type: "drag-move", gesture: { frame, delta: { x: 20, y: 10 }, scale: 1 } },
    { type: "drag-end", gesture: { frame } },
    { type: "resize-start", gesture: { frame } },
    { type: "resize-move", gesture: { frame } },
    { type: "resize-end", gesture: { frame } },
    { type: "geometry-settled", frame },
  ];
  const snapEnabled: WindowFrameBooleanSource = () => true;
  const commands: WindowFrameCommand[] = [
    { type: "read-frame" },
    { type: "read-authored-geometry" },
    {
      type: "set-geometry",
      geometry: { left: 100, width: { unit: "percent", value: 50 } },
    },
    { type: "move-to", left: 120, top: 80, durationMs: 150 },
    { type: "set-body-size", width: 600, height: 400 },
    { type: "set-snap-to-grid", source: snapEnabled },
    {
      type: "set-appearance",
      appearance: {
        clientDecorated: true,
        independentStack: true,
        detached: true,
        group: "wine-1",
        groupLead: false,
        icon: "px-wine",
      } satisfies WindowFrameAppearance,
    },
    { type: "set-owner", ownerId: 12 },
    { type: "set-geometry-persistence-key", key: "filer:folder" },
    { type: "detach" },
  ];

  expect(events).toHaveLength(9);
  expect(commands[2]).toEqual({
    type: "set-geometry",
    geometry: { left: 100, width: { unit: "percent", value: 50 } },
  });
  expect(commands.at(-1)).toEqual({ type: "detach" });
});
