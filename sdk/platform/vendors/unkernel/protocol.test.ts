import { expect, test } from "bun:test";
import { buildCmdline, parseCmdline, type FromWorker, type ToWorker } from "./protocol.ts";

test("Debian kernel command line", () => {
  const cmdline = buildCmdline({ user: "eric", host: "yore" });
  expect(cmdline).toBe("console=hvc0 rdinit=/init kw.wayland=1 yore.user=eric yore.host=yore");
  expect(parseCmdline(cmdline)).toEqual({ user: "eric", host: "yore" });
});

test("system reset is a boot parameter", () => {
  const cmdline = buildCmdline({ user: "eric", host: "yore", reset: "system" });
  expect(cmdline.endsWith(" yore.reset=system")).toBe(true);
  expect(parseCmdline(cmdline)).toEqual({ user: "eric", host: "yore", reset: "system" });
});

test("parseCmdline handles partial or empty cmdlines", () => {
  expect(parseCmdline("")).toEqual({});
  expect(parseCmdline("console=hvc0 yore.user= yore.reset=other")).toEqual({});
  expect(parseCmdline("yore.user=alice console=hvc0")).toEqual({ user: "alice" });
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

test("9P root cmdline encodes rootfstype=9p, switch_root, dual cache flags, and round-trips", () => {
  const cmdline = buildCmdline({
    user: "eric",
    host: "yore",
    ninepRoot: {
      arch: "aarch64-linux",
      nixStoreAname: "/nix/store/aarch64-linux",
    },
  });
  expect(cmdline).toContain("root=linuxroot");
  expect(cmdline).toContain("rootfstype=9p");
  expect(cmdline).toContain("cache=none");
  expect(cmdline).toContain("yore.switch_root=1");
  expect(cmdline).toContain("cache=loose,ro");
  expect(parseCmdline(cmdline)).toEqual({
    user: "eric",
    host: "yore",
    rootfstype: "9p",
    switchRoot: true,
    arch: "aarch64-linux",
    nixStoreAname: "/nix/store/aarch64-linux",
  });
});
