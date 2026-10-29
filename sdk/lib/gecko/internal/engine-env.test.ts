import { expect, test } from "bun:test";
import { applyGeckoEngineEnvOverrides } from "./engine-env.ts";

test("diagnostic env overrides cannot change the JIT switch in either mode", () => {
  const raw = JSON.stringify({ GECKO_NOWASMJIT: "", GECKO_WJ_DEPTHLIMIT: "100000" });
  const off = { GECKO_NOWASMJIT: "1" };
  const on: Record<string, string> = {};
  expect(applyGeckoEngineEnvOverrides(off, raw)).toBe(true);
  expect(applyGeckoEngineEnvOverrides(on, raw)).toBe(true);
  expect(off).toEqual({ GECKO_NOWASMJIT: "1", GECKO_WJ_DEPTHLIMIT: "100000" });
  expect(on).toEqual({ GECKO_WJ_DEPTHLIMIT: "100000" });
});

test("invalid diagnostic env JSON leaves the engine env untouched", () => {
  const env = { GECKO_CONTENT_CONSOLE: "1" };
  expect(applyGeckoEngineEnvOverrides(env, "{")).toBe(false);
  expect(applyGeckoEngineEnvOverrides(env, '["GECKO_NOWASMJIT"]')).toBe(false);
  expect(env).toEqual({ GECKO_CONTENT_CONSOLE: "1" });
});
