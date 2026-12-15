// linux-channel.js — resolve + install the versioned `linux` guest images
// (pc#315). The channel publishes MMU and NOMMU variants side-by-side so a mode
// switch never overwrites the other installed image. Current clients prefer an
// already-installed ext2 baseline and persist only later sector writes. The
// pointer retains legacy SquashFS installer variants for older deployed clients.
// Each immutable image is installed through the disc machinery and pinned to
// the state journal it underlies. The compiler toolchain remains a lazy cache.
// nix-wasm/docs/superpowers/specs/2026-06-24-linux-bundle-channel-design.md.

import { ENGINE_ABI } from "../../../../vendor/linux-wasm/runtime/index.ts";
import { installCore, type InstallDeps, type DiscRecord } from "./install.ts";
import type { PackageEntry } from "./registry.ts";
import {
  parseStateBaselineManifest,
  type NixWasmMode,
  type LinuxStateBaseSource,
  type LinuxStateBaseline,
} from "./linux-baseline-manifest.ts";
import { discPath } from "./discs.ts";

const CHANNEL_URL = "https://pc-previews.eric-c6b.workers.dev/packages/linux/latest.json";
// `sidecar` is a file name in the discs folder (`discPath`).
type LinuxImageFiles = { isoName: string; sidecar: string; pkgId: string };
const LEGACY_MODE_FILES: Record<NixWasmMode, LinuxImageFiles> = {
  // Preserve the original filenames for MMU so existing installs keep working.
  mmu: {
    isoName: "linux.iso",
    sidecar: "linux.channel.json",
    pkgId: "linux",
  },
  nommu: {
    isoName: "linux-nommu.iso",
    sidecar: "linux-nommu.channel.json",
    pkgId: "linux-nommu",
  },
};
const PRESEEDED_MODE_FILES: Record<NixWasmMode, LinuxImageFiles> = {
  mmu: {
    isoName: "linux-installed.iso",
    sidecar: "linux-installed.channel.json",
    pkgId: "linux-installed",
  },
  nommu: {
    isoName: "linux-installed-nommu.iso",
    sidecar: "linux-installed-nommu.channel.json",
    pkgId: "linux-installed-nommu",
  },
};

function filesForIsoName(mode: NixWasmMode, isoName: string): LinuxImageFiles {
  for (const candidate of [PRESEEDED_MODE_FILES[mode], LEGACY_MODE_FILES[mode]]) {
    if (candidate.isoName === isoName) return candidate;
  }
  return {
    isoName,
    sidecar: `${isoName}.channel.json`,
    pkgId: mode === "mmu" ? "linux-installed" : "linux-installed-nommu",
  };
}

// The offline fallback only needs the fields recorded on an installed disc's
// VFS record — a stat() dependency only has to satisfy this shape.
interface OfflineDiscStat {
  size?: number;
  sha256?: string;
  pkgVersion?: number | string;
}

// The shape of packages/linux/latest.json — fetched as opaque JSON, so it's
// cast rather than trusted; a malformed payload throws when a field is used
// (caught by the surrounding try, which falls back to the offline path),
// matching this module's pre-existing (unvalidated) behavior.
interface LinuxVariantPointer {
  version: number | string;
  minEngine: number;
  nixCacheBaseUrl: string | null;
  image: { url: string; bytes: number; sha256: string };
}

interface LinuxLatestPointer extends LinuxVariantPointer {
  schemaVersion?: number;
  defaultVariant?: NixWasmMode;
  variants?: Partial<Record<NixWasmMode, LinuxVariantPointer>>;
  installedVariants?: Partial<Record<NixWasmMode, LinuxVariantPointer>>;
}

interface LinuxChannelSidecar {
  minEngine?: number;
  nixCacheBaseUrl?: string | null;
  source?: LinuxStateBaseSource;
}

function isStateBaseSource(value: unknown): value is LinuxStateBaseSource {
  if (!value || typeof value !== "object") return false;
  const source: Partial<Record<keyof LinuxStateBaseSource, unknown>> = value;
  return (
    typeof source.id === "string" &&
    typeof source.pkgId === "string" &&
    typeof source.isoName === "string" &&
    (typeof source.version === "string" || typeof source.version === "number") &&
    typeof source.url === "string" &&
    typeof source.bytes === "number" &&
    typeof source.sha256 === "string" &&
    typeof source.minEngine === "number" &&
    (source.nixCacheBaseUrl === null || typeof source.nixCacheBaseUrl === "string")
  );
}

function isChannelSidecar(value: unknown): value is LinuxChannelSidecar {
  if (!value || typeof value !== "object") return false;
  const fields: { minEngine?: unknown; nixCacheBaseUrl?: unknown; source?: unknown } = value;
  if (
    (fields.minEngine !== undefined && typeof fields.minEngine !== "number") ||
    (fields.nixCacheBaseUrl !== undefined &&
      fields.nixCacheBaseUrl !== null &&
      typeof fields.nixCacheBaseUrl !== "string") ||
    (fields.source !== undefined && !isStateBaseSource(fields.source))
  )
    return false;
  return true;
}

type ResolvedLinuxChannel = {
  entry: PackageEntry;
  minEngine: number;
  nixCacheBaseUrl: string | null;
  offline: boolean;
  files?: LinuxImageFiles;
};

// The record shape `vfs.write()` is called with here — the disc .iso (via
// installCore, matching InstallDeps.write's DiscWriteRecord) and the plain
// JSON sidecar file, which don't share all fields, so only `type`+`blob` are
// required.
interface VfsFileWrite {
  type: string;
  blob: Blob;
  mime?: string;
  size?: number;
  kind?: string;
  origName?: string;
  icon?: string;
  pkgVersion?: number | string;
  versioning?: boolean;
}

// The subset of sdk/system/files.js this module drives directly (plus what it
// hands to installCore's InstallDeps — stat/write feed installCore directly,
// so they carry the fuller DiscRecord shape rather than OfflineDiscStat's
// narrower one).
interface LinuxVfs {
  stat: (p: string) => Promise<DiscRecord | null>;
  mkdir: (p: string) => Promise<unknown>;
  write: (p: string, rec: VfsFileWrite) => Promise<DiscRecord>;
  readBlob: (p: string) => Promise<Blob>;
}

interface LinuxInstaller {
  installerUI: (owner?: { id: string; label: string }) => InstallDeps["ui"];
}

// The guest image and the vendored engine must speak a compatible ABI (see
// vendor/linux-wasm/runtime/abi.js). Normally an ENGINE_ABI bump is
// incompatible in both directions, so mismatches are reported in the direction
// that names the stale side: image ABI HIGHER than ENGINE_ABI → pc is behind
// (reload); image ABI LOWER than the supported minimum → the published image is
// behind (needs a rebuild/republish). The image stamps its ABI as `minEngine`.

/**
 * Minimum guest image ABI supported for standard (non-9P-root) boots.
 * ABI 15 is strictly additive (virtio-9p dev 16/17 + IRQs 32/33 for opt-in
 * 9P root, codebutler/pc#2562), so ABI 14 images remain fully compatible for
 * standard disk-root boots until an ABI 15 channel image is published.
 */
export const MIN_SUPPORTED_IMAGE_ABI = 14;

/** Minimum image ABI required when opt-in 9P root (`rootfstype=9p`) is enabled. */
export const NINEP_ROOT_MIN_ENGINE_ABI = 15;

/** Image needs a NEWER engine than this build ships → the user reloads pc. */
export class EngineTooOldError extends Error {
  have: number;
  need: number;
  /** @param {number} have engine ABI @param {number} need image ABI */
  constructor(have: number, need: number) {
    super(
      `A newer Linux system is available — reload YoreOS to update. ` +
        `(engine ABI ${String(have)}, image needs ${String(need)})`,
    );
    this.name = "EngineTooOldError";
    this.have = have;
    this.need = need;
  }
}

/** Image is OLDER than this build's engine → the channel image must be rebuilt. */
export class ImageTooOldError extends Error {
  have: number;
  imageAbi: number;
  /** @param {number} have engine ABI @param {number} imageAbi */
  constructor(have: number, imageAbi: number) {
    super(
      `The Linux system image is out of date for this version of pc and needs to ` +
        `be rebuilt — please try again later. (engine ABI ${String(have)}, image ABI ${String(imageAbi)})`,
    );
    this.name = "ImageTooOldError";
    this.have = have;
    this.imageAbi = imageAbi;
  }
}

/**
 * Return whether an image/mirror ABI falls within the engine's supported range
 * `[minAbi, ENGINE_ABI]`.
 */
export function isSupportedImageAbi(
  imageAbi: number | undefined,
  { minAbi = MIN_SUPPORTED_IMAGE_ABI }: { minAbi?: number } = {},
): imageAbi is number {
  return typeof imageAbi === "number" && imageAbi >= minAbi && imageAbi <= ENGINE_ABI;
}

/**
 * Engine↔image ABI guard (see the note above). Accepts `minAbi <= imageAbi <= ENGINE_ABI`,
 * throws EngineTooOldError if `imageAbi > ENGINE_ABI`, and throws ImageTooOldError if
 * `imageAbi < minAbi`. Shared by the boot path (ensureLinuxImage) and the `linux`
 * registry row's install-time preflight hook (#401), so Add/Remove installs surface
 * mismatches before the download instead of at first boot.
 * @param {number} imageAbi
 * @param {{ minAbi?: number }} [opts]
 */
export function checkImageAbi(
  imageAbi: number,
  { minAbi = MIN_SUPPORTED_IMAGE_ABI }: { minAbi?: number } = {},
) {
  if (imageAbi > ENGINE_ABI) throw new EngineTooOldError(ENGINE_ABI, imageAbi);
  if (imageAbi < minAbi) throw new ImageTooOldError(ENGINE_ABI, imageAbi);
}

/**
 * Resolve the channel pointer → a disc-installer entry + boot metadata. Online:
 * fetch latest.json. Offline (fetch fails): reuse the installed version so a
 * previously installed guest still boots; rethrow if nothing is installed.
 * @param {Object} [opts]
 * @param {NixWasmMode} [opts.mode]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {(p:string)=>Promise<OfflineDiscStat|null>} [opts.stat]
 * @returns {Promise<ResolvedLinuxChannel>}
 */
export async function resolveLinuxChannel({
  mode = "mmu",
  fetchImpl = fetch,
  stat,
}: {
  mode?: NixWasmMode;
  fetchImpl?: typeof fetch;
  stat?: (p: string) => Promise<OfflineDiscStat | null>;
} = {}): Promise<ResolvedLinuxChannel> {
  try {
    const resp = await fetchImpl(CHANNEL_URL, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${String(resp.status)}`);
    const m = (await resp.json()) as LinuxLatestPointer;
    // Schema 3 publishes browser-ready installed baselines beside the legacy
    // variants. Old clients ignore installedVariants and keep receiving their
    // SquashFS media; new clients never download both formats.
    const installed = m.installedVariants?.[mode];
    const selected = installed ?? (mode === "mmu" ? (m.variants?.mmu ?? m) : m.variants?.nommu);
    if (!selected) {
      throw new Error("The NOMMU Linux image has not been published yet — try again later.");
    }
    const files = installed ? PRESEEDED_MODE_FILES[mode] : LEGACY_MODE_FILES[mode];
    return {
      entry: {
        pkgId: files.pkgId,
        title: mode === "mmu" ? "Linux System" : "Linux System (NOMMU)",
        isoName: files.isoName,
        url: selected.image.url,
        bytes: selected.image.bytes,
        sha256: selected.image.sha256,
        version: selected.version,
        volumeName: "Linux System",
      },
      minEngine: selected.minEngine,
      nixCacheBaseUrl: selected.nixCacheBaseUrl,
      offline: false,
      files,
    };
  } catch (err) {
    let files = PRESEEDED_MODE_FILES[mode];
    let existing = stat ? await stat(discPath(files.isoName)) : null;
    if (!existing) {
      files = LEGACY_MODE_FILES[mode];
      existing = stat ? await stat(discPath(files.isoName)) : null;
    }
    if (!existing) throw err;
    // Offline: the installed image already passed the ABI guard when installed,
    // and the engine is the same cached app code — so it is still compatible.
    return {
      entry: {
        pkgId: files.pkgId,
        title: mode === "mmu" ? "Linux System" : "Linux System (NOMMU)",
        isoName: files.isoName,
        url: "",
        bytes: existing.size || 0,
        sha256: existing.sha256 || "",
        version: existing.pkgVersion || 0,
        volumeName: "Linux System",
      },
      minEngine: 0,
      nixCacheBaseUrl: null, // filled from the sidecar by ensureLinuxImage
      offline: true,
      files,
    };
  }
}

/**
 * Ensure the `linux` image is installed + mounted, then return the three boot
 * members + the nix-cache URL. Runs the ABI guard before any download.
 * @param {Object} [deps]
 * @param {NixWasmMode} [deps.mode]
 * @param {typeof resolveLinuxChannel} [deps._resolve]
 * @param {LinuxVfs} [deps.vfs]
 * @param {LinuxInstaller} [deps.installer]
 * @param {InstallDeps['mountIso']} [deps.mountIso]
 * @param {(id: string) => unknown} [deps.ejectBySourceId]
 * @param {InstallDeps['verify']} [deps.verify]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {LinuxStateBaseSource} [deps.pinnedSource]
 */
export async function ensureLinuxImage(
  deps: {
    mode?: NixWasmMode;
    minAbi?: number;
    _resolve?: typeof resolveLinuxChannel;
    vfs?: LinuxVfs;
    installer?: LinuxInstaller;
    mountIso?: InstallDeps["mountIso"];
    ejectBySourceId?: (id: string) => unknown;
    verify?: InstallDeps["verify"];
    fetchImpl?: typeof fetch;
    stageDisc?: InstallDeps["stageDisc"];
    adoptDisc?: InstallDeps["adoptDisc"];
    pinnedSource?: LinuxStateBaseSource;
  } = {},
): Promise<{
  vmlinux: Blob;
  initramfs: Blob;
  squashfs?: ArrayBuffer;
  stateBaseline?: LinuxStateBaseline;
  nixCacheBaseUrl: string | null;
  imageAbi?: number;
}> {
  // Load vfs first so its stat is available for the offline fallback in
  // resolveLinuxChannel. Without this, production calls (no args) have
  // deps.stat === undefined and offline boot can never recover.
  // The module satisfies LinuxVfs at runtime; the cast bridges the vfs
  // module's optional-field FileEntry to the narrower DiscRecord shape.
  const vfs: LinuxVfs = deps.vfs || ((await import("../../files.ts")) as unknown as LinuxVfs);
  const resolve = deps._resolve || resolveLinuxChannel;
  const fetchImpl = deps.fetchImpl || fetch;
  const mode = deps.mode ?? "mmu";
  const minAbi = deps.minAbi ?? MIN_SUPPORTED_IMAGE_ABI;
  const pinned = deps.pinnedSource;
  const pinnedFiles = pinned ? filesForIsoName(mode, pinned.isoName) : undefined;
  const ch: ResolvedLinuxChannel = pinned
    ? {
        entry: {
          pkgId: pinned.pkgId,
          title: mode === "mmu" ? "Linux System" : "Linux System (NOMMU)",
          isoName: pinned.isoName,
          url: pinned.url,
          bytes: pinned.bytes,
          sha256: pinned.sha256,
          version: pinned.version,
          volumeName: "Linux System",
        },
        minEngine: pinned.minEngine,
        nixCacheBaseUrl: pinned.nixCacheBaseUrl,
        offline: false,
        files: pinnedFiles,
      }
    : await resolve({ mode, fetchImpl, stat: vfs.stat });
  const files = ch.files ?? LEGACY_MODE_FILES[mode];

  // Engine↔image ABI guard (see the EngineTooOldError/ImageTooOldError note above).
  // Online: the image's ABI is `ch.minEngine` (from latest.json). Offline: resolve
  // returns the sentinel 0, so read the ABI persisted in the sidecar at install;
  // a legacy sidecar predates it → unknown → skip the check (best-effort, boots).
  let imageAbi: number | null = ch.minEngine;
  let sidecar: LinuxChannelSidecar | null = null;
  if (ch.offline) {
    try {
      const parsed: unknown = JSON.parse(
        await (await vfs.readBlob(discPath(files.sidecar))).text(),
      );
      sidecar = isChannelSidecar(parsed) ? parsed : null;
      imageAbi = sidecar?.minEngine ?? null;
    } catch {
      imageAbi = null;
    }
  }
  if (imageAbi != null) checkImageAbi(imageAbi, { minAbi });

  // Load iso-mount unless BOTH are injected (tests pass both/neither) — guarding
  // on only mountIso would null `isoMount` yet still deref it for ejectBySourceId.
  const isoMount =
    deps.mountIso && deps.ejectBySourceId
      ? null
      : await import("../../files/internal/iso-mount.ts");
  // Always defined by construction: either deps.mountIso was passed, or
  // isoMount was just loaded (the ternary above only skips loading it when
  // deps.mountIso already is set) — TS can't see that cross-branch invariant.
  const mountIso = (deps.mountIso || isoMount?.mountIso) as InstallDeps["mountIso"];
  const ejectBySourceId = deps.ejectBySourceId || isoMount?.ejectBySourceId;
  // linux.iso is >500 MiB. Keep its pure-JS streaming SHA-256 off the desktop
  // thread just like the generic disc installer does; verifyBytes() hashes a
  // Blob in-thread and made a cold Linux install freeze the page for 15+ min.
  const verify = deps.verify || (await import("./verify.ts")).verifyBlob;

  // Install (or instant re-mount) via the existing disc wizard machinery, then
  // mount the .iso as a real volume so we can read its three members.
  const installer: LinuxInstaller =
    deps.installer ||
    ((await import("../../apps.ts").then((m) =>
      m.loadAppModule("installer"),
    )) as unknown as LinuxInstaller); // installer's published instance surface
  const mkdirp = async (dir: string) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) await vfs.mkdir(cur);
    }
  };
  // Wire OPFS streaming download + zero-copy adoption on the real browser VFS
  // (matching install.ts's wireDeps) so installing the ~360 MiB Linux ISO does
  // not hold a full in-memory Blob copy before materializing the state disk.
  const store = deps.vfs ? null : (await import("./file-store.ts")).packageFileStore();
  const stageDisc = deps.stageDisc ?? store?.stageDisc;
  const adoptDisc = deps.adoptDisc ?? store?.adoptDisc;
  const mountPath = await installCore(ch.entry, {
    stat: vfs.stat,
    mkdirp,
    write: vfs.write,
    mountIso,
    verify,
    ui: installer.installerUI({ id: "linux", label: "Linux" }),
    unmountExisting: ejectBySourceId,
    fetchImpl,
    stageDisc,
    adoptDisc,
  });

  // Persist / read the channel sidecar for offline boots.
  let nixCacheBaseUrl = ch.nixCacheBaseUrl;
  // Retain the legacy fallback for sparse injected/older channel descriptors.
  const sourceEntry: { bytes?: number } = ch.entry;
  if (!ch.offline) {
    const source: LinuxStateBaseSource = {
      id: String(ch.entry.version),
      pkgId: ch.entry.pkgId,
      isoName: files.isoName,
      version: ch.entry.version,
      url: ch.entry.url ?? "",
      bytes: sourceEntry.bytes ?? 0,
      sha256: ch.entry.sha256 ?? "",
      minEngine: ch.minEngine,
      nixCacheBaseUrl,
    };
    await vfs.write(discPath(files.sidecar), {
      type: "file",
      blob: new Blob(
        [
          JSON.stringify({
            version: ch.entry.version,
            minEngine: ch.minEngine,
            nixCacheBaseUrl,
            source,
          }),
        ],
        { type: "application/json" },
      ),
      mime: "application/json",
      versioning: false,
    });
  } else {
    try {
      if (sidecar === null) {
        const parsed: unknown = JSON.parse(
          await (await vfs.readBlob(discPath(files.sidecar))).text(),
        );
        sidecar = isChannelSidecar(parsed) ? parsed : null;
      }
      nixCacheBaseUrl = sidecar?.nixCacheBaseUrl ?? null;
    } catch {
      nixCacheBaseUrl = null;
    }
  }

  const read = async (name: string) => vfs.readBlob(`${mountPath}/${name}`);
  const vmlinux = await read("vmlinux.wasm");
  const initramfs = await read("initramfs.cpio.gz");
  const manifest: unknown = JSON.parse(await (await read("manifest.json")).text());
  if (!manifest || typeof manifest !== "object")
    throw new Error("Linux image manifest is invalid.");
  const imageFields: { minEngine?: unknown } = manifest;
  const manifestAbi = imageFields.minEngine;
  if (manifestAbi != null) {
    if (typeof manifestAbi !== "number") throw new Error("Linux image ABI is invalid.");
    checkImageAbi(manifestAbi, { minAbi });
  }
  const resolvedImageAbi = typeof manifestAbi === "number" ? manifestAbi : (imageAbi ?? undefined);
  const baselineManifest = parseStateBaselineManifest(manifest, mode);
  if (!baselineManifest) {
    const squashfs = await (await read("base.squashfs")).arrayBuffer();
    return { vmlinux, initramfs, squashfs, nixCacheBaseUrl, imageAbi: resolvedImageAbi };
  }
  const source: LinuxStateBaseSource = pinned ??
    sidecar?.source ?? {
      id: String(ch.entry.version),
      pkgId: ch.entry.pkgId,
      isoName: files.isoName,
      version: ch.entry.version,
      url: ch.entry.url ?? "",
      bytes: sourceEntry.bytes ?? 0,
      sha256: ch.entry.sha256 ?? "",
      minEngine: manifestAbi ?? ch.minEngine,
      nixCacheBaseUrl,
    };
  return {
    vmlinux,
    initramfs,
    stateBaseline: {
      source,
      overlay: await read(baselineManifest.member),
      diskBytes: baselineManifest.diskBytes,
      systemPath: baselineManifest.systemPath,
      generation: baselineManifest.generation,
      mode: baselineManifest.mode,
    },
    nixCacheBaseUrl,
    imageAbi: resolvedImageAbi,
  };
}
