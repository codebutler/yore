import { defined as checkedInvariant } from "../invariants.ts";
// In-memory Packages and Sync for tests: a two-package catalog whose
// installs and removals flip state (no downloads, no IndexedDB), and one
// synced folder that pauses and has an invite. Not imported by app code.

import { stub } from "../bindings/define.ts";
import { Packages } from "../generated/system/packages/Packages.ts";
import { Sync } from "../generated/system/sync/Sync.ts";
import type { PackageInfo } from "../../system/packages.ts";
import type { SyncShare } from "../../system/sync.ts";
import { vfsFolder } from "../../system/files/internal/vfs-folders.ts";

/** One fake shelf: the catalog and the synced folders a test run sees. */
export interface TestShelf {
  readonly packages: PackageInfo[];
  readonly shares: SyncShare[];
  readonly bindings: [
    ReturnType<typeof stub<typeof Packages>>,
    ReturnType<typeof stub<typeof Sync>>,
  ];
  /** Adds a package the catalog offers, not installed (version "1"). */
  addPackage(id: string, title: string): void;
  /** Sets whether package `id` is installed: "current" (this version),
   *  "stale" (an older one) or "missing". */
  setPackageState(id: string, state: "missing" | "current" | "stale"): void;
  /** Adds a synced folder this desktop started, and answers it. */
  createShare(name: string, folder: string): SyncShare;
  /** Pauses or resumes syncing the folder `id`. */
  setSharePaused(id: string, paused: boolean): void;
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
      unavailableReason: null,
      published: true,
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
      localRoot: `${vfsFolder("sync")}/Recipes`,
      paused: false,
      online: true,
      lastSyncAt: null,
      isOwner: true,
      role: "read-write",
      offlineRelay: false,
      question: null,
      problems: [],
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
    packages[i] = { ...checkedInvariant(packages[i], "required packages[i]"), ...patch };
  };
  const shareAt = (id: string) => {
    const i = shares.findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`Sync: no synced folder "${id}".`);
    return i;
  };
  let shareSeq = seedShares.length;
  return {
    packages,
    shares,
    addPackage(id, title) {
      if (packages.some((p) => p.id === id))
        throw new Error(`Packages: "${id}" is already offered.`);
      packages.push({
        id,
        title,
        icon: "px-book",
        kind: "disc",
        bytes: 0,
        version: "1",
        state: "missing",
        unavailableReason: null,
        published: true,
        installedVersion: null,
        owner: null,
        ownerTitle: "—",
        running: false,
      });
    },
    setPackageState(id, state) {
      const p = checkedInvariant(packages[at(id)], "required packages[at(id)]");
      const installedVersion =
        state === "missing"
          ? null
          : state === "current"
            ? p.version
            : p.installedVersion !== null && p.installedVersion !== p.version
              ? p.installedVersion
              : "0";
      set(id, { state, installedVersion });
    },
    createShare(name, folder) {
      shareSeq += 1;
      const made: SyncShare = {
        id: `share-${String(shareSeq)}`,
        name,
        localRoot: folder,
        paused: false,
        online: true,
        lastSyncAt: null,
        isOwner: true,
        role: "read-write",
        offlineRelay: false,
        question: null,
        problems: [],
      };
      shares.push(made);
      return { ...made };
    },
    setSharePaused(id, paused) {
      const i = shareAt(id);
      shares[i] = { ...checkedInvariant(shares[i], "required shares[i]"), paused };
    },
    reset() {
      shareSeq = seedShares.length;
      packages.splice(0, packages.length, ...seedPackages.map((p) => ({ ...p })));
      shares.splice(0, shares.length, ...seedShares.map((x) => ({ ...x })));
    },
    bindings: [
      stub(Packages, {
        packages: () => packages.map((p) => ({ ...p })),
        install: ({ id }) => {
          set(id, {
            state: "current",
            installedVersion: checkedInvariant(packages[at(id)], "required packages[at(id)]")
              .version,
          });
          return true;
        },
        remove: ({ id }) => {
          if (checkedInvariant(packages[at(id)], "required packages[at(id)]").state === "missing")
            return false;
          set(id, { state: "missing", installedVersion: null });
          return true;
        },
      }),
      stub(Sync, {
        shares: () => shares.map((s) => ({ ...s })),
        setSharePaused: ({ id, paused }) => {
          const i = shares.findIndex((s) => s.id === id);
          if (i >= 0) shares[i] = { ...checkedInvariant(shares[i], "required shares[i]"), paused };
        },
        setShareOfflineRelay: ({ id, enabled }) => {
          const i = shares.findIndex((s) => s.id === id);
          if (i >= 0)
            shares[i] = {
              ...checkedInvariant(shares[i], "required shares[i]"),
              offlineRelay: enabled,
            };
        },
        devices: () => [],
        invite: ({ id, options }) =>
          options?.readOnly
            ? `sync:join?s=secret-${id}&k=me&r=ro`
            : `sync:join?s=secret-${id}&k=me`,
      }),
    ],
  };
}
