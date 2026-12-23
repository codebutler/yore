// tools-discs.ts — the upstream Windows-guest tools ISOs offered directly from
// the running VM's "Insert CD" indicator (issue #641). Each row names a disc
// package (sdk/system/packages/internal/registry.ts) mirrored into R2 from its upstream: the
// manager fetches it on first insert via ensurePackageFile (Setup wizard →
// verify → persist under /Home/Library/packages/Discs), then hot-inserts the raw .iso
// bytes into the guest's optical drive on any backend that exposes insertCd. A
// Windows guest mounts virtio-win to install the qxl / virtio-net / virtio-blk
// drivers, spice-guest-tools to run stock spice-vdagent for guest↔browser
// clipboard, and VMware Tools to enable VMware's vmmouse absolute pointer.
//
// Pure data leaf (no DOM, no imports) so vm-view.ts (the CD menu labels) and
// index.ts (the insert handler) share ONE source of truth — registered in
// tsconfig.nodom.json alongside the rest of the app.

export interface ToolsDisc {
  /** disc-package id in sdk/system/packages/internal/registry.ts */
  pkgId: string;
  /** menu label in the CD indicator dropdown */
  label: string;
}

export const TOOLS_DISCS: ToolsDisc[] = [
  { pkgId: "virtio-win", label: "Insert VirtIO Drivers…" },
  { pkgId: "spice-guest-tools", label: "Insert SPICE Guest Tools…" },
  { pkgId: "vmware-tools", label: "Insert VMware Tools…" },
];
