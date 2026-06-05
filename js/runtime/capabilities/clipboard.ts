// pc-os/clipboard — copy/read text to/from the system clipboard from an app
// compartment. Host realm: navigator.clipboard runs here; a STRING crosses in,
// a BOOLEAN (or string) out — no host object crosses the membrane. Host APIs are
// reached via globalThis.* (the DOM-ban convention pc-os/theme + pc-os/storage
// use). Mirrors v1 legacy/clipboard.js copyText (navigator.clipboard.writeText,
// failures swallowed to a warn / falsy result — never a thrown exception).

interface ClipboardHost {
  navigator?: {
    clipboard?: {
      writeText?: (s: string) => Promise<void>;
      readText?: () => Promise<string>;
    };
  };
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const host = globalThis as ClipboardHost;

/**
 * Copy `text` to the system clipboard. Resolves `true` on success, `false` if
 * the host clipboard API is unavailable or the write is denied (no exception
 * crosses the membrane). Call from within a user-gesture handler (a click) so
 * the browser permits the write.
 */
export async function writeText(text: string): Promise<boolean> {
  const clip = host.navigator?.clipboard;
  if (!clip?.writeText) return false;
  try {
    await clip.writeText(String(text ?? ""));
    return true;
  } catch {
    return false;
  }
}

/**
 * Read text from the system clipboard. Resolves the string, or `""` if the API
 * is unavailable or read permission is denied. Many browsers gate clipboard
 * reads behind a permission prompt — treat `""` as "nothing available".
 */
export async function readText(): Promise<string> {
  const clip = host.navigator?.clipboard;
  if (!clip?.readText) return "";
  try {
    return await clip.readText();
  } catch {
    return "";
  }
}
