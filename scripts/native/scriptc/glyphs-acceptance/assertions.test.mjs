import { expect, test } from "bun:test";
import { verifyNativeScenario } from "./assertions.mjs";

test("prepared checks with absent checkpoints remain explicitly unexecuted", () => {
  const report = verifyNativeScenario(
    "toolkit",
    {
      initial: {
        schema: 1,
        runtime: "bun-native-reference",
        app: "toolkit",
        inputSource: "synthetic-sdl-decoder",
        roots: [],
        presentedFrames: 0,
      },
    },
    {},
  );
  expect(report.passed).toBe(false);
  expect(report.checks.filter((check) => check.status === "not-executed")).toHaveLength(3);
  expect(report.checks.filter((check) => check.status === "failed")).toHaveLength(0);
});
