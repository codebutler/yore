/** OS clipboard mechanism. Permission refusals are values; unbound hosts are errors. */
export interface ClipboardHost {
  readText(): Promise<string | null>;
  /** The clipboard's rich (text/html) form, or null when it has none. A host
   *  that cannot read it leaves this out, and a Paste command pastes text. */
  readHtml?(): Promise<string | null>;
  writeText(text: string): Promise<boolean>;
  readImage(): Promise<Uint8Array | null>;
  writeImage(png: Uint8Array): Promise<boolean>;
}
let current: ClipboardHost | null = null;
export function bindClipboardHost(host: ClipboardHost): () => void {
  if (current) throw new Error("Clipboard host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}
/** Whether a host bound its clipboard, so a program may read and write it
 *  without a key press (the standard Edit commands ask before offering
 *  Copy, Cut and Paste). The native desktop binds none yet. */
export function clipboardHostBound(): boolean {
  return current !== null;
}
function host(): ClipboardHost {
  if (!current) throw new Error("Clipboard host is not bound");
  return current;
}
export async function writeClipboardText(text: string): Promise<boolean> {
  return host().writeText(text);
}
export async function readClipboardText(): Promise<string | null> {
  return host().readText();
}
/** The clipboard's text/html, or null (none, refused, or a host that reads text only). */
export async function readClipboardHtml(): Promise<string | null> {
  const bound = host();
  return bound.readHtml ? bound.readHtml() : null;
}
export async function writeClipboardImage(png: Uint8Array): Promise<boolean> {
  return host().writeImage(png);
}
export async function readClipboardImage(): Promise<Uint8Array | null> {
  return host().readImage();
}

export interface PortableLinkClipboardPolicy {
  readonly isInternal: (text: string) => boolean;
  readonly toExternal: (text: string) => string;
  readonly fromExternal: (text: string) => string | null;
  readonly onCopied: (text: string) => void;
}

// A standalone editor has no desktop URL namespace. The desktop installs its
// policy for its lifetime; hosts still own only byte transfer.
let policy: PortableLinkClipboardPolicy | null = null;
export function installPortableLinkClipboard(value: PortableLinkClipboardPolicy): () => void {
  if (policy) throw new Error("Clipboard policy is already installed");
  policy = value;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (policy === value) policy = null;
  };
}
export function prepareCopiedText(text: string): string {
  if (!policy) return text;
  policy.onCopied(text);
  const selected = text.trim();
  return policy.isInternal(selected) ? policy.toExternal(selected) : text;
}
export function preparePastedText(text: string): string {
  return policy?.fromExternal(text.trim()) ?? text;
}

export function prepareCopiedRichText(text: string, html: string): { text: string; html: string } {
  const out = prepareCopiedText(text);
  return {
    text: out,
    html:
      out === text
        ? html
        : out.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
  };
}
