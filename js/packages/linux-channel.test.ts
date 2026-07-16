import { test, expect } from "bun:test";
import {
  resolveLinuxChannel,
  ensureLinuxImage,
  EngineTooOldError,
  ImageTooOldError,
} from "./linux-channel.ts";
import { ENGINE_ABI } from "../../vendor/linux-wasm/runtime/abi.js";

const LATEST = {
  version: 2,
  image: { url: "https://h/packages/linux/2/linux.iso", bytes: 123, sha256: "ab" },
  nixCacheBaseUrl: "https://h/packages/linux/2/nix-cache",
  minEngine: 1,
};

function jsonResp(obj: { version: number; image: { url: string; bytes: number; sha256: string; }; nixCacheBaseUrl: string; minEngine: number; }) {
  return { ok: true, json: async () => obj };
}

test("resolveLinuxChannel (online) builds a disc entry from latest.json", async () => {
  const fetchImpl = (
    /** @type {unknown} */ (async () => jsonResp(LATEST)) as typeof fetch);
  const r = await resolveLinuxChannel({ fetchImpl, stat: async () => null });
  expect(r.offline).toBe(false);
  expect(r.entry.pkgId).toBe("linux");
  expect(r.entry.isoName).toBe("linux.iso");
  expect(r.entry.url).toBe(LATEST.image.url);
  expect(r.entry.version).toBe(2);
  expect(r.entry.sha256).toBe("ab");
  expect(r.minEngine).toBe(1);
  expect(r.nixCacheBaseUrl).toBe(LATEST.nixCacheBaseUrl);
});

test("resolveLinuxChannel (offline) falls back to the installed version", async () => {
  const fetchImpl = (
    /** @type {unknown} */ (
      async () => {
        throw new Error("offline");
      }
    ) as typeof fetch);
  const stat = (
    async (p: string) => (p.endsWith("linux.iso") ? { id: "x", pkgVersion: 7, size: 999 } : null) as (p:string)=>Promise<any>);
  const r = await resolveLinuxChannel({ fetchImpl, stat });
  expect(r.offline).toBe(true);
  expect(r.entry.version).toBe(7);
});

test("resolveLinuxChannel (offline, nothing installed) rethrows", async () => {
  const fetchImpl = (
    /** @type {unknown} */ (
      async () => {
        throw new Error("offline");
      }
    ) as typeof fetch);
  await expect(resolveLinuxChannel({ fetchImpl, stat: async () => null })).rejects.toThrow(
    "offline",
  );
});

// vfs is loaded before resolve() is called, so inject a minimal fake to avoid
// triggering the real vfs's browser imports in this headless test env.
const minimalVfs = () => ({
  stat: async () => null,
  readBlob: async () => new Blob([]),
  write: async () => {},
});
const resolveWith =
  (minEngine: number, offline = false) =>
  /** @type {typeof resolveLinuxChannel} */ /** @type {unknown} */
  async () => ({
    entry: { pkgId: "linux", isoName: "linux.iso", version: 9 },
    minEngine,
    nixCacheBaseUrl: "https://h/nc",
    offline,
  });

test("ensureLinuxImage throws EngineTooOldError when image ABI > ENGINE_ABI (pc behind)", async () => {
  await expect(
    ensureLinuxImage({ _resolve: resolveWith(ENGINE_ABI + 1), vfs: minimalVfs() }),
  ).rejects.toBeInstanceOf(EngineTooOldError);
});

test("ensureLinuxImage throws ImageTooOldError when image ABI < ENGINE_ABI (image behind)", async () => {
  // The pr-426 scenario: a newer engine paired with the old published image.
  await expect(
    ensureLinuxImage({ _resolve: resolveWith(ENGINE_ABI - 1), vfs: minimalVfs() }),
  ).rejects.toBeInstanceOf(ImageTooOldError);
});

test("ensureLinuxImage: exact ABI match boots and persists the image ABI to the sidecar", async () => {
  /** @type {Record<string, any>} */
  const written: Record<string, any> = {};
  const fakeVfs = {
    // Existing install whose pkgVersion matches entry.version (9) → installCore
    // takes the instant-remount path (no download), so no fetch is needed.
    stat: (
      async (p: string) => {
        if (p.endsWith("linux.iso")) return { id: "x", pkgVersion: 9, size: 10 };
        if (p === "/Home/Library/Discs" || p === "/Home" || p === "/Home/Library") return {};
        if (p.endsWith("linux.channel.json")) return { id: "sc" };
        return null;
      } as (p:string)=>Promise<any>),
    readBlob: async () => new Blob([new Uint8Array([1, 2, 3])]),
    write: (
      async (p: string | number, rec: any) => {
        written[p] = rec;
      } as (p:string,rec:any)=>Promise<void>),
    mkdir: async () => {},
  };
  const result = await ensureLinuxImage({
    _resolve: resolveWith(ENGINE_ABI),
    vfs: fakeVfs,
    fetchImpl: (
      /** @type {unknown} */ (
        async () => {
          throw new Error("no fetch expected on instant-remount");
        }
      ) as typeof fetch),
    mountIso: async () => "/Discs/Linux System",
    ejectBySourceId: () => false,
    verify: async () => true,
    installer: {
      installerUI: () => ({
        begin: async () => ({ signal: new AbortController().signal }),
        progress: () => {},
        finish: async () => {},
        fail: async () => "cancel",
        confirmUpdate: async () => "keep",
        close: () => {},
      }),
    },
  });
  expect(typeof result.squashfs.byteLength).toBe("number");
  // The sidecar records the image's ABI so an offline reboot can re-check it.
  const sidecar = JSON.parse(await written["/Home/Library/Discs/linux.channel.json"].blob.text());
  expect(sidecar.minEngine).toBe(ENGINE_ABI);
});

// Regression test: offline boot via ensureLinuxImage (not _resolve bypass).
// The critical bug was that deps.stat was undefined for production calls,
// so resolveLinuxChannel's offline branch always rethrew the network error.
// This test FAILS against the buggy code (deps.stat=undefined path) and
// PASSES after the fix (vfs loaded first, vfs.stat passed to resolve).
test("ensureLinuxImage (offline, iso installed) boots without hitting fetch", async () => {
  const INSTALLED = { id: "x", pkgVersion: 3, size: 10 };

  const fakeVfs = {
    stat: /** @type {(p:string)=>Promise<any>} */ (
      async (p: string) => {
        // Return the installed record for the .iso; return truthy for parent dirs
        // so mkdirp's stat checks skip mkdir calls.
        if (p.endsWith("linux.iso")) return INSTALLED;
        if (p === "/Home/Library/Discs" || p === "/Home" || p === "/Home/Library") return {};
        if (p === "/Home/Library/Discs/linux.channel.json") return { id: "sc" };
        return null;
      }
    ),
    readBlob: (
      async (p: string) => {
        if (p.endsWith("linux.channel.json")) {
          return new Blob([JSON.stringify({ nixCacheBaseUrl: "https://h/nc" })], {
            type: "application/json",
          });
        }
        // All three guest members: vmlinux.wasm, initramfs.cpio.gz, base.squashfs
        return new Blob([new Uint8Array([1, 2, 3])]);
      } as (p:string)=>Promise<Blob>),
    write: async () => {},
  };

  const fakeFetch = (
    /** @type {unknown} */ (
      async () => {
        throw new Error("offline");
      }
    ) as typeof fetch);

  // installCore instant-remount path (existing.pkgVersion === entry.version):
  // calls mountIso(existing, {base}) immediately — no ui.begin/progress/finish.
  const fakeMountIso = async () => "/Discs/Linux System";
  const fakeEject = () => false;
  const fakeVerify = async () => true;
  const fakeInstaller = {
    installerUI: () => ({
      begin: async () => ({ signal: new AbortController().signal }),
      progress: () => {},
      finish: async () => {},
      fail: async () => "cancel",
      confirmUpdate: async () => "keep",
      close: () => {},
    }),
  };

  const result = await ensureLinuxImage({
    vfs: fakeVfs,
    fetchImpl: fakeFetch,
    mountIso: fakeMountIso,
    ejectBySourceId: fakeEject,
    verify: fakeVerify,
    installer: fakeInstaller,
  });

  expect(typeof result.squashfs.byteLength).toBe("number");
  expect(result.nixCacheBaseUrl).toBe("https://h/nc");
});

// checkImageAbi — the shared exact-match guard (#401): the boot path and the
// registry row's install-time preflight both go through it.
test("checkImageAbi: exact match passes, mismatches throw in the naming direction", async () => {
  const { checkImageAbi } = await import("./linux-channel.ts");
  expect(() => checkImageAbi(ENGINE_ABI)).not.toThrow();
  expect(() => checkImageAbi(ENGINE_ABI + 1)).toThrow(EngineTooOldError);
  expect(() => checkImageAbi(ENGINE_ABI - 1)).toThrow(ImageTooOldError);
});

test("the linux registry row's preflight runs the ABI guard on entry.minEngine (#401)", async () => {
  const { getPackage } = await import("./registry.ts");
  const row = getPackage("linux");
  // No minEngine (offline resolve) → best-effort skip.
  await expect(row.preflight({ ...row })).resolves.toBeUndefined();
  // Matching ABI → passes; mismatch → the guard's error surfaces pre-download.
  await expect(row.preflight({ ...row, minEngine: ENGINE_ABI })).resolves.toBeUndefined();
  await expect(row.preflight({ ...row, minEngine: ENGINE_ABI + 1 })).rejects.toBeInstanceOf(
    EngineTooOldError,
  );
  await expect(row.preflight({ ...row, minEngine: ENGINE_ABI - 1 })).rejects.toBeInstanceOf(
    ImageTooOldError,
  );
});
