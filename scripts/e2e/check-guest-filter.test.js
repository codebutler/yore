import { describe, expect, test } from "bun:test";
import { matchesSome, parseGuestRules } from "./check-guest-filter.mjs";
import { minimatch } from "./lib/minimatch-lite.mjs";

describe("minimatch-lite", () => {
  test("exact and ** globs", () => {
    expect(minimatch("js/vnet/index.ts", "js/vnet/**")).toBe(true);
    expect(minimatch("js/vnet/index.ts", "js/network/**")).toBe(false);
    expect(minimatch("package.json", "package.json")).toBe(true);
    expect(minimatch("scripts/e2e/lib/quiet-desktop.mjs", "scripts/e2e/lib/**")).toBe(true);
  });
});

describe("guest paths-filter", () => {
  const rules = parseGuestRules();

  test("has no ! negations (default some predicate treats them as match-all)", () => {
    expect(rules.filter((r) => r.startsWith("!"))).toEqual([]);
  });

  test("lists fabric files, not js/network/**", () => {
    expect(rules).toContain("js/network/index.ts");
    expect(rules).toContain("js/network/presence.ts");
    expect(rules.some((r) => r === "js/network/**" || r.startsWith("js/network/**"))).toBe(false);
  });

  test("does not match unrelated / dropped paths", () => {
    for (const p of [
      "blog/2026-08-12-blue-was-a-constant-not-a-choice.md",
      "css/tokens.css",
      "sdk/system/appearance/internal/accent-prefs.ts",
      "js/network/tray.ts",
      "js/network/status-window.ts",
      "js/net-fs/peer-names.ts",
      "js/wasm-worker/worker-host.ts",
      "js/wasm-canvas.ts",
    ]) {
      expect(matchesSome(p, rules), p).toBe(false);
    }
  });

  test("still matches machines / vnet / fabric / keyed seams", () => {
    for (const p of [
      "js/apps/machines/store.ts",
      "js/network/index.ts",
      "js/vnet/yorenet-tun.ts",
      "js/net-fs/identity.ts",
      "js/net-fs/overlay.ts",
      "js/net-fs/lobby.ts",
      "js/net-fs/protocol.ts",
      "js/net-web/proxy.ts",
      "scripts/e2e/machines-guest-services.mjs",
    ]) {
      expect(matchesSome(p, rules), p).toBe(true);
    }
  });

  test("reproduces the old negation footgun", () => {
    const broken = ["js/network/**", "!js/network/tray.ts", "!js/network/status-window.ts"];
    expect(matchesSome("blog/post.md", broken)).toBe(true);
    expect(matchesSome("css/tokens.css", broken)).toBe(true);
  });
});
