/** Clipboard writes for native callers that must retain the host's exact completion.
 * Existing copyText/writeRaw helpers keep their best-effort permission policy.
 * An unbound host, or one without strict writes, throws synchronously.
 */
export { writeClipboardTextOrThrow as writeSystemClipboardOrThrow } from "../../platform/clipboard.ts";
