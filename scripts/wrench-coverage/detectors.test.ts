// Asserts real-tree facts, not fixtures, for what's already landed — a
// detector that starts lying about something already generated means the
// generator or the runtime moved and docs/wrench/app-coverage.json needs a
// look, which is the point. The FALSE/"not generated" cases deliberately use
// synthetic names that can never become real, never a genuine widget/module
// another phase is scheduled to generate (LcdDevice, CardTable, Sheet, …
// were used here before #1306 generated one of them out from under this
// file — see docs/wrench/app-coverage.json's gap list for what's still
// open; this file must never assume any of it stays open).
import { describe, expect, test } from "bun:test";
import { createDetectors } from "./detectors.mjs";

const d = createDetectors();
const NOT_A_REAL_WIDGET = "NotARealWidget_forTestsOnly";
const NOT_A_REAL_CLASS = "NotARealClass_forTestsOnly";
const NOT_A_REAL_MODULE = "sdk/system/not-a-real-module_forTestsOnly.ts";
const NOT_A_REAL_MEMBER = "notARealMember_forTestsOnly";

describe("controls", () => {
  test("a long-generated, ordinary widget is a control", () => {
    expect(d.controls("Button")).toBe(true);
    expect(d.controls("Toolbar", "StatusBar")).toBe(true);
  });

  test("false when any named widget is not a control", () => {
    expect(d.controls("Button", NOT_A_REAL_WIDGET)).toBe(false);
  });

  test("false for a name with no generated form at all", () => {
    expect(d.controls(NOT_A_REAL_WIDGET)).toBe(false);
  });
});

describe("generatedClasses", () => {
  test("true for a class generated as part of a control (its own name)", () => {
    expect(d.generatedClasses("Button")).toBe(true);
  });

  test("false for a class that isn't generated at all", () => {
    expect(d.generatedClasses(NOT_A_REAL_CLASS)).toBe(false);
  });
});

describe("services", () => {
  test("a tagged @wren-service module is generated", () => {
    expect(d.services("sdk/system/audio.ts")).toBe(true);
    expect(d.services("sdk/system/identity.ts")).toBe(true);
  });

  test("false for a module that was never generated", () => {
    expect(d.services(NOT_A_REAL_MODULE)).toBe(false);
  });

  test("requires every named file when given several", () => {
    expect(d.services("sdk/system/audio.ts", NOT_A_REAL_MODULE)).toBe(false);
  });
});

describe("serviceMember", () => {
  test("finds a real member on a generated service", () => {
    expect(d.serviceMember("sdk/system/files.ts", "listVersions")).toBe(true);
  });

  test("false for a member that doesn't exist", () => {
    expect(d.serviceMember("sdk/system/files.ts", NOT_A_REAL_MEMBER)).toBe(false);
  });

  test("throws for a file that was never generated", () => {
    expect(() => d.serviceMember(NOT_A_REAL_MODULE, NOT_A_REAL_MEMBER)).toThrow(/is not generated/);
  });
});

describe("clipboardBeyondText", () => {
  test("true — Clipboard now has image members beyond the original text-only four", () => {
    expect(d.clipboardBeyondText()).toBe(true);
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
    const notAField = "notARealField_forTestsOnly";
    expect(d.registerDynamicAppFields(notAField)).toBe(false);
    expect(d.registerDynamicAppFields("scheme", notAField)).toBe(false);
  });
});

describe("appSpecFields", () => {
  test("the runtime's per-project AppSpec carries document and launch", () => {
    expect(d.appSpecFields("document")).toBe(true);
    expect(d.appSpecFields("launch")).toBe(true);
    expect(d.appSpecFields("closeToTray")).toBe(true);
  });

  test("false for a field AppSpec does not have", () => {
    // Not "wallpaper"/"layer"/etc — those are plausible future AppSpec
    // fields (L6, G5) and would silently start failing this test once real.
    expect(d.appSpecFields("notARealField_forTestsOnly")).toBe(false);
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

  test("false for a fragment nothing under sdk/wren/runtime imports", () => {
    // Not the real L6 argument ("system/wallpaper") — that's exactly the
    // fragment expected to start matching once G5 lands, which would flip
    // this "false" example out from under an unrelated test.
    expect(d.runtimeImports("not-a-real-import-fragment_forTestsOnly")).toBe(false);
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
