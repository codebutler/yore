// BasiliskII sidecar layout — how a record's Mac xattrs cross into
// Executor's guest filesystem (phase 3 plan B of
// docs/classic-mac-vfs-plugin-plan.md). Executor 2000's local volume
// natively reads `.rsrc/<Name>` (resource fork, RAW bytes) and
// `.finf/<Name>` (a 16-byte big-endian FInfo struct) helper dirs, and
// hides both dirs from the HFS view (src/file/localvolume/basilisk.cpp
// upstream — verified: probe is `is_regular_file(.rsrc/N) ||
// is_regular_file(.finf/N)`, isHidden covers exactly ".rsrc"/".finf").
//
// The Executor driver materializes these sidecars when seeding/pushing
// records into the guest and folds guest-side sidecar writes back into
// the owning record's forks/macType fields. These helpers are the pure
// half: path mapping + FInfo encode/decode. Bun-tested; no VFS imports.

// FInfo (classic, big-endian): fdType(4) fdCreator(4) fdFlags(2)
// fdLocation(2+2: v,h) fdFldr(2) = 16 bytes.
export const FINFO_SIZE = 16;

export interface FinderInfo {
  macType: string;
  macCreator: string;
  finderFlags: number;
}

export function encodeFInfo(info: FinderInfo): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(FINFO_SIZE);
  for (let i = 0; i < 4; i++) {
    out[i] = (info.macType.charCodeAt(i) || 0x20) & 0xff;
    out[4 + i] = (info.macCreator.charCodeAt(i) || 0x20) & 0xff;
  }
  out[8] = (info.finderFlags >> 8) & 0xff;
  out[9] = info.finderFlags & 0xff;
  return out;
}

export function decodeFInfo(bytes: Uint8Array | null): FinderInfo | null {
  if (!bytes || bytes.length < 10) return null;
  const byteAt = (offset: number) => {
    const byte = bytes[offset];
    if (byte === undefined)
      throw new RangeError(`Finder info offset ${String(offset)} is out of range`);
    return byte;
  };
  const cc = (o: number) =>
    String.fromCharCode(byteAt(o), byteAt(o + 1), byteAt(o + 2), byteAt(o + 3));
  return {
    macType: cc(0),
    macCreator: cc(4),
    finderFlags: (byteAt(8) << 8) | byteAt(9),
  };
}

// "Sub/File" → { rsrc: "Sub/.rsrc/File", finf: "Sub/.finf/File" }.
// Paths are mirror-relative (no leading slash), matching the driver's
// bridge rels.
export function sidecarPathsFor(rel: string): { rsrc: string; finf: string } {
  const slash = rel.lastIndexOf("/");
  const dir = slash >= 0 ? rel.slice(0, slash + 1) : "";
  const base = slash >= 0 ? rel.slice(slash + 1) : rel;
  return { rsrc: `${dir}.rsrc/${base}`, finf: `${dir}.finf/${base}` };
}

// Inverse: is `rel` inside a `.rsrc`/`.finf` helper dir? Returns the
// owning file's rel + which sidecar kind, or null for ordinary paths.
// Only the DIRECT parent counts (that's how the guest lays them out);
// a bare ".rsrc"/".finf" dir itself returns kind "dir" so the caller
// can suppress mirroring it as a folder.
export function sidecarOwnerOf(
  rel: string,
): { owner: string; kind: "rsrc" | "finf" } | { kind: "dir" } | null {
  const parts = rel.split("/").filter(Boolean);
  const last = parts[parts.length - 1];
  if (last === ".rsrc" || last === ".finf") return { kind: "dir" };
  const parent = parts[parts.length - 2];
  if (parent !== ".rsrc" && parent !== ".finf") return null;
  const owner = [...parts.slice(0, -2), last].join("/");
  return { owner, kind: parent === ".rsrc" ? "rsrc" : "finf" };
}
