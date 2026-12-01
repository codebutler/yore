import { expect, test } from "bun:test";
import { buildCmdline, type FromWorker, type ToWorker } from "./protocol.ts";

test("Debian kernel command line", () => {
  expect(buildCmdline({ user: "eric", host: "yore" })).toBe(
    "console=hvc0 rdinit=/init kw.wayland=1 yore.user=eric yore.host=yore",
  );
});

test("system reset is a boot parameter", () => {
  expect(
    buildCmdline({ user: "eric", host: "yore", reset: "system" }).endsWith(" yore.reset=system"),
  ).toBe(true);
});

test("boot options survive structured clone", () => {
  const boot: ToWorker = {
    t: "boot",
    imageUrl: "/debian.erofs",
    imageBytes: 77791232,
    imageSha256: "abc",
    dataDisk: { name: "changes", backend: "opfs" },
    cmdline: buildCmdline({ user: "eric", host: "yore" }),
    memoryMiB: 1024,
  };
  expect(structuredClone(boot)).toEqual(boot);
});

test("worker errors keep their operation across structured clone", () => {
  const error: FromWorker = { t: "error", message: "Changes disk sync timed out", op: "sync" };
  expect(structuredClone(error)).toEqual(error);
});
