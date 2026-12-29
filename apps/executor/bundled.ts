// The classic Mac apps that come with Yore (vendor/executor/apps/*.bin). They
// are seeded into the Mac folder ONE TIME each, so the hub's Applications tab offers real
// apps next to the Browser out of the box. One-shot by per-app localStorage
// flag: deleting an app deletes it — that seed never resurrects. Adding a
// new bundled app just needs a new row here (and its own seed key) so
// existing installs still pick it up once.
//
//   TeachText — Apple's System 6 editor (from vendor/minivmac/System-6.0.8.dsk)
//   Flynn     — Telnet/Finger client (https://github.com/ecliptik/flynn);
//               the showcase for Executor's MacTCP `.IPP` veneer (#711)
//   MacPaint  — Bill Atkinson's bitmap editor (CHM / Gryphel 1.3 rebuild)
//   Geomys    — Gopher browser (https://github.com/ecliptik/geomys); another
//               MacTCP showcase next to Flynn
// `bpp` is a per-app boot override consulted when the Screen depth pref is
// "auto": MacPaint is a B&W screen-smasher that needs the screen-backed
// 1-bit path (#792) rather than the color default.

export interface BundledApp {
  name: string;
  bin: string;
  seedKey: string;
  bpp?: "1" | "32";
  previousSeedKeys?: string[];
  upgradeFromRsrcSha256?: string[];
}

export const BUNDLED_APPS: readonly BundledApp[] = [
  {
    name: "TeachText",
    bin: "TeachText.bin",
    // Legacy key from the TeachText-only seed — keep reading it so installs
    // that already got TeachText don't get a second copy under a new key.
    seedKey: "yore.executor.defaultAppsSeeded",
  },
  { name: "Flynn", bin: "Flynn.bin", seedKey: "yore.executor.seed.Flynn" },
  {
    name: "MacPaint",
    bin: "MacPaint.bin",
    seedKey: "yore.executor.seed.MacPaint",
    bpp: "1",
  },
  { name: "Geomys", bin: "Geomys.bin", seedKey: "yore.executor.seed.Geomys" },
  // Wallops — IRC client (https://jcs.org/wallops); MacTCP IRC showcase.
  // ISC. The Yore package defaults to the Buzz gateway instead of Libera.
  // Upgrade the exact prior seed in place, but preserve a deletion or a
  // user-supplied app with the same name. This is package migration metadata,
  // not an engine/host runtime carve-out.
  {
    name: "Wallops",
    bin: "Wallops.bin",
    seedKey: "yore.executor.seed.WallopsOriginalCode",
    previousSeedKeys: ["yore.executor.seed.WallopsBuzz", "yore.executor.seed.Wallops"],
    upgradeFromRsrcSha256: [
      "d19d505441df55818c7450d233d438e0e42b9be3d067916b4cf5ab1ae7d9612c",
      "a7332c039677e14ea756e390cef9db84a54ea916ede32ddef65f64e2215903f3",
    ],
  },
];
