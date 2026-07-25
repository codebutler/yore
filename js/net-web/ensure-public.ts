// ensure-public.ts — make sure net-web has something to serve.
//
// /Home/Site is the authoring tree (Weave); /Home/Library/Web/Public is what
// host.ts actually serves. system-defaults seeds Site at first boot, but Public
// was only filled when Weave opened (ensureSite) or the user hit Publish — so a
// fresh profile with Serving on returned ENOENT for every GET /.
//
// Idempotent: never overwrites an existing Public index. Prefer copying Site's
// index when present so authoring and deploy stay in sync until the first
// Publish. Leaf-safe under bun test (VFS calls only).

import { mkdir, stat, write, appFolderIcon } from "../vfs/index.ts";
import { SITE_ROOT, PUBLIC_ROOT } from "./config.ts";

const PUBLIC_INDEX = PUBLIC_ROOT + "/index.md";
const SITE_INDEX = SITE_ROOT + "/index.md";

const INDEX_NAMES = ["index.html", "index.htm", "index.md", "index.markdown"];

function fallbackBody(hostname: string): string {
  return `# Welcome to ${hostname}

You've reached my little corner of the in-world web. Thanks for surfing by!

Edit this page in **Weave**, then **Publish** so peers see your changes.
`;
}

/** Lazy — identity pulls network/keyboard; keep this module bun-testable. */
async function hostnameForSeed(): Promise<string> {
  try {
    const { getIdentitySync } = await import("../net-fs/identity.ts");
    return getIdentitySync()?.hostname || "MY-COMPUTER";
  } catch {
    return "MY-COMPUTER";
  }
}
/** True when Public already has a recognizable landing page. */
async function publicHasIndex(): Promise<boolean> {
  for (const name of INDEX_NAMES) {
    if (await stat(`${PUBLIC_ROOT}/${name}`).catch(() => null)) return true;
  }
  return false;
}

/**
 * Ensure PUBLIC_ROOT exists and has an index page.
 * @returns true if a seed write happened
 */
export async function ensurePublicIndex(): Promise<boolean> {
  try {
    await mkdir(PUBLIC_ROOT, { icon: appFolderIcon("px-globe") }).catch(() => {});
  } catch (err) {
    console.warn("[net-web] public mkdir failed:", err);
    return false;
  }
  if (await publicHasIndex()) return false;

  // Prefer the authoring tree's index so "never published" still matches Site.
  const site = (await stat(SITE_INDEX).catch(() => null)) as Record<string, unknown> | null;
  if (site && (site.type === "webpage" || site.type === "note") && typeof site.body === "string") {
    const payload: Record<string, unknown> = { ...site };
    for (const k of ["id", "path", "parent", "parentId", "writable", "modifiedAt", "name"]) {
      delete payload[k];
    }
    try {
      await write(PUBLIC_INDEX, payload);
      return true;
    } catch (err) {
      console.warn("[net-web] public seed from Site failed:", err);
    }
  }

  const hostname = await hostnameForSeed();
  try {
    await write(PUBLIC_INDEX, {
      type: "webpage",
      icon: "px-file-text",
      title: "Home",
      body: fallbackBody(hostname),
    });
    return true;
  } catch (err) {
    console.warn("[net-web] public starter write failed:", err);
    return false;
  }
}
