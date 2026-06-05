// pc-os/markdown — render markdown (or raw HTML) to a complete, themed document
// string for a sandboxed preview <iframe>. Host realm: the vendored `marked`
// (≈50KB) lazy-loads on first use (mirrors the CodeEditor's CodeMirror lazy
// load), the current theme tokens are resolved to concrete values, and the body
// is wrapped by the pure js/shared shell. INERT boundary: a string in, a string
// out — no host object crosses, so an unprivileged app compartment may consume
// it. Shared by Text's live preview; Page/Sheet/Viewer reuse the same seam.
import { color } from "/js/runtime/capabilities/theme.ts";
import { wrapMarkdownDoc } from "/js/shared/markdown.ts";

interface MarkedLike {
  parse(src: string): string;
}
let markedPromise: Promise<MarkedLike> | null = null;
function getMarked(): Promise<MarkedLike> {
  if (!markedPromise) markedPromise = import("/vendor/marked/marked.mjs").then((m) => m.marked);
  return markedPromise;
}

// The theme tokens the preview document references (js/shared/markdown.ts body
// CSS). Resolved to concrete values here because the sandboxed iframe is an
// opaque origin and cannot link css/tokens.css.
const PREVIEW_TOKENS = ["--c-fg", "--c-accent", "--bg-window", "--bg-input"];
function tokenCss(): string {
  return PREVIEW_TOKENS.map((v) => `${v}: ${color(v)}`).join("; ");
}

/** Options for {@link render}. `html: true` renders the source verbatim (a
 *  .html/.htm file) instead of running the markdown pass. */
export interface RenderOptions {
  html?: boolean;
}

/**
 * Render markdown — or raw HTML when `opts.html` — to a complete themed
 * document string ready to drop into an `<iframe sandbox="">` srcdoc. Resolves
 * once `marked` has loaded (first call only).
 */
export async function render(src: string, opts: RenderOptions = {}): Promise<string> {
  const body = opts.html ? (src ?? "") : (await getMarked()).parse(src ?? "");
  return wrapMarkdownDoc(body, tokenCss());
}
