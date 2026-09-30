// The error a package install throws when the user cancels the Setup wizard,
// for TypeScript apps that tell a cancel from a failure (`instanceof`). A
// script sees it as a `CANCELLED: …` error instead.

export { CancelError } from "./internal/install.ts";
