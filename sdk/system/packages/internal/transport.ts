// Remote Packages transport installed inside an isolated app worker realm
// (#2703). On the main thread this stays null and packages.ts queries the
// package registry/installer directly; inside a worker it forwards package
// operations to main over the worker RPC channel.

import type { PackageInfo, PackageOptions } from "../../packages.ts";

export interface PackagesWorkerTransport {
  packages(): Promise<PackageInfo[]>;
  install(id: string, options?: PackageOptions): Promise<boolean>;
  remove(id: string, options?: PackageOptions): Promise<boolean>;
  ensureDisc(id: string, options?: PackageOptions): Promise<string>;
  ensurePackage(id: string, options?: PackageOptions): Promise<string | null>;
  ensureApp(appId: string, options?: PackageOptions): Promise<{ [id: string]: string }>;
}

let transport: PackagesWorkerTransport | null = null;

/** Install the remote packages transport for an app worker realm. */
export function setPackagesWorkerTransport(next: PackagesWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote packages transport, or null on the main thread. */
export function packagesWorkerTransport(): PackagesWorkerTransport | null {
  return transport;
}
