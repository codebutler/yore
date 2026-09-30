// A package an app reads as raw bytes rather than mounts: Machines hands a
// VM's install disc straight to the guest's drive. TypeScript-only (a Blob
// does not cross to a script); the installer is internal/install.ts.

export { ensurePackageBlob } from "./internal/install.ts";
