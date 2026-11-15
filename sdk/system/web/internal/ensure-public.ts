// ensure-public.ts — make sure net-web has something to serve.
//
// /Home/Site is the authoring tree (Spin); /Home/Library/Web/Public is what
// host.ts actually serves. system-defaults seeds Site at first boot, but Public
// was only filled when Spin opened (ensureSite) or the user hit Publish — so a
// fresh profile with Serving on returned ENOENT for every GET /.
//
// Idempotent: never overwrites an existing Public index. Prefer copying Site's
// index when present so authoring and deploy stay in sync until the first
// Publish. Leaf-safe under bun test (VFS calls only).

import { SITE_ROOT, PUBLIC_ROOT } from "../config.ts";

export interface PublicVfs {
  mkdir(path: string, opts?: { icon?: unknown }): Promise<unknown>;
  stat(path: string): Promise<Record<string, unknown> | null>;
  write(path: string, record: object): Promise<unknown>;
  appFolderIcon(inside: string): unknown;
}

async function defaultVfs(): Promise<PublicVfs> {
  // Keep this leaf module safe to import in headless tests. The VFS barrel is
  // browser-owned and eventually reaches keyboard.ts; callers only need it
  // when they actually seed the browser filesystem.
  return import("../../files.ts");
}

const PUBLIC_INDEX = PUBLIC_ROOT + "/index.md";
const SITE_INDEX = SITE_ROOT + "/index.md";

const INDEX_NAMES = ["index.html", "index.htm", "index.md", "index.markdown"];

function fallbackBody(hostname: string): string {
  return `# Welcome to ${hostname}

You've reached my little corner of the in-world web. Thanks for surfing by!

Edit this page in **Spin**, then **Publish** so peers see your changes.
`;
}

/** True when Public already has a recognizable landing page. */
export async function publicHasIndex(vfs?: PublicVfs): Promise<boolean> {
  const fs = vfs ?? (await defaultVfs());
  for (const name of INDEX_NAMES) {
    if (await fs.stat(`${PUBLIC_ROOT}/${name}`).catch(() => null)) return true;
  }
  return false;
}

// mkdir is not recursive — Public is /Home/Library/Web/Public, and only
// /Home/Library is seeded by VFS init. Spin's ensureSite used a local mkdirp;
// without the same here, write() fails and Serving stays ENOENT until Publish.
// Skip `/Home` itself — it's the userFS mount root (icon comes from mount
// xattrs). mkdir("/Home", { icon }) used to backfill via write("/") and mint
// a phantom empty-named child under ROOT (blank Filer row / Home>Home tree).
async function mkdirp(path: string, leafIcon: string, vfs: PublicVfs): Promise<void> {
  const parts = path.split("/").filter(Boolean);
  let acc = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined) throw new Error("Public folder path segment is missing");
    acc += "/" + part;
    if (acc === "/Home") continue;
    const icon = i === parts.length - 1 ? leafIcon : "px-folder";
    try {
      await vfs.mkdir(acc, { icon: vfs.appFolderIcon(icon) });
    } catch (e) {
      const message = (e as { message?: unknown } | null | undefined)?.message;
      // Preserve the legacy message coercion for filesystem error envelopes.
      // oxlint-disable-next-line typescript/no-base-to-string
      if (!String(message || "").includes("EEXIST")) {
        throw e;
      }
    }
  }
}

/**
 * Ensure PUBLIC_ROOT exists and has an index page.
 * @returns true if a seed write happened
 * @throws if Public still has no index after the attempt (so callers can retry)
 */
export async function ensurePublicIndex({
  hostname = "MY-COMPUTER",
  vfs,
}: { hostname?: string; vfs?: PublicVfs } = {}): Promise<boolean> {
  const fs = vfs ?? (await defaultVfs());
  try {
    await mkdirp(PUBLIC_ROOT, "px-globe", fs);
  } catch (err) {
    console.warn("[net-web] public mkdirp failed:", err);
    throw err;
  }
  if (await publicHasIndex(fs)) return false;

  // Prefer the authoring tree's index so "never published" still matches Site.
  const site = await fs.stat(SITE_INDEX).catch(() => null);
  if (site && (site.type === "webpage" || site.type === "note") && typeof site.body === "string") {
    const payload: Record<string, unknown> = { ...site };
    for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
      Reflect.deleteProperty(payload, k);
    }
    try {
      await fs.write(PUBLIC_INDEX, payload);
      return true;
    } catch (err) {
      console.warn("[net-web] public seed from Site failed:", err);
    }
  }

  try {
    await fs.write(PUBLIC_INDEX, {
      type: "webpage",
      icon: "px-file-text",
      title: "Home",
      body: fallbackBody(hostname),
    });
  } catch (err) {
    console.warn("[net-web] public starter write failed:", err);
    throw err;
  }

  if (!(await publicHasIndex(fs))) {
    throw new Error("[net-web] Public still has no index after seed");
  }
  return true;
}
