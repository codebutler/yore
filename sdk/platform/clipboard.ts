/** Multi-MIME clipboard snapshot exchanged across the OS clipboard boundary. */
export interface ClipboardData {
  readonly text?: string;
  readonly html?: string;
  /** Binary or extra MIME payloads keyed by canonical lowercase MIME type
   *  (e.g. `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/bmp`,
   *  `image/svg+xml`, `text/uri-list`). */
  readonly mimes?: Readonly<Record<string, Uint8Array>>;
}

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
  /** Optional rich text writer (`text/plain` + `text/html`). */
  writeRich?(text: string, html: string): Promise<boolean>;
  readImage(): Promise<Uint8Array | null>;
  writeImage(png: Uint8Array): Promise<boolean>;
  /** Reads all supported clipboard MIME types in ONE host request, or null
   *  when the host will not give any up. */
  readData?(): Promise<ClipboardData | null>;
  /** Replaces the clipboard with a multi-MIME payload in ONE host request. */
  writeData?(data: ClipboardData): Promise<boolean>;
  /** Copies a password, said to be one: a clipboard's history leaves it out,
   *  and nobody passes it on. */
  writeSecret?(text: string): Promise<boolean>;
  /** Takes a password `writeSecret` copied off the clipboard, unless something
   *  else was copied since. */
  forgetSecret?(): Promise<void>;
  /** Whether what is on the clipboard, whoever copied it, is said to be a
   *  password. A host that cannot tell leaves this out. */
  holdsSecret?(): Promise<boolean>;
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
export async function writeClipboardRich(text: string, html: string): Promise<boolean> {
  const bound = host();
  if (bound.writeRich) return bound.writeRich(text, html);
  return bound.writeText(text);
}
export async function writeClipboardImage(png: Uint8Array): Promise<boolean> {
  return host().writeImage(png);
}
export async function readClipboardImage(): Promise<Uint8Array | null> {
  return host().readImage();
}
/** Reads all supported clipboard representations (text, HTML, images, extra
 *  MIMEs) in one host call when the host supports it, falling back to image +
 *  rich/plain reads on simpler hosts. */
export async function readClipboardData(): Promise<ClipboardData | null> {
  const bound = host();
  if (bound.readData) return bound.readData();
  const [png, rich] = await Promise.all([
    bound.readImage().catch(() => null),
    bound.readRich
      ? bound.readRich().catch(() => null)
      : bound
          .readText()
          .then((text) => (text === null ? null : { text, html: "" }))
          .catch(() => null),
  ]);
  const text = rich?.text ? rich.text : undefined;
  const html = rich?.html ? rich.html : undefined;
  const mimes = png && png.byteLength > 0 ? { "image/png": png } : undefined;
  if (text === undefined && html === undefined && !mimes) return null;
  return {
    ...(text !== undefined ? { text } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(mimes ? { mimes } : {}),
  };
}
/** Writes a multi-MIME clipboard payload, delegating to `host.writeData` when
 *  available and otherwise falling back to PNG image, rich HTML, or plain text. */
export async function writeClipboardData(data: ClipboardData): Promise<boolean> {
  const bound = host();
  if (bound.writeData) return bound.writeData(data);
  const png = data.mimes?.["image/png"];
  if (png && png.byteLength > 0) return bound.writeImage(png);
  if (data.html && bound.writeRich) return bound.writeRich(data.text ?? "", data.html);
  if (data.text !== undefined) return bound.writeText(data.text);
  return false;
}

/** Copies a password; false where a clipboard cannot be told that it is one,
 *  and nothing is copied then. */
export async function writeClipboardSecret(text: string): Promise<boolean> {
  return (await host().writeSecret?.(text)) ?? false;
}
/** Takes that password off the clipboard, unless something else was copied
 *  since. */
export async function forgetClipboardSecret(): Promise<void> {
  await host().forgetSecret?.();
}
/** Whether what is on the clipboard is a password: only for the user to paste,
 *  never for a program to pass on by itself. */
export async function clipboardHoldsSecret(): Promise<boolean> {
  return (await host().holdsSecret?.()) ?? false;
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
