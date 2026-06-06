// system-defaults — first-boot seeding for v2 (the going-forward, v2-scoped equivalent
// of legacy/system-defaults.js). Each seed is gated by its own localStorage version key
// so it runs once per version; bumping the version re-seeds on next boot, while user
// changes survive within a version. Called from boot AFTER the VFS is initialized.
//
// HOST REALM (js/runtime/boot): DOM + localStorage allowed, not sandboxed. Seeds write
// trusted records directly through /legacy/vfs — never through a compartment cap.

import { write, mkdir, appFolderIcon } from "/legacy/vfs/index.js";

const STICKIES_SEED_VERSION = "2";
const STICKIES_SEED_KEY = "cb.stickies-seed-version";

// The welcome sticky (verbatim v1 system-defaults.js seedStickies): a yellow note at
// /Home/Library/Stickies/Welcome. App-agnostic content — the Stickies app opens any
// existing notes on launch, so this is what a fresh desktop shows first.
const WELCOME_BODY = `welcome to pc.

poke around. start menu's
down there ↓

vibe-coded with claude code
by @codebutler`;

async function seedStickies(): Promise<void> {
  if (localStorage.getItem(STICKIES_SEED_KEY) === STICKIES_SEED_VERSION) return;
  try {
    // /Home/Library/Stickies is app-owned (Stickies mkdir's it on launch), but this
    // seed runs at boot BEFORE that launch — ensure the parent exists first (same icon
    // the app uses) or the write below ENOENTs on its missing parent.
    await mkdir("/Home/Library/Stickies", { icon: appFolderIcon("px-sticker") });
    await write("/Home/Library/Stickies/Welcome", {
      type: "note",
      creator: "stickies",
      body: WELCOME_BODY,
      x: 80,
      y: 80,
      w: 260,
      h: 220,
    });
    localStorage.setItem(STICKIES_SEED_KEY, STICKIES_SEED_VERSION);
  } catch (err) {
    console.warn("[system-defaults] stickies seed failed:", err);
  }
}

/**
 * Seed v2's first-boot defaults (host realm). Idempotent per version key — safe to call
 * on every boot. Failures are logged, never thrown (a seed fault must not abort boot).
 */
export async function seedSystemDefaults(): Promise<void> {
  await seedStickies();
}
