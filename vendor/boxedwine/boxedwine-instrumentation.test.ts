import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const artifact = (name: string) => new URL(name, import.meta.url);

test("BoxedWine artifacts retain bounded launch diagnostics", () => {
  const glue = readFileSync(artifact("boxedwine.js"), "utf8");
  expect(glue).toContain('Module["HEAPU8"]=HEAPU8');
  expect(glue).toContain("Module.yoreJitBatching={");

  const wasm = readFileSync(artifact("boxedwine.wasm"));
  expect(wasm.includes("[YORE PROC] start pid=%u ppid=%u exe=%s")).toBe(true);
  expect(wasm.includes("[YORE PROC] exec pid=%u ppid=%u exe=%s")).toBe(true);
  expect(wasm.includes("[YORE PROC] exit pid=%u code=%u")).toBe(true);
  expect(wasm.includes("[YORE SYSCALL] slow pid=%u")).toBe(true);
  expect(wasm.includes("[YORE CPU] pid=%u tid=%u exe=%s")).toBe(true);
  expect(wasm.includes("[YORE SYSCALLS] hotPid=%u hotTotal=%u")).toBe(true);
});

test("BoxedWine FS republish keeps the guest driver paired with the emulator ABI", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/boxedwine-fs-disc.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toContain("unzip -q disc.iso home/username/.wine/user.reg -d inject");
  expect(workflow).toContain('"Graphics"="yore"');
  expect(workflow).toContain('zip -dq disc.iso "$legacy"');
  expect(workflow).toContain("legacy winepc driver remains in wineyore image");
});

test("Yore only enables persistent JIT mode for an explicit cache path", () => {
  const boot = readFileSync(artifact("yore-boot.js"), "utf8");
  expect(boot).toContain("if (boot.jitPersistence !== true) return;");
  expect(boot).toContain('Module["_wasm_jit_set_persistence_active"]()');
});
