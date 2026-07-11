// linux-channel.js — resolve + install the single versioned `linux` guest image
// (pc#315). Replaces the static `linux-base` registry row with a latest.json
// channel so republishing a guest needs no pc deploy. The image is ONE .iso
// (vmlinux + initramfs + squashfs + manifest); we install it via the existing
// disc machinery, mount it, and read the three members out for the engine's
// bytes-mode boot. The compiler toolchain (nix-cache) is fetched lazily from
// `nixCacheBaseUrl`, not bundled. See
// nix-wasm/docs/superpowers/specs/2026-06-24-linux-bundle-channel-design.md.

import { ENGINE_ABI } from "../../vendor/linux-wasm/runtime/index.js";
import { installCore } from "./install.js";

const CHANNEL_URL = "https://pc-previews.eric-c6b.workers.dev/packages/linux/latest.json";
const ISO_NAME = "linux.iso";
const DISCS_DIR = "/Home/Library/Discs";
// A tiny sidecar persisted next to the .iso so an OFFLINE boot still knows the
// nix-cache URL the image was published with (the .iso itself carries only the
// guest data, not the channel metadata).
const SIDECAR = `${DISCS_DIR}/linux.channel.json`;

// The guest image and the vendored engine must speak the EXACT SAME ABI: every
// ENGINE_ABI bump is an incompatible change to the guest↔engine contract (see
// vendor/linux-wasm/runtime/abi.js), so there is no forward/backward compat — an
// image built at ABI N boots ONLY on an engine at ABI N. A mismatch is reported
// in the direction that names the stale side: the image's ABI HIGHER than the
// engine's → pc is behind (reload); LOWER → the published image is behind
// (needs a rebuild/republish). The image stamps its ABI as `minEngine`.

/** Image needs a NEWER engine than this build ships → the user reloads pc. */
export class EngineTooOldError extends Error {
  /** @param {number} have engine ABI @param {number} need image ABI */
  constructor(have, need) {
    super(
      `A newer Linux system is available — reload pc to update. ` +
        `(engine ABI ${have}, image needs ${need})`,
    );
    this.name = "EngineTooOldError";
    this.have = have;
    this.need = need;
  }
}

/** Image is OLDER than this build's engine → the channel image must be rebuilt. */
export class ImageTooOldError extends Error {
  /** @param {number} have engine ABI @param {number} imageAbi */
  constructor(have, imageAbi) {
    super(
      `The Linux system image is out of date for this version of pc and needs to ` +
        `be rebuilt — please try again later. (engine ABI ${have}, image ABI ${imageAbi})`,
    );
    this.name = "ImageTooOldError";
    this.have = have;
    this.imageAbi = imageAbi;
  }
}

/**
 * Resolve the channel pointer → a disc-installer entry + boot metadata. Online:
 * fetch latest.json. Offline (fetch fails): reuse the installed version so a
 * previously installed guest still boots; rethrow if nothing is installed.
 * @param {Object} [opts]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {(p:string)=>Promise<any>} [opts.stat]
 * @returns {Promise<{entry: any, minEngine: number, nixCacheBaseUrl: string|null, offline: boolean}>}
 */
export async function resolveLinuxChannel({ fetchImpl = fetch, stat } = {}) {
  try {
    const resp = await fetchImpl(CHANNEL_URL, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const m = await resp.json();
    return {
      entry: {
        pkgId: "linux",
        title: "Linux System",
        isoName: ISO_NAME,
        url: m.image.url,
        bytes: m.image.bytes,
        sha256: m.image.sha256,
        version: m.version,
        volumeName: "Linux System",
      },
      minEngine: m.minEngine,
      nixCacheBaseUrl: m.nixCacheBaseUrl,
      offline: false,
    };
  } catch (err) {
    const existing = stat ? await stat(`${DISCS_DIR}/${ISO_NAME}`) : null;
    if (!existing) throw err;
    // Offline: the installed image already passed the ABI guard when installed,
    // and the engine is the same cached app code — so it is still compatible.
    return {
      entry: {
        pkgId: "linux",
        title: "Linux System",
        isoName: ISO_NAME,
        url: "",
        bytes: existing.size || 0,
        sha256: existing.sha256 || "",
        version: existing.pkgVersion,
        volumeName: "Linux System",
      },
      minEngine: 0,
      nixCacheBaseUrl: null, // filled from the sidecar by ensureLinuxImage
      offline: true,
    };
  }
}

/**
 * Ensure the `linux` image is installed + mounted, then return the three boot
 * members + the nix-cache URL. Runs the ABI guard before any download.
 * @param {Object} [deps]
 * @param {typeof resolveLinuxChannel} [deps._resolve]
 * @param {any} [deps.vfs]
 * @param {any} [deps.installer]
 * @param {any} [deps.mountIso]
 * @param {any} [deps.ejectBySourceId]
 * @param {any} [deps.verify]
 * @param {typeof fetch} [deps.fetchImpl]
 * @returns {Promise<{vmlinux: Blob, initramfs: Blob, squashfs: ArrayBuffer, nixCacheBaseUrl: string|null, applications: { name: string, comment: string, icon: string, cmd: string, file: string }[]}>}
 */
export async function ensureLinuxImage(deps = {}) {
  // Load vfs first so its stat is available for the offline fallback in
  // resolveLinuxChannel. Without this, production calls (no args) have
  // deps.stat === undefined and offline boot can never recover.
  const vfs = deps.vfs || (await import("../vfs/index.js"));
  const resolve = deps._resolve || resolveLinuxChannel;
  const fetchImpl = deps.fetchImpl || fetch;

  const ch = await resolve({ fetchImpl, stat: vfs.stat });

  // Exact-match ABI guard (see the EngineTooOldError/ImageTooOldError note above).
  // Online: the image's ABI is `ch.minEngine` (from latest.json). Offline: resolve
  // returns the sentinel 0, so read the ABI persisted in the sidecar at install;
  // a legacy sidecar predates it → unknown → skip the check (best-effort, boots).
  let imageAbi = ch.minEngine;
  if (ch.offline) {
    try {
      imageAbi = JSON.parse(await (await vfs.readBlob(SIDECAR)).text()).minEngine ?? null;
    } catch {
      imageAbi = null;
    }
  }
  if (imageAbi != null) {
    if (imageAbi > ENGINE_ABI) throw new EngineTooOldError(ENGINE_ABI, imageAbi);
    if (imageAbi < ENGINE_ABI) throw new ImageTooOldError(ENGINE_ABI, imageAbi);
  }

  // Load iso-mount unless BOTH are injected (tests pass both/neither) — guarding
  // on only mountIso would null `isoMount` yet still deref it for ejectBySourceId.
  const isoMount =
    deps.mountIso && deps.ejectBySourceId ? null : await import("../vfs/iso-mount.js");
  const mountIso = deps.mountIso || isoMount.mountIso;
  const ejectBySourceId = deps.ejectBySourceId || isoMount.ejectBySourceId;
  const verify = deps.verify || (await import("./verify.js")).verifyBytes;

  // Install (or instant re-mount) via the existing disc wizard machinery, then
  // mount the .iso as a real volume so we can read its three members.
  const installer =
    deps.installer ||
    (await import("../app-registry.js").then((m) => m.loadAppModule("installer")));
  const mkdirp = async (dir) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) await vfs.mkdir(cur);
    }
  };
  const mountPath = await installCore(ch.entry, {
    stat: vfs.stat,
    mkdirp,
    write: vfs.write,
    mountIso,
    verify,
    ui: installer.installerUI(),
    unmountExisting: ejectBySourceId,
    fetchImpl,
  });

  // Persist / read the channel sidecar for offline boots.
  let nixCacheBaseUrl = ch.nixCacheBaseUrl;
  if (!ch.offline) {
    await vfs.write(SIDECAR, {
      type: "file",
      blob: new Blob(
        [JSON.stringify({ version: ch.entry.version, minEngine: ch.minEngine, nixCacheBaseUrl })],
        { type: "application/json" },
      ),
      mime: "application/json",
      versioning: false,
    });
  } else {
    try {
      const side = JSON.parse(await (await vfs.readBlob(SIDECAR)).text());
      nixCacheBaseUrl = side.nixCacheBaseUrl ?? null;
    } catch {
      nixCacheBaseUrl = null;
    }
  }

  const read = async (name) => vfs.readBlob(`${mountPath}/${name}`);
  const vmlinux = await read("vmlinux.wasm");
  const initramfs = await read("initramfs.cpio.gz");
  const squashfs = await (await read("base.squashfs")).arrayBuffer();

  // Launcher surface: the image carries the guest profile's share/applications
  // as real files at /applications (raw freedesktop .desktop data — see
  // nix-wasm userspace/linux-image.nix). Parse them into launcher entries for
  // the Linux tray menu. Best-effort: images published before the member
  // existed have no /applications directory → empty list, no launcher entries.
  /** @type {{ name: string, comment: string, icon: string, cmd: string, file: string }[]} */
  let applications = [];
  try {
    const { collectApplications } = await import("../linux/desktop-entries.js");
    const entries = (await vfs.list(`${mountPath}/applications`)) || [];
    const files = [];
    for (const e of entries) {
      if (!e?.name?.endsWith(".desktop")) continue;
      files.push({
        file: e.name,
        text: await (await vfs.readBlob(`${mountPath}/applications/${e.name}`)).text(),
      });
    }
    applications = collectApplications(files);
  } catch {
    applications = [];
  }
  return { vmlinux, initramfs, squashfs, nixCacheBaseUrl, applications };
}
