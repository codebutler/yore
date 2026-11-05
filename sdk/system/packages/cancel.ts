// The error a package install throws when the user cancels the Setup wizard,
// for TypeScript apps that tell a cancel from a failure (`instanceof`). A
// script sees it as a `CANCELLED: …` error instead.

/** The user cancelled an install (a script sees `CANCELLED: …`). */
export class CancelError extends Error {
  pkgId: string;
  readonly code = "CANCELLED";
  constructor(pkgId: string) {
    super(`Install cancelled: ${pkgId}`);
    this.name = "CancelError";
    this.pkgId = pkgId;
  }
}
