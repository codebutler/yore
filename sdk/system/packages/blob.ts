// A package an app reads as a file rather than mounts: Machines hands a VM's
// install disc straight to the guest's drive. TypeScript-only: a script has the
// mounted disc. The installer is internal/install.ts.

export { ensurePackageFile } from "./internal/install.ts";
