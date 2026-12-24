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
// CONNECTED MACS: the status lists each AFP session (the engine's session
// events). A change that ends them warns the Macs (the AFP shutdown alert,
// with why) and tells the user in a notice; Settings asks first, through
// confirmMacWritesStop(), only when a Mac is copying a file here.
//
// Debug: localStorage["yore.appletalk.debug"]="1" → `[appletalk]` lines for
// the whole pipeline and `yoreAppleTalk.dump()`.

import { property, type BusProperty } from "./bus.ts";
import { OFF, type AppleTalkStatus } from "./appletalk/internal/service.ts";
import { appleTalkWorkerTransport } from "./appletalk/internal/transport.ts";

export type { AppleTalkState, AppleTalkStatus } from "./appletalk/internal/service.ts";

/** The file server's state: off, starting, serving, error or unavailable, with its name, address and volumes. */
export const appleTalkStatus: BusProperty<AppleTalkStatus> = property<AppleTalkStatus>(
  "yore.appletalk.status",
  OFF,
);

let started: Promise<{
  readonly filesBeingWritten: number;
  stored(): Promise<void>;
}> | null = null;

/**
 * Starts following the LAN and sharing, serving whenever they allow it.
 *
 * Idempotent. The shell calls it once a guest first joins the LAN; the
 * engine, its worker and the virtual network module load only then.
 */
export async function startAppleTalk(): Promise<void> {
  await (started ??= import("./appletalk/internal/wiring.ts").then(({ wireAppleTalk }) =>
    wireAppleTalk((status) => {
      appleTalkStatus.set(status);
    }),
  ));
}

/**
 * Asks before a change that would cut off a Mac's copy in progress.
 *
 * Turning File Sharing off, changing the shared folders, renaming the
 * computer and turning the virtual network off all end every Mac's session
 * (the server restarts or stops; connected Macs are warned and the user gets
 * a notice either way). Only a file that is just being written suffers by
 * that, so only then is the user asked: true when nothing is being written to this
 * computer or the user chose to go ahead. Call it BEFORE making the change.
 *
 * @example
 * ```ts
 * import { confirmMacWritesStop } from "../../sdk/system/appletalk.ts";
 * if (await confirmMacWritesStop("Turn File Sharing Off")) {
 *   // …turn it off
 * }
 * ```
 */
export async function confirmMacWritesStop(action: string): Promise<boolean> {
  const remote = appleTalkWorkerTransport();
  if (remote) return remote.confirmMacWritesStop(action);
  const status = appleTalkStatus.get();
  if (!started || status.state !== "serving" || !status.macs.length) return true;
  const writing = (await started).filesBeingWritten;
  if (writing === 0) return true;
  const { confirmDialog } = await import("./dialog.ts");
  const what = writing === 1 ? "a file" : `${String(writing)} files`;
  return confirmDialog(
    `A Mac is still copying ${what} to “${String(status.serverName)}”. ${action} anyway? The copy will be incomplete.`,
    { title: action, okLabel: action, cancelLabel: "Cancel" },
  );
}

/**
 * Puts what Macs have written to files they still have open into those files.
 *
 * That happens by itself soon after each write. Call it where the program
 * that runs a Mac is about to go, once the Mac is off.
 */
export async function storeMacWrites(): Promise<void> {
  const remote = appleTalkWorkerTransport();
  if (remote) await remote.storeMacWrites();
  else await (await started)?.stored();
}
