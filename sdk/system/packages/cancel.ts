// The error a package install throws when the user cancels the Setup wizard,
// for TypeScript apps that tell a cancel from a failure (`instanceof`). A
// script sees it as a `CANCELLED: …` error instead.

/** The user cancelled an install (a script sees `CANCELLED: …`). */
export class CancelError extends Error {
  pkgId: string;
  readonly code = "CANCELLED";
  /** Other packages installed by a completed component selection that omitted pkgId. */
  readonly installed: readonly string[];
  constructor(pkgId: string, installed: readonly string[] = []) {
    super(`Install cancelled: ${pkgId}`);
    this.name = "CancelError";
    this.pkgId = pkgId;
    this.installed = installed;
  }
}
