// AppleTalk file serving: this desktop appears in a classic Mac's Chooser.
//
// A Mac on the Yore LAN (Machines' System 7.5 on Basilisk II speaks EtherTalk
// Phase 2) that opens Chooser ▸ AppleShare sees this computer, by its
// computer name, as an AppleShare file server, and mounts each shared folder
// as a volume (Guest). What is offered is exactly what sdk/system/sharing.ts
// says for YoreNet neighbors: the computer name, File Sharing on or off, and
// the shared folders, with the same drop-box rule — a Mac reads everything and
// may add new files directly inside a shared folder, nothing more.
//
// The protocol engine is AfterTalk (AppleTalk + AFP in Swift), compiled to
// WebAssembly (vendor/aftertalk) and run in a worker that is one more station
// on the virtual LAN (vnet's host station port). The page side answers the
// server's volume calls from the VFS. Pieces, all under appletalk/internal/:
// wasm.ts (loader), station.ts (run loop), worker.ts + client.ts (the
// thread), volumes.ts + names.ts + types.ts (the volumes), service.ts (when
// it runs). Rules: .claude/rules/appletalk.md.
//
// WHEN IT RUNS: while the virtual network is on AND a guest is attached to it
// AND File Sharing is on with a shared folder AND the computer has a name.
// The shell starts following those only once a guest first attaches
// (shell/appletalk-trigger.ts), so a desktop that never runs a VM never loads
// the engine. A host without a virtual network (the native desktop) reports
// "unavailable", with the reason, and logs it.
//
// Not reported: which Macs are connected (the engine does not say yet).
//
// Debug: localStorage["yore.appletalk.debug"]="1" → `[appletalk]` lines for
// the whole pipeline and `yoreAppleTalk.dump()`.

import { property, type BusProperty } from "./bus.ts";
import { OFF, type AppleTalkStatus } from "./appletalk/internal/service.ts";

export type { AppleTalkState, AppleTalkStatus } from "./appletalk/internal/service.ts";

/** The file server's state: off, starting, serving, error or unavailable, with its name, address and volumes. */
export const appleTalkStatus: BusProperty<AppleTalkStatus> = property<AppleTalkStatus>(
  "yore.appletalk.status",
  OFF,
);

let started: Promise<void> | null = null;

/**
 * Starts following the LAN and sharing, serving whenever they allow it.
 *
 * Idempotent. The shell calls it once a guest first joins the LAN; the
 * engine, its worker and the virtual network module load only then.
 */
export function startAppleTalk(): Promise<void> {
  return (started ??= import("./appletalk/internal/wiring.ts").then(({ wireAppleTalk }) =>
    wireAppleTalk((status) => appleTalkStatus.set(status)),
  ));
}
