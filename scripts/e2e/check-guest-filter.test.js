import { describe, expect, test } from "bun:test";
import { matchesSome, parseGuestRules, staleProbes } from "./check-guest-filter.mjs";
import { minimatch } from "./lib/minimatch-lite.mjs";

describe("minimatch-lite", () => {
  test("exact and ** globs", () => {
    expect(minimatch("sdk/system/vnet/internal/stack.ts", "sdk/system/vnet/internal/**")).toBe(
      true,
    );
    expect(minimatch("sdk/system/vnet.ts", "sdk/system/yorenet/**")).toBe(false);
    expect(minimatch("package.json", "package.json")).toBe(true);
    expect(minimatch("scripts/e2e/lib/quiet-desktop.mjs", "scripts/e2e/lib/**")).toBe(true);
  });
});

describe("guest paths-filter", () => {
  const rules = parseGuestRules();

  test("has no ! negations (default some predicate treats them as match-all)", () => {
    expect(rules.filter((r) => r.startsWith("!"))).toEqual([]);
  });

  test("lists fabric files, not the whole of sdk/system", () => {
    expect(rules).toContain("sdk/system/yorenet.ts");
    expect(rules).toContain("sdk/system/presence/internal/protocol.ts");
    expect(rules.some((r) => r === "sdk/system/**" || r === "sdk/**")).toBe(false);
  });

  test("every probe path is a real file", () => {
    expect(staleProbes()).toEqual([]);
  });

  test("does not match unrelated / dropped paths", () => {
    for (const p of [
      "blog/2026-08-12-blue-was-a-constant-not-a-choice.md",
      "sdk/platform/renderer/dom/styles/tokens.css",
      "sdk/system/appearance/internal/accent-prefs.ts",
      "shell/tray/yorenet.ts",
      "shell/tray/yorenet-status.ts",
      "sdk/system/neighbors/internal/peer-names.ts",
      "sdk/lib/emulator.ts",
    ]) {
      expect(matchesSome(p, rules), p).toBe(false);
    }
  });

  test("still matches machines / vnet / fabric / keyed seams", () => {
    for (const p of [
      "apps/machines/store.ts",
      "sdk/system/yorenet.ts",
      "sdk/system/vnet/internal/yorenet-tun.ts",
      "sdk/system/neighbors/identity.ts",
      "sdk/system/neighbors/internal/overlay.ts",
      "sdk/system/neighbors/internal/hello.ts",
      "sdk/system/neighbors/internal/lobby.ts",
      "sdk/system/neighbors/internal/protocol.ts",
      "sdk/system/web/internal/proxy.ts",
      "scripts/e2e/machines-guest-services.mjs",
    ]) {
      expect(matchesSome(p, rules), p).toBe(true);
    }
  });

  test("reproduces the old negation footgun", () => {
    const broken = ["js/network/**", "!shell/tray/yorenet.ts", "!shell/tray/yorenet-status.ts"];
    expect(matchesSome("blog/post.md", broken)).toBe(true);
    expect(matchesSome("sdk/platform/renderer/dom/styles/tokens.css", broken)).toBe(true);
  });
});
