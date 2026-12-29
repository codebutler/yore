// SMB / Windows / Samba file serving & neighbor browsing on Yore's virtual LAN.
//
// Any Windows (95/98/ME/NT4/2000/XP/10/11), Linux (`mount -t cifs` / Samba), or
// macOS guest attached to Yore's virtual LAN discovers this desktop via NBNS
// (UDP :137) and CIFS Browser (UDP :138), and mounts its shared folders over
// SMB 2.0.2–3.1.1 (TCP :445) or SMB1 / CIFS (TCP :445 and NetBIOS Session :139)
// as Guest, following the exact drop-box rule of sdk/system/sharing.ts.
//
// In the other direction, Windows and Linux/Samba guests on the virtual LAN
// appear in Filer ▸ Neighbors (and via `smb://` links) through SmbNeighbors.
// Online YoreNet peers also appear as read-only virtual SMB servers in Windows
// Network Neighborhood through SmbPeerGateway.
//
// Zero boot cost: shell/smb-trigger.ts loads this module lazily the first time
// a guest attaches to the virtual LAN (or when opening an `smb://` link).

import { property, type BusProperty } from "./bus.ts";
import { SMB_OFF, type SmbStatus } from "./smb/internal/service.ts";
import { smbWorkerTransport } from "./smb/internal/transport.ts";

export type { SmbClientInfo, SmbState, SmbStatus } from "./smb/internal/service.ts";

/** The SMB file server's state: off, starting, serving, error, or unavailable. */
export const smbStatus: BusProperty<SmbStatus> = property<SmbStatus>("yore.smb.status", SMB_OFF);

let started: Promise<{
  readonly filesBeingWritten: number;
  stored(): Promise<void>;
}> | null = null;

/**
 * Starts following the virtual LAN and sharing settings, serving SMB whenever
 * they allow it and registering Windows/Samba hosts in Filer ▸ Neighbors.
 *
 * Idempotent. Called lazily by shell/smb-trigger.ts once a guest attaches.
 */
export async function startSmb(): Promise<void> {
  await (started ??= import("./smb/internal/wiring.ts").then(({ wireSmb }) =>
    wireSmb((status) => {
      smbStatus.set(status);
    }),
  ));
}

/**
 * Asks before a change that would cut off an SMB guest's file copy in progress.
 * Returns true when no SMB guest is writing or the user chooses to proceed.
 */
export async function confirmSmbWritesStop(action: string): Promise<boolean> {
  const remote = smbWorkerTransport();
  if (remote) return remote.confirmSmbWritesStop(action);
  const status = smbStatus.get();
  if (!started || status.state !== "serving" || !status.clients.length) return true;
  const writing = (await started).filesBeingWritten;
  if (writing === 0) return true;
  const { confirmDialog } = await import("./dialog.ts");
  const what = writing === 1 ? "a file" : `${String(writing)} files`;
  return confirmDialog(
    `Another computer is still copying ${what} to “${String(status.serverName)}”. ${action} anyway? The copy will be incomplete.`,
    { title: action, okLabel: action, cancelLabel: "Cancel" },
  );
}

/**
 * Puts what SMB guests have written to files they still have open into those
 * files. That happens by itself soon after each write. Call it where the
 * program that runs a guest is about to go, once the guest is off.
 */
export async function storeSmbWrites(): Promise<void> {
  const remote = smbWorkerTransport();
  if (remote) await remote.storeSmbWrites();
  else await (await started)?.stored();
}
