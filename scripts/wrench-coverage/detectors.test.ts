// Asserts real-tree facts, not fixtures: these detectors exist precisely to
// answer "is X generated / a control / a manifest field TODAY", so the test
// oracle is the actual generated tree and the actual runtime types. A
// detector that starts lying here means the generator or the runtime moved
// and docs/wrench/app-coverage.json needs a look, which is the point.
import { describe, expect, test } from "bun:test";
import { createDetectors } from "./detectors.mjs";

const d = createDetectors();

describe("controls", () => {
  test("a long-generated, ordinary widget is a control", () => {
    expect(d.controls("Button")).toBe(true);
    expect(d.controls("Toolbar", "StatusBar")).toBe(true);
  });

  // Synthetic names: a real widget that is not generated today will be
  // (G1 generates every widget), and the test would break when it is.
  test("false when any named widget is not a control", () => {
    expect(d.controls("Button", "NoSuchWidgetForTests")).toBe(false);
  });

  test("a widget with no generated form at all is not a control", () => {
    expect(d.controls("NoSuchWidgetForTests")).toBe(false);
    expect(d.controls("AnotherMissingWidgetForTests")).toBe(false);
  });
});

describe("generatedClasses", () => {
  test("true for a class generated as part of a control (its own name)", () => {
    expect(d.generatedClasses("Button")).toBe(true);
  });

  test("false for a class that isn't generated", () => {
    expect(d.generatedClasses("NoSuchWidgetForTests")).toBe(false);
    expect(d.generatedClasses("Button", "NoSuchWidgetForTests")).toBe(false);
  });
});

describe("services", () => {
  test("a tagged @wren-service module is generated", () => {
    expect(d.services("sdk/system/audio.ts")).toBe(true);
    expect(d.services("sdk/system/identity.ts")).toBe(true);
  });

  test("false for a module with no @wren-service tag", () => {
    expect(d.services("sdk/system/midi.ts")).toBe(false);
  });

  test("requires every named file when given several", () => {
    expect(d.services("sdk/system/audio.ts", "sdk/system/midi.ts")).toBe(false);
  });
});

describe("serviceMember", () => {
  test("finds a real member on a generated service", () => {
    expect(d.serviceMember("sdk/system/files.ts", "listVersions")).toBe(true);
  });

  test("false for a member that doesn't exist", () => {
    expect(d.serviceMember("sdk/system/files.ts", "notAMember_XYZ")).toBe(false);
  });

  test("throws for a file that was never generated", () => {
    expect(() => d.serviceMember("sdk/system/midi.ts", "anything")).toThrow(/is not generated/);
  });
});

describe("clipboardBeyondText", () => {
  test("false today — Clipboard is still the text-only four members", () => {
    expect(d.clipboardBeyondText()).toBe(false);
  });
});

describe("registerDynamicAppFields", () => {
  test("the made-app manifest contract carries the L2/L3/L4/S7 fields", () => {
    expect(d.registerDynamicAppFields("scheme")).toBe(true);
    expect(d.registerDynamicAppFields("opens", "openExts", "creates")).toBe(true);
    expect(d.registerDynamicAppFields("verbs")).toBe(true);
    expect(d.registerDynamicAppFields("packages")).toBe(true);
  });

  test("false for a field the manifest type does not have", () => {
    expect(d.registerDynamicAppFields("hideOnClose")).toBe(false);
    expect(d.registerDynamicAppFields("scheme", "hideOnClose")).toBe(false);
  });
});

describe("appSpecFields", () => {
  test("the runtime's per-project AppSpec carries document and launch", () => {
    expect(d.appSpecFields("document")).toBe(true);
    expect(d.appSpecFields("launch")).toBe(true);
    expect(d.appSpecFields("closeToTray")).toBe(true);
  });

  test("false for a field AppSpec does not have", () => {
    expect(d.appSpecFields("wallpaper")).toBe(false);
  });
});

describe("trayResidentAppSupport", () => {
  test("true — AppSpec.closeToTray and the generated Tray service both exist", () => {
    expect(d.trayResidentAppSupport()).toBe(true);
  });
});

describe("runtimeImports", () => {
  test("true for a module the runtime genuinely imports", () => {
    expect(d.runtimeImports("net/yorelink")).toBe(true);
  });

  test("false for a module nothing under sdk/wren/runtime imports yet", () => {
    expect(d.runtimeImports("system/wallpaper")).toBe(false);
  });
});

describe("busPropertyChangeEvent", () => {
  test("true — a generated *ChangeEvent value class exists (bus properties push whole)", () => {
    expect(d.busPropertyChangeEvent()).toBe(true);
  });
});

describe("always", () => {
  test("echoes its argument", () => {
    expect(d.always(true)).toBe(true);
    expect(d.always(false)).toBe(false);
  });
});
