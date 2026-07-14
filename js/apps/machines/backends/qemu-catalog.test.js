import { describe, expect, test } from "bun:test";
import { QEMU_PROFILES, QEMU_VENDOR_FILES } from "./qemu-catalog.js";

describe("qemu-catalog", () => {
  test("profiles conform to the Profile shape", () => {
    expect(QEMU_PROFILES.length).toBeGreaterThan(0);
    for (const p of QEMU_PROFILES) {
      expect(typeof p.id).toBe("string");
      expect(typeof p.name).toBe("string");
      expect(typeof p.description).toBe("string");
      expect(p.icon).toMatch(/^px-/);
      expect(typeof p.config).toBe("object");
    }
  });

  test("every file a profile reads is a vendored asset", () => {
    // The catalog's engineFiles + pack lists must stay within the vendored
    // layout (vendor/qemu/) — a file named here but not shipped by
    // vendor/qemu/build.sh would 404 at boot.
    for (const p of QEMU_PROFILES) {
      const c = p.config;
      for (const name of [...c.engineFiles, ...c.pack]) {
        expect(QEMU_VENDOR_FILES, `${p.id} references ${name}`).toContain(name);
      }
      expect(c.engineFiles).toContain(c.engineJs);
    }
  });

  test("argv template leaves -m and -incoming to the backend", () => {
    for (const p of QEMU_PROFILES) {
      expect(p.config.args).not.toContain("-m");
      expect(p.config.args).not.toContain("-incoming");
      expect(p.config.args).toContain("-display");
      expect(p.config.args[p.config.args.indexOf("-display") + 1]).toBe("wasm");
    }
  });
});
