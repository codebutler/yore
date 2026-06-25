import { test, expect } from "bun:test";
import { resolveLinuxChannel, ensureLinuxImage, EngineTooOldError } from "./linux-channel.js";

const LATEST = {
  version: 2,
  image: { url: "https://h/packages/linux/2/linux.iso", bytes: 123, sha256: "ab" },
  nixCacheBaseUrl: "https://h/packages/linux/2/nix-cache",
  minEngine: 1,
};

function jsonResp(obj) {
  return { ok: true, json: async () => obj };
}

test("resolveLinuxChannel (online) builds a disc entry from latest.json", async () => {
  const fetchImpl = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (async () => jsonResp(LATEST))
  );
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
  const fetchImpl = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (
      async () => {
        throw new Error("offline");
      }
    )
  );
  const stat = /** @type {(p:string)=>Promise<any>} */ (
    async (p) => (p.endsWith("linux.iso") ? { id: "x", pkgVersion: 7, size: 999 } : null)
  );
  const r = await resolveLinuxChannel({ fetchImpl, stat });
  expect(r.offline).toBe(true);
  expect(r.entry.version).toBe(7);
});

test("resolveLinuxChannel (offline, nothing installed) rethrows", async () => {
  const fetchImpl = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (
      async () => {
        throw new Error("offline");
      }
    )
  );
  await expect(resolveLinuxChannel({ fetchImpl, stat: async () => null })).rejects.toThrow(
    "offline",
  );
});

test("ensureLinuxImage throws EngineTooOldError when minEngine > ENGINE_ABI", async () => {
  const resolve = /** @type {typeof resolveLinuxChannel} */ (
    /** @type {unknown} */ (
      async () => ({
        entry: { pkgId: "linux", isoName: "linux.iso", version: 9 },
        minEngine: 99999,
        nixCacheBaseUrl: "https://h/nc",
        offline: false,
      })
    )
  );
  // vfs is now loaded before resolve() is called, so inject a minimal fake to
  // avoid triggering the real vfs's browser imports in this headless test env.
  const fakeVfs = {
    stat: async () => null,
    readBlob: async () => new Blob([]),
    write: async () => {},
  };
  await expect(ensureLinuxImage({ _resolve: resolve, vfs: fakeVfs })).rejects.toBeInstanceOf(
    EngineTooOldError,
  );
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
      async (p) => {
        // Return the installed record for the .iso; return truthy for parent dirs
        // so mkdirp's stat checks skip mkdir calls.
        if (p.endsWith("linux.iso")) return INSTALLED;
        if (p === "/Home/Library/Discs" || p === "/Home" || p === "/Home/Library") return {};
        if (p === "/Home/Library/Discs/linux.channel.json") return { id: "sc" };
        return null;
      }
    ),
    readBlob: /** @type {(p:string)=>Promise<Blob>} */ (
      async (p) => {
        if (p.endsWith("linux.channel.json")) {
          return new Blob([JSON.stringify({ nixCacheBaseUrl: "https://h/nc" })], {
            type: "application/json",
          });
        }
        // All three guest members: vmlinux.wasm, initramfs.cpio.gz, base.squashfs
        return new Blob([new Uint8Array([1, 2, 3])]);
      }
    ),
    write: async () => {},
  };

  const fakeFetch = /** @type {typeof fetch} */ (
    /** @type {unknown} */ (
      async () => {
        throw new Error("offline");
      }
    )
  );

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
