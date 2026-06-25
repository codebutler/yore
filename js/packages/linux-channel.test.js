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
  await expect(ensureLinuxImage({ _resolve: resolve })).rejects.toBeInstanceOf(EngineTooOldError);
});
