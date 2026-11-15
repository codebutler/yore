/** OS clipboard mechanism. Permission refusals are values; unbound hosts are errors. */
export interface ClipboardHost {
  readText(): Promise<string | null>;
  /** The clipboard's text and its rich (text/html) form, "" when it has
   *  none, read in ONE request (a browser may ask the user per read); null
   *  when the host would not give the text up. A host that cannot read the
   *  rich form leaves this out, and a Paste command pastes text. */
  readRich?(): Promise<{ readonly text: string; readonly html: string } | null>;
  writeText(text: string): Promise<boolean>;
  /** Optional exact host receipt: rejection is preserved rather than converted to false. */
  writeTextOrThrow?(text: string): Promise<void>;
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
/** Keeps the original host Promise and rejection for callers that own completion. */
export function writeClipboardTextOrThrow(text: string): Promise<void> {
  const bound = host();
  if (!bound.writeTextOrThrow)
    throw new Error("Clipboard host does not support strict text writes");
  return bound.writeTextOrThrow(text);
}
export async function readClipboardText(): Promise<string | null> {
  return host().readText();
}
/** The clipboard's text and text/html ("" when it has none) in one read;
 *  a host that reads text only gives its text and no html. Null when the
 *  host would not give the text up. */
export async function readClipboardRich(): Promise<{
  readonly text: string;
  readonly html: string;
} | null> {
  const bound = host();
  if (bound.readRich) return bound.readRich();
  const text = await bound.readText();
  return text === null ? null : { text, html: "" };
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
