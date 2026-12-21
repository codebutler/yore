import { describe, expect, test } from "bun:test";
import { LINUX_ROOT_PATH } from "../../../system/files/internal/folder-policy.ts";
import {
  LINUX_NINEP_ROOT_FLAG,
  NINEP_NIXSTORE_MOUNT_TAG,
  NINEP_ROOT_MOUNT_TAG,
  archForLinuxEngine,
  buildNinePMountPlan,
  buildNinePRootCmdline,
  engineRootAname,
  engineRootHostPath,
  isNinePRootEnabled,
  nixStoreGuestSubPath,
  nixStoreHostPath,
  parseNinePRootCmdline,
  resetLinuxNinePRoot,
  type LinuxNinePResetVfs,
} from "./ninep-boot-plan.ts";

function createMemoryResetVfs(initial: Record<string, "file" | "folder">): {
  vfs: LinuxNinePResetVfs;
  entries: Map<string, "file" | "folder">;
} {
  const entries = new Map<string, "file" | "folder">(Object.entries(initial));
  const vfs: LinuxNinePResetVfs = {
    stat(path) {
      const type = entries.get(path);
      return Promise.resolve(type ? { type } : null);
    },
    list(path) {
      const prefix = path === "/" ? "/" : `${path}/`;
      const out: Array<{ path: string; name: string; type: string }> = [];
      for (const [p, type] of entries) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        if (!rest || rest.includes("/")) continue;
        out.push({ path: p, name: rest, type });
      }
      return Promise.resolve(out);
    },
    remove(path) {
      entries.delete(path);
      return Promise.resolve();
    },
  };
  return { vfs, entries };
}

describe("9P root boot plan, per-arch layout, cmdline, and reset", () => {
  test("feature flag is enabled by default and opts out only on '0' or 'false'", () => {
    const makeStore = (val: string | null) => ({
      getItem: (key: string) => (key === LINUX_NINEP_ROOT_FLAG ? val : null),
    });
    expect(isNinePRootEnabled(makeStore(null))).toBe(true);
    expect(isNinePRootEnabled(makeStore("1"))).toBe(true);
    expect(isNinePRootEnabled(makeStore("true"))).toBe(true);
    expect(isNinePRootEnabled(makeStore("0"))).toBe(false);
    expect(isNinePRootEnabled(makeStore("false"))).toBe(false);
  });

  test("maps engines to architectures, per-engine root paths, and per-architecture /nix/store paths", () => {
    expect(archForLinuxEngine("debian")).toBe("aarch64-linux");
    expect(archForLinuxEngine("mmu")).toBe("wasm32-linux");
    expect(archForLinuxEngine("nommu")).toBe("wasm32-linux");

    expect(engineRootAname("debian")).toBe("/debian");
    expect(engineRootAname("mmu")).toBe("/mmu");
    expect(engineRootAname("nommu")).toBe("/nommu");
    expect(engineRootHostPath("debian")).toBe(`${LINUX_ROOT_PATH}/debian`);
    expect(engineRootHostPath("mmu")).toBe(`${LINUX_ROOT_PATH}/mmu`);
    expect(engineRootHostPath("nommu")).toBe(`${LINUX_ROOT_PATH}/nommu`);

    expect(nixStoreGuestSubPath()).toBe("/nix/store");
    expect(nixStoreGuestSubPath("aarch64-linux")).toBe("/nix/store/aarch64-linux");
    expect(nixStoreGuestSubPath("wasm32-linux")).toBe("/nix/store/wasm32-linux");
    expect(nixStoreHostPath()).toBe(`${LINUX_ROOT_PATH}/nix/store`);
    expect(nixStoreHostPath("aarch64-linux")).toBe(`${LINUX_ROOT_PATH}/nix/store/aarch64-linux`);
  });

  test("builds dual-mount plan with cache=none per-engine root/home and cache=loose ro /nix/store", () => {
    const debianPlan = buildNinePMountPlan({ engine: "debian" });
    expect(debianPlan.arch).toBe("aarch64-linux");
    expect(debianPlan.hostRootPath).toBe(`${LINUX_ROOT_PATH}/debian`);
    expect(debianPlan.root).toMatchObject({
      tag: NINEP_ROOT_MOUNT_TAG,
      target: "/",
      aname: "/debian",
      cacheMode: "none",
      readOnly: false,
      transport: "vsock",
    });
    expect(debianPlan.root.mountOptions).toContain("cache=none");
    expect(debianPlan.nixStore).toMatchObject({
      tag: NINEP_NIXSTORE_MOUNT_TAG,
      target: "/nix/store",
      aname: "/nix/store/aarch64-linux",
      cacheMode: "loose",
      readOnly: true,
      transport: "vsock",
    });
    expect(debianPlan.nixStore.mountOptions).toContain("cache=loose,ro");
    expect(debianPlan.homeCacheMode).toBe("none");
    expect(debianPlan.virtualMounts.map((m) => m.target)).toEqual([
      "/proc",
      "/sys",
      "/dev",
      "/tmp",
      "/run",
    ]);

    const flatPlan = buildNinePMountPlan({ engine: "mmu", perArchStore: false });
    expect(flatPlan.arch).toBe("wasm32-linux");
    expect(flatPlan.root.transport).toBe("virtio");
    expect(flatPlan.root.msize).toBe(500 * 1024);
    expect(flatPlan.nixStore.aname).toBe("/nix/store");
  });

  test("round-trips rootfstype=9p + switch_root cmdline for nix-wasm and unkernel", () => {
    const nixWasmCmdline = buildNinePRootCmdline({ engine: "mmu" });
    expect(nixWasmCmdline).toContain("maxcpus=1");
    expect(nixWasmCmdline).toContain("root=linuxroot");
    expect(nixWasmCmdline).toContain("rootfstype=9p");
    expect(nixWasmCmdline).toContain("cache=none");
    expect(nixWasmCmdline).toContain("yore.switch_root=1");
    expect(nixWasmCmdline).toContain("cache=loose,ro");

    const parsedNix = parseNinePRootCmdline(nixWasmCmdline);
    expect(parsedNix).toMatchObject({
      root: "linuxroot",
      rootfstype: "9p",
      switchRoot: true,
      arch: "wasm32-linux",
      nixStoreTag: "nixstore",
      nixStoreAname: "/nix/store/wasm32-linux",
    });
    expect(parsedNix.rootflags).toContain("trans=virtio");
    expect(parsedNix.nixStoreFlags).toContain("cache=loose,ro");

    const debianCmdline = buildNinePRootCmdline({
      engine: "debian",
      user: "eric",
      host: "yore",
      reset: "system",
      system: "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-wasm-system",
    });
    const parsedDeb = parseNinePRootCmdline(debianCmdline);
    expect(parsedDeb).toMatchObject({
      root: "linuxroot",
      rootfstype: "9p",
      switchRoot: true,
      arch: "aarch64-linux",
      nixStoreTag: "nixstore",
      nixStoreAname: "/nix/store/aarch64-linux",
      user: "eric",
      host: "yore",
      reset: "system",
      system: "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-wasm-system",
    });
    expect(parsedDeb.rootflags).toContain("trans=vsock");
  });

  test("resetLinuxNinePRoot deletes the entire root folder when deleteHome=true", async () => {
    const { vfs, entries } = createMemoryResetVfs({
      [LINUX_ROOT_PATH]: "folder",
      [`${LINUX_ROOT_PATH}/etc`]: "folder",
      [`${LINUX_ROOT_PATH}/etc/hosts`]: "file",
      [`${LINUX_ROOT_PATH}/nix`]: "folder",
      [`${LINUX_ROOT_PATH}/nix/store`]: "folder",
      [`${LINUX_ROOT_PATH}/home`]: "folder",
      [`${LINUX_ROOT_PATH}/home/eric`]: "folder",
      [`${LINUX_ROOT_PATH}/home/eric/notes.txt`]: "file",
    });

    const result = await resetLinuxNinePRoot(vfs, { deleteHome: true });
    expect(result.preservedHome).toBe(false);
    expect(result.removedEntries).toBe(8);
    expect(entries.size).toBe(0);
  });

  test("resetLinuxNinePRoot preserves home/ subtree when deleteHome=false", async () => {
    const { vfs, entries } = createMemoryResetVfs({
      [LINUX_ROOT_PATH]: "folder",
      [`${LINUX_ROOT_PATH}/etc`]: "folder",
      [`${LINUX_ROOT_PATH}/etc/hosts`]: "file",
      [`${LINUX_ROOT_PATH}/var`]: "folder",
      [`${LINUX_ROOT_PATH}/var/log`]: "file",
      [`${LINUX_ROOT_PATH}/home`]: "folder",
      [`${LINUX_ROOT_PATH}/home/eric`]: "folder",
      [`${LINUX_ROOT_PATH}/home/eric/notes.txt`]: "file",
    });

    const result = await resetLinuxNinePRoot(vfs, { deleteHome: false });
    expect(result.preservedHome).toBe(true);
    expect(result.removedEntries).toBe(4);
    expect([...entries.keys()].sort()).toEqual([
      LINUX_ROOT_PATH,
      `${LINUX_ROOT_PATH}/home`,
      `${LINUX_ROOT_PATH}/home/eric`,
      `${LINUX_ROOT_PATH}/home/eric/notes.txt`,
    ]);
  });

  test("resetLinuxNinePRoot is a clean no-op when the root folder does not exist", async () => {
    const { vfs } = createMemoryResetVfs({});
    expect(await resetLinuxNinePRoot(vfs, { deleteHome: true })).toEqual({
      removedEntries: 0,
      preservedHome: false,
    });
  });
});
