// In-memory Packages and Sync for tests: a two-package catalog whose
// installs and removals flip state (no downloads, no IndexedDB), and one
// synced folder that pauses and has an invite. Not imported by app code.

import { stub } from "../bindings/define.ts";
import { Packages } from "../generated/system/packages/Packages.ts";
import { Sync } from "../generated/system/sync/Sync.ts";
import type { PackageInfo } from "../../system/packages.ts";
import type { SyncShare } from "../../system/sync.ts";

/** One fake shelf: the catalog and the synced folders a test run sees. */
export interface TestShelf {
  readonly packages: PackageInfo[];
  readonly shares: SyncShare[];
  readonly bindings: [
    ReturnType<typeof stub<typeof Packages>>,
    ReturnType<typeof stub<typeof Sync>>,
  ];
  /** Puts the catalog and the synced folders back as they started (between
   *  tests), in place: whoever holds `packages` or `shares` sees it. */
  reset(): void;
}

export function createTestShelf(): TestShelf {
  const seedPackages: readonly PackageInfo[] = [
    {
      id: "omnia",
      title: "Omnia Reference",
      icon: "px-book",
      kind: "disc",
      bytes: 180_000_000,
      version: "4",
      state: "missing",
      installedVersion: null,
      owner: "omnia",
      ownerTitle: "Omnia",
      running: false,
    },
  ];
  const seedShares: readonly SyncShare[] = [
    {
      id: "share-1",
      name: "Recipes",
      localRoot: "/Home/Sync/Recipes",
      paused: false,
      lastSyncAt: null,
      isOwner: true,
    },
  ];
  const packages = seedPackages.map((p) => ({ ...p }));
  const shares = seedShares.map((x) => ({ ...x }));
  const at = (id: string) => {
    const i = packages.findIndex((p) => p.id === id);
    if (i < 0) throw new Error(`Packages: no package "${id}".`);
    return i;
  };
  const set = (id: string, patch: Partial<PackageInfo>) => {
    const i = at(id);
    packages[i] = { ...packages[i]!, ...patch };
  };
  return {
    packages,
    shares,
    reset() {
      packages.splice(0, packages.length, ...seedPackages.map((p) => ({ ...p })));
      shares.splice(0, shares.length, ...seedShares.map((x) => ({ ...x })));
    },
    bindings: [
      stub(Packages, {
        packages: () => packages.map((p) => ({ ...p })),
        install: ({ id }) => {
          set(id, { state: "current", installedVersion: packages[at(id)]!.version });
          return true;
        },
        remove: ({ id }) => {
          if (packages[at(id)]!.state === "missing") return false;
          set(id, { state: "missing", installedVersion: null });
          return true;
        },
      }),
      stub(Sync, {
        shares: () => shares.map((s) => ({ ...s })),
        setSharePaused: ({ id, paused }) => {
          const i = shares.findIndex((s) => s.id === id);
          if (i >= 0) shares[i] = { ...shares[i]!, paused };
        },
        invite: ({ id }) => `sync:join?s=secret-${id}&k=me`,
      }),
    ],
  };
}
