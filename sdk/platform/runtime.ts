// Runtime-context capability seam. Program modules use this instead of naming
// Window globals directly, keeping shared code usable in DOM-less test hosts.

export function hasDocumentRuntime(): boolean {
  return typeof window !== "undefined";
}
