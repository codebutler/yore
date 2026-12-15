import { fixturePromise } from "../../../std/testing/promise.ts";
import { beforeAll, afterAll, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import {
  MIN_SUPPORTED_IMAGE_ABI,
  NINEP_ROOT_MIN_ENGINE_ABI,
  checkImageAbi,
  isSupportedImageAbi,
  resolveLinuxChannel,
  ensureLinuxImage,
  EngineTooOldError,
  ImageTooOldError,
} from "./linux-channel.ts";
import { getPackage } from "./registry.ts";
import { ENGINE_ABI } from "../../../../vendor/linux-wasm/runtime/abi.js";
import { bindVfsFolders } from "../../testing/internal/folders.ts";

// Services here ask the bound filesystem for their folders.
let releaseFolders: () => void = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

const LATEST = {
  version: 2,
  image: { url: "https://h/packages/linux/2/linux.iso", bytes: 123, sha256: "ab" },
  nixCacheBaseUrl: "https://h/packages/linux/2/nix-cache",
  minEngine: 1,
};

const DUAL_LATEST = {
  schemaVersion: 2,
  defaultVariant: "mmu",
  ...LATEST,
  variants: {
    mmu: LATEST,
    nommu: {
      version: "nommu-v3",
      image: {
        url: "https://h/packages/linux/nommu-v3/linux.iso",
        bytes: 456,
        sha256: "cd",
      },
      nixCacheBaseUrl: LATEST.nixCacheBaseUrl,
      minEngine: 1,
    },
  },
};

const INSTALLED_LATEST = {
  ...DUAL_LATEST,
  schemaVersion: 3,
  installedVariants: {
    mmu: {
      ...LATEST,
      version: "installed-mmu",
      image: { url: "https://h/installed/mmu.iso", bytes: 321, sha256: "ef" },
    },
    nommu: {
      ...DUAL_LATEST.variants.nommu,
      version: "installed-nommu",
      image: { url: "https://h/installed/nommu.iso", bytes: 654, sha256: "01" },
    },
  },
};

function legacyImageMember(path: string, minEngine = ENGINE_ABI) {
  if (path.endsWith("manifest.json")) {
    return new Blob([JSON.stringify({ version: 1, minEngine })]);
  }
  return new Blob([new Uint8Array([1, 2, 3])]);
}

test("production Linux installs use the off-thread Blob verifier and OPFS disc staging", () => {
  const source = readFileSync(new URL("./linux-channel.ts", import.meta.url), "utf8");
  expect(source).toContain('(await import("./verify.ts")).verifyBlob');
  expect(source).not.toContain('(await import("./verify.ts")).verifyBytes');
  expect(source).toContain('(await import("./file-store.ts")).packageFileStore()');
  expect(source).toContain("stageDisc");
  expect(source).toContain("adoptDisc");
});

test("ensureLinuxImage forwards stageDisc and adoptDisc to installCore", async () => {
  let stagedPkg = "";
  let adoptedPath = "";
  const fakeVfs = {
    stat: () => fixturePromise(() => null),
    readBlob: (p: string) => fixturePromise(() => legacyImageMember(p)),
    write: () => fixturePromise(() => ({ id: "fallback", path: "" })),
    mkdir: async () => {},
  };
  await ensureLinuxImage({
    mode: "nommu",
    _resolve: () =>
      fixturePromise(() => ({
        entry: {
          pkgId: "linux-installed-nommu",
          title: "Linux System (NOMMU)",
          isoName: "linux-installed-nommu.iso",
          url: "https://h/installed/nommu.iso",
          bytes: 128,
          sha256: "ab",
          version: "v1",
          volumeName: "Linux System",
        },
        minEngine: ENGINE_ABI,
        nixCacheBaseUrl: "https://h/nc",
        offline: false,
      })),
    vfs: fakeVfs,
    stageDisc: async (download, _signal, _progress, publish) => {
      stagedPkg = download.pkgId;
      return publish(new Blob([new Uint8Array(128)]), {
        handle: {} as FileSystemFileHandle,
        attempt: "attempt-1",
      });
    },
    adoptDisc: (path) => {
      adoptedPath = path;
      return fixturePromise(() => ({
        id: "adopted-1",
        path,
        pkgVersion: "v1",
        size: 128,
        sha256: "ab",
      }));
    },
    mountIso: () => fixturePromise(() => "/Discs/Linux System"),
    ejectBySourceId: () => false,
    verify: () => fixturePromise(() => true),
    installer: {
      installerUI: () => ({
        begin: () => fixturePromise(() => ({ signal: new AbortController().signal })),
        progress: () => {},
        finish: async () => {},
        fail: () => fixturePromise(() => "cancel"),
        chooseComponents: () => fixturePromise(() => ["linux-installed-nommu"]),
      }),
    },
  });
  expect(stagedPkg).toBe("linux-installed-nommu");
  expect(adoptedPath).toBe("/Home/Library/packages/Discs/linux-installed-nommu.iso");
});

test("removing Linux also drops every preseeded image and sidecar", () => {
  const removeAlso = getPackage("linux").removeAlso;
  expect(removeAlso).toContain("linux-installed.iso");
  expect(removeAlso).toContain("linux-installed.channel.json");
  expect(removeAlso).toContain("linux-installed-nommu.iso");
  expect(removeAlso).toContain("linux-installed-nommu.channel.json");
});

function jsonResp(obj: unknown) {
  return { ok: true, json: () => fixturePromise(() => obj) };
}

test("resolveLinuxChannel (online) builds a disc entry from latest.json", async () => {
  const fetchImpl = /** @type {unknown} */ (
    () => fixturePromise(() => jsonResp(LATEST))
  ) as typeof fetch;
  const r = await resolveLinuxChannel({ fetchImpl, stat: () => fixturePromise(() => null) });
  expect(r.offline).toBe(false);
  expect(r.entry.pkgId).toBe("linux");
  expect(r.entry.isoName).toBe("linux.iso");
  expect(r.entry.url).toBe(LATEST.image.url);
  expect(r.entry.version).toBe(2);
  expect(r.entry.sha256).toBe("ab");
  expect(r.minEngine).toBe(1);
  expect(r.nixCacheBaseUrl).toBe(LATEST.nixCacheBaseUrl);
});

test("resolveLinuxChannel selects the NOMMU variant and its independent install path", async () => {
  const fetchImpl = /** @type {unknown} */ (
    () => fixturePromise(() => jsonResp(DUAL_LATEST))
  ) as typeof fetch;
  const r = await resolveLinuxChannel({
    mode: "nommu",
    fetchImpl,
    stat: () => fixturePromise(() => null),
  });
  expect(r.offline).toBe(false);
  expect(r.entry.pkgId).toBe("linux-nommu");
  expect(r.entry.isoName).toBe("linux-nommu.iso");
  expect(r.entry.url).toBe(DUAL_LATEST.variants.nommu.image.url);
  expect(r.entry.version).toBe("nommu-v3");
  expect(r.entry.sha256).toBe("cd");
});

test("resolveLinuxChannel prefers the preseeded image without hiding legacy variants", async () => {
  const fetchImpl = /** @type {unknown} */ (
    () => fixturePromise(() => jsonResp(INSTALLED_LATEST))
  ) as typeof fetch;
  const r = await resolveLinuxChannel({
    mode: "nommu",
    fetchImpl,
    stat: () => fixturePromise(() => null),
  });
  expect(r.entry.pkgId).toBe("linux-installed-nommu");
  expect(r.entry.isoName).toBe("linux-installed-nommu.iso");
  expect(r.entry.version).toBe("installed-nommu");
  expect(r.entry.url).toBe(INSTALLED_LATEST.installedVariants.nommu.image.url);
});

test("resolveLinuxChannel keeps legacy pointers usable for MMU but rejects absent NOMMU", async () => {
  const fetchImpl = /** @type {unknown} */ (
    () => fixturePromise(() => jsonResp(LATEST))
  ) as typeof fetch;
  {
    const error = await resolveLinuxChannel({
      mode: "nommu",
      fetchImpl,
      stat: () => fixturePromise(() => null),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    if (error instanceof Error) expect(error.message).toContain("has not been published");
  }
  const mmu = await resolveLinuxChannel({
    mode: "mmu",
    fetchImpl,
    stat: () => fixturePromise(() => null),
  });
  expect(mmu.entry.isoName).toBe("linux.iso");
});

test("resolveLinuxChannel (offline) falls back to the installed version", async () => {
  const fetchImpl =
    /** @type {unknown} */ (
      () => {
        return fixturePromise(() => {
          throw new Error("offline");
        });
      }
    ) as typeof fetch;
  const stat = (p: string) =>
    fixturePromise(() => (p.endsWith("linux.iso") ? { id: "x", pkgVersion: 7, size: 999 } : null));
  const r = await resolveLinuxChannel({ fetchImpl, stat });
  expect(r.offline).toBe(true);
  expect(r.entry.version).toBe(7);
});

test("resolveLinuxChannel (offline) checks only the selected mode's installed image", async () => {
  const fetchImpl = /** @type {unknown} */ (
    () => {
      return fixturePromise(() => {
        throw new Error("offline");
      });
    }
  ) as typeof fetch;
  const seen: string[] = [];
  const stat = (p: string) => {
    return fixturePromise(() => {
      seen.push(p);
      return p.endsWith("linux-nommu.iso") ? { id: "n", pkgVersion: "nv", size: 777 } : null;
    });
  };
  const r = await resolveLinuxChannel({ mode: "nommu", fetchImpl, stat });
  expect(r.entry.isoName).toBe("linux-nommu.iso");
  expect(r.entry.version).toBe("nv");
  expect(seen).toEqual([
    "/Home/Library/packages/Discs/linux-installed-nommu.iso",
    "/Home/Library/packages/Discs/linux-nommu.iso",
  ]);
});

test("resolveLinuxChannel (offline, nothing installed) rethrows", async () => {
  const fetchImpl =
    /** @type {unknown} */ (
      () => {
        return fixturePromise(() => {
          throw new Error("offline");
        });
      }
    ) as typeof fetch;
  {
    const error = await resolveLinuxChannel({
      fetchImpl,
      stat: () => fixturePromise(() => null),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    if (error instanceof Error) expect(error.message).toContain("offline");
  }
});

// vfs is loaded before resolve() is called, so inject a minimal fake to avoid
// triggering the real vfs's browser imports in this headless test env.
const minimalVfs = () => ({
  stat: () => fixturePromise(() => null),
  readBlob: () => fixturePromise(() => new Blob([])),
  write: async () => {},
});
const resolveWith =
  (minEngine: number, offline = false) =>
  /** @type {typeof resolveLinuxChannel} */ /** @type {unknown} */
  () =>
    fixturePromise(() => ({
      entry: { pkgId: "linux", isoName: "linux.iso", version: 9 },
      minEngine,
      nixCacheBaseUrl: "https://h/nc",
      offline,
    }));

test("ensureLinuxImage throws EngineTooOldError when image ABI > ENGINE_ABI (YoreOS behind)", async () => {
  {
    const error = await ensureLinuxImage({
      _resolve: resolveWith(ENGINE_ABI + 1),
      vfs: minimalVfs(),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(EngineTooOldError);
  }
});

test("ensureLinuxImage throws ImageTooOldError when image ABI < MIN_SUPPORTED_IMAGE_ABI (image behind)", async () => {
  // An image older than the supported backward-compat floor (ABI 13 on engine ABI 15).
  {
    const error = await ensureLinuxImage({
      _resolve: resolveWith(MIN_SUPPORTED_IMAGE_ABI - 1),
      vfs: minimalVfs(),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ImageTooOldError);
  }
});

test("ensureLinuxImage accepts ABI 14 for standard boot and rejects it when 9P root requires ABI 15", async () => {
  const written: Partial<Record<string, { type: string; blob: Blob }>> = {};
  const fakeVfs = {
    stat: (p: string) => {
      return fixturePromise(() => {
        if (p.endsWith("linux.iso")) return { id: "x", pkgVersion: 9, size: 10 };
        if (
          p === "/Home/Library/packages/Discs" ||
          p === "/Home" ||
          p === "/Home/Library" ||
          p === "/Home/Library/packages"
        )
          return {};
        if (p.endsWith("linux.channel.json")) return { id: "sc" };
        return null;
      });
    },
    readBlob: (p: string) => fixturePromise(() => legacyImageMember(p, MIN_SUPPORTED_IMAGE_ABI)),
    write: (p: string, rec: { type: string; blob: Blob }) => {
      return fixturePromise(() => {
        written[p] = rec;
      });
    },
    mkdir: async () => {},
  };
  const fakeInstaller = {
    installerUI: () => ({
      begin: () => fixturePromise(() => ({ signal: new AbortController().signal })),
      progress: () => {},
      finish: async () => {},
      fail: () => fixturePromise(() => "cancel"),
      confirmUpdate: () => fixturePromise(() => "keep"),
      close: () => {},
    }),
  };

  // Standard (non-9P-root) boot accepts ABI 14 and records its actual ABI.
  const result = await ensureLinuxImage({
    _resolve: resolveWith(MIN_SUPPORTED_IMAGE_ABI),
    vfs: fakeVfs,
    mountIso: () => fixturePromise(() => "/Discs/Linux System"),
    ejectBySourceId: () => false,
    verify: () => fixturePromise(() => true),
    installer: fakeInstaller,
  });
  expect(result.imageAbi).toBe(MIN_SUPPORTED_IMAGE_ABI);
  const sidecar = written["/Home/Library/packages/Discs/linux.channel.json"];
  if (sidecar === undefined) throw new Error("Linux ABI sidecar was not written");
  expect(JSON.parse(await sidecar.blob.text())).toMatchObject({
    minEngine: MIN_SUPPORTED_IMAGE_ABI,
  });

  // Opt-in 9P root requires ABI 15 and rejects ABI 14 before download.
  const ninepError = await ensureLinuxImage({
    minAbi: NINEP_ROOT_MIN_ENGINE_ABI,
    _resolve: resolveWith(MIN_SUPPORTED_IMAGE_ABI),
    vfs: minimalVfs(),
  }).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(ninepError).toBeInstanceOf(ImageTooOldError);
});

test("ensureLinuxImage: exact ABI match boots and persists the image ABI to the sidecar", async () => {
  const written: Partial<Record<string, { type: string; blob: Blob }>> = {};
  const fakeVfs = {
    // Existing install whose pkgVersion matches entry.version (9) → installCore
    // takes the instant-remount path (no download), so no fetch is needed.
    stat: (p: string) => {
      return fixturePromise(() => {
        if (p.endsWith("linux.iso")) return { id: "x", pkgVersion: 9, size: 10 };
        if (
          p === "/Home/Library/packages/Discs" ||
          p === "/Home" ||
          p === "/Home/Library" ||
          p === "/Home/Library/packages"
        )
          return {};
        if (p.endsWith("linux.channel.json")) return { id: "sc" };
        return null;
      });
    },
    readBlob: (p: string) => fixturePromise(() => legacyImageMember(p)),
    write: (p: string, rec: { type: string; blob: Blob }) => {
      return fixturePromise(() => {
        written[p] = rec;
      });
    },
    mkdir: async () => {},
  };
  const result = await ensureLinuxImage({
    _resolve: resolveWith(ENGINE_ABI),
    vfs: fakeVfs,
    fetchImpl:
      /** @type {unknown} */ (
        () => {
          return fixturePromise(() => {
            throw new Error("no fetch expected on instant-remount");
          });
        }
      ) as typeof fetch,
    mountIso: () => fixturePromise(() => "/Discs/Linux System"),
    ejectBySourceId: () => false,
    verify: () => fixturePromise(() => true),
    installer: {
      installerUI: () => ({
        begin: () => fixturePromise(() => ({ signal: new AbortController().signal })),
        progress: () => {},
        finish: async () => {},
        fail: () => fixturePromise(() => "cancel"),
        confirmUpdate: () => fixturePromise(() => "keep"),
        close: () => {},
      }),
    },
  });
  expect(typeof result.squashfs?.byteLength).toBe("number");
  // The sidecar records the image's ABI so an offline reboot can re-check it.
  const sidecar = written["/Home/Library/packages/Discs/linux.channel.json"];
  if (sidecar === undefined) throw new Error("Linux ABI sidecar was not written");
  expect(JSON.parse(await sidecar.blob.text())).toMatchObject({ minEngine: ENGINE_ABI });
});

test("ensureLinuxImage persists NOMMU metadata beside the NOMMU image", async () => {
  const written: Record<string, { blob: Blob }> = {};
  const fakeVfs = {
    stat: (p: string) => {
      return fixturePromise(() => {
        if (p.endsWith("linux-nommu.iso")) return { id: "n", pkgVersion: 9, size: 10 };
        return {};
      });
    },
    readBlob: (p: string) => fixturePromise(() => legacyImageMember(p)),
    write: (p: string, rec: { blob: Blob }) => {
      return fixturePromise(() => {
        written[p] = rec;
        return {};
      });
    },
    mkdir: async () => {},
  };
  await ensureLinuxImage({
    mode: "nommu",
    _resolve: (opts) => {
      return fixturePromise(() => {
        expect(opts.mode).toBe("nommu");
        return {
          entry: { pkgId: "linux-nommu", isoName: "linux-nommu.iso", version: 9 },
          minEngine: ENGINE_ABI,
          nixCacheBaseUrl: "https://h/nc",
          offline: false,
        };
      });
    },
    vfs: fakeVfs,
    mountIso: () => fixturePromise(() => "/Discs/Linux System"),
    ejectBySourceId: () => false,
    verify: () => fixturePromise(() => true),
    installer: {
      installerUI: () => ({
        begin: () => fixturePromise(() => ({ signal: new AbortController().signal })),
        progress: () => {},
        finish: async () => {},
        fail: () => fixturePromise(() => "cancel"),
        chooseComponents: () => fixturePromise(() => ["linux"]),
      }),
    },
  });
  expect(written["/Home/Library/packages/Discs/linux-nommu.channel.json"]).toBeDefined();
  expect(written["/Home/Library/packages/Discs/linux.channel.json"]).toBeUndefined();
});

test("ensureLinuxImage resolves an installed journal's exact pinned preseeded baseline", async () => {
  const pinnedSource = {
    id: "installed-nommu",
    pkgId: "linux-installed-nommu",
    isoName: "linux-installed-nommu.iso",
    version: "installed-nommu",
    url: "https://h/installed/nommu.iso",
    bytes: 654,
    sha256: "01",
    minEngine: ENGINE_ABI,
    nixCacheBaseUrl: "https://h/nc",
  };
  const fakeVfs = {
    stat: (p: string) =>
      fixturePromise(() =>
        p.endsWith("linux-installed-nommu.iso")
          ? { id: "n", pkgVersion: "installed-nommu", size: 654 }
          : null,
      ),
    readBlob: (p: string) => {
      return fixturePromise(() => {
        if (p.endsWith("manifest.json")) {
          return new Blob([
            JSON.stringify({
              version: 1,
              minEngine: ENGINE_ABI,
              format: "preseeded-state-v1",
              stateDisk: {
                member: "state-baseline.cbhd.gz",
                encoding: "gzip-cbhd-v1",
                diskBytes: 4096,
                system: "/nix/store/system",
                generation: 1,
                mode: "nommu",
              },
            }),
          ]);
        }
        return new Blob([new Uint8Array([1, 2, 3])]);
      });
    },
    write: () => fixturePromise(() => ({})),
    mkdir: async () => {},
  };
  const result = await ensureLinuxImage({
    mode: "nommu",
    _resolve: () => {
      return fixturePromise(() => {
        throw new Error("the moving channel must not resolve for a pinned install");
      });
    },
    pinnedSource,
    vfs: fakeVfs,
    mountIso: () => fixturePromise(() => "/Discs/Linux System"),
    ejectBySourceId: () => false,
    verify: () => fixturePromise(() => true),
    installer: {
      installerUI: () => ({
        begin: () => fixturePromise(() => ({ signal: new AbortController().signal })),
        progress: () => {},
        finish: async () => {},
        fail: () => fixturePromise(() => "cancel"),
        chooseComponents: () => fixturePromise(() => ["linux-installed-nommu"]),
      }),
    },
  });
  expect(result.squashfs).toBeUndefined();
  expect(result.stateBaseline).toMatchObject({
    diskBytes: 4096,
    generation: 1,
    mode: "nommu",
    source: { id: "installed-nommu", isoName: "linux-installed-nommu.iso" },
  });
});

// Regression test: offline boot via ensureLinuxImage (not _resolve bypass).
// The critical bug was that deps.stat was undefined for production calls,
// so resolveLinuxChannel's offline branch always rethrew the network error.
// This test FAILS against the buggy code (deps.stat=undefined path) and
// PASSES after the fix (vfs loaded first, vfs.stat passed to resolve).
test.each([
  { sidecar: { nixCacheBaseUrl: "https://h/nc" }, cache: "https://h/nc" },
  { sidecar: null, cache: null },
  { sidecar: 42, cache: null },
  { sidecar: { minEngine: "invalid", nixCacheBaseUrl: "https://h/nc" }, cache: null },
  { sidecar: { source: { id: "incomplete" }, nixCacheBaseUrl: "https://h/nc" }, cache: null },
])("ensureLinuxImage offline sidecar admission %j", async ({ sidecar, cache }) => {
  const INSTALLED = { id: "x", pkgVersion: 3, size: 10 };

  const fakeVfs = {
    stat: /** @type {(p:string)=>Promise<any>} */ (
      (p: string) => {
        return fixturePromise(() => {
          // Return the installed record for the .iso; return truthy for parent dirs
          // so mkdirp's stat checks skip mkdir calls.
          if (p.endsWith("linux.iso")) return INSTALLED;
          if (
            p === "/Home/Library/packages/Discs" ||
            p === "/Home" ||
            p === "/Home/Library" ||
            p === "/Home/Library/packages"
          )
            return {};
          if (p === "/Home/Library/packages/Discs/linux.channel.json") return { id: "sc" };
          return null;
        });
      }
    ),
    readBlob: (p: string) => {
      return fixturePromise(() => {
        if (p.endsWith("linux.channel.json")) {
          return new Blob([JSON.stringify(sidecar)], {
            type: "application/json",
          });
        }
        // All three guest members: vmlinux.wasm, initramfs.cpio.gz, base.squashfs
        return legacyImageMember(p);
      });
    },
    write: async () => {},
  };

  const fakeFetch =
    /** @type {unknown} */ (
      () => {
        return fixturePromise(() => {
          throw new Error("offline");
        });
      }
    ) as typeof fetch;

  // installCore instant-remount path (existing.pkgVersion === entry.version):
  // calls mountIso(existing, {base}) immediately — no ui.begin/progress/finish.
  const fakeMountIso = () => fixturePromise(() => "/Discs/Linux System");
  const fakeEject = () => false;
  const fakeVerify = () => fixturePromise(() => true);
  const fakeInstaller = {
    installerUI: () => ({
      begin: () => fixturePromise(() => ({ signal: new AbortController().signal })),
      progress: () => {},
      finish: async () => {},
      fail: () => fixturePromise(() => "cancel"),
      confirmUpdate: () => fixturePromise(() => "keep"),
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

  expect(typeof result.squashfs?.byteLength).toBe("number");
  expect(result.nixCacheBaseUrl).toBe(cache);
});

// checkImageAbi — the shared engine↔image ABI guard (#401): the boot path and the
// registry row's install-time preflight both go through it.
test("checkImageAbi: accepts [MIN_SUPPORTED_IMAGE_ABI, ENGINE_ABI], rejects out-of-range, and enforces 9P root minAbi", () => {
  expect(MIN_SUPPORTED_IMAGE_ABI).toBe(14);
  expect(NINEP_ROOT_MIN_ENGINE_ABI).toBe(15);
  expect(() => {
    checkImageAbi(MIN_SUPPORTED_IMAGE_ABI);
  }).not.toThrow();
  expect(() => {
    checkImageAbi(ENGINE_ABI);
  }).not.toThrow();
  expect(() => {
    checkImageAbi(ENGINE_ABI + 1);
  }).toThrow(EngineTooOldError);
  expect(() => {
    checkImageAbi(MIN_SUPPORTED_IMAGE_ABI - 1);
  }).toThrow(ImageTooOldError);
  // Opt-in 9P root requires ABI 15; ABI 14 must be rejected.
  expect(() => {
    checkImageAbi(MIN_SUPPORTED_IMAGE_ABI, { minAbi: NINEP_ROOT_MIN_ENGINE_ABI });
  }).toThrow(ImageTooOldError);
  expect(() => {
    checkImageAbi(NINEP_ROOT_MIN_ENGINE_ABI, { minAbi: NINEP_ROOT_MIN_ENGINE_ABI });
  }).not.toThrow();
  expect(isSupportedImageAbi(13)).toBe(false);
  expect(isSupportedImageAbi(14)).toBe(true);
  expect(isSupportedImageAbi(15)).toBe(true);
  expect(isSupportedImageAbi(16)).toBe(false);
  expect(isSupportedImageAbi(14, { minAbi: NINEP_ROOT_MIN_ENGINE_ABI })).toBe(false);
  expect(isSupportedImageAbi(15, { minAbi: NINEP_ROOT_MIN_ENGINE_ABI })).toBe(true);
});

test("the linux registry row's preflight runs the ABI guard on entry.minEngine (#401)", async () => {
  const { getPackage } = await import("./registry.ts");
  const row = getPackage("linux");
  // No minEngine (offline resolve) → best-effort skip.
  {
    const completed = await row.preflight({ ...row }).then(() => true);
    expect(completed).toBe(true);
  }
  // Supported ABIs (14 and 15) → pass; out-of-range → guard error surfaces pre-download.
  {
    const completed = await row
      .preflight({ ...row, minEngine: MIN_SUPPORTED_IMAGE_ABI })
      .then(() => true);
    expect(completed).toBe(true);
  }
  {
    const completed = await row.preflight({ ...row, minEngine: ENGINE_ABI }).then(() => true);
    expect(completed).toBe(true);
  }
  {
    const error = await row.preflight({ ...row, minEngine: ENGINE_ABI + 1 }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(EngineTooOldError);
  }
  {
    const error = await row.preflight({ ...row, minEngine: MIN_SUPPORTED_IMAGE_ABI - 1 }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ImageTooOldError);
  }
});
