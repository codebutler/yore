// The rules of the two reorg gates, on virtual (post-reorg) paths.

import { describe, expect, test } from "bun:test";
import { publicImportViolation } from "./check-public-imports.mjs";
import { layerViolation, tierOf } from "./check-layer-direction.mjs";

describe("public imports", () => {
  /** @param {string} to */
  const v = (to) => publicImportViolation("apps/calc/view.ts", to);
  test("public areas, the app itself, vendor and the Wren tooling are fine", () => {
    for (const to of [
      "sdk/gui/toolkit.ts",
      "sdk/system/files.ts",
      "sdk/system/files/follow.ts",
      "sdk/std/time.ts",
      "sdk/net/yorelink.ts",
      "sdk/lib/geometry/vector.ts",
      "apps/calc/engine.ts",
      "vendor/yjs/yjs.mjs",
      "sdk/wren/index.ts",
      "sdk/wren/runtime/form-model.ts",
      "sdk/wren/language/service.ts",
    ])
      expect(v(to)).toBe(null);
  });
  test("internals, platform, shell, other apps and the rest of sdk/wren are not", () => {
    expect(v("sdk/system/files/internal/user-fs.ts")).toBe("an internal/ module");
    expect(v("sdk/gui/internal/widgets/button.ts")).toBe("an internal/ module");
    expect(v("sdk/platform/storage.ts")).toBe("the private platform layer");
    expect(v("shell/file-manager/folder-view.ts")).toBe("the desktop shell");
    expect(v("apps/mail/store.ts")).toBe("another app's module");
    expect(v("sdk/wren/runtime/program.ts")).toBe("Wren internals");
    expect(v("js/unmapped.ts")).toBe("not a public module");
  });
});

describe("layer direction", () => {
  test("tiers", () => {
    expect(tierOf("sdk/std/signal.ts")).toBe("std");
    expect(tierOf("sdk/system/files/internal/x.ts")).toBe("system");
    expect(tierOf("apps/calc/view.ts")).toBe("apps");
    expect(tierOf("vendor/solid/solid.mjs")).toBe(null);
  });
  test("down the ladder is fine, up is not", () => {
    expect(layerViolation("sdk/system/files.ts", "sdk/gui/toolkit.ts", false)).toBe(null);
    expect(layerViolation("sdk/wren/index.ts", "sdk/system/files.ts", false)).toBe(null);
    expect(layerViolation("sdk/std/signal.ts", "vendor/solid/solid.mjs", false)).toBe(null);
    expect(layerViolation("sdk/std/time.ts", "sdk/gui/toolkit.ts", true)).toBe(
      "sdk/std must not import sdk/gui",
    );
    expect(layerViolation("sdk/gui/menu.ts", "sdk/system/files.ts", true)).toBe(
      "sdk/gui must not import sdk/system",
    );
    expect(layerViolation("sdk/system/apps.ts", "apps/calc/manifest.ts", false)).toBe(
      "sdk/system must not import apps",
    );
    expect(layerViolation("sdk/lib/sh.ts", "shell/main.ts", false)).toBe(
      "sdk/lib must not import shell",
    );
  });
  test("platform may name gui types, not gui code", () => {
    expect(layerViolation("sdk/platform/x.ts", "sdk/gui/toolkit.ts", true)).toBe(null);
    expect(layerViolation("sdk/platform/x.ts", "sdk/gui/toolkit.ts", false)).toContain("type-only");
  });
});
