// Adopt the single GLOBAL reset stylesheet (css/reset.css) into each app's
// per-window shadow root.
//
// THE CSS MODEL (v2): emotion-only. The ONLY selector-based global sheet is
// reset.css; tokens.css + cursors.css are :root custom properties that inherit
// across the shadow boundary for free. EVERYTHING else — widget chrome, layout,
// form-control look, icon masks — is a `style:{}` emotion hash on the widget.
//
// A shadow root only inherits :root custom properties + inherited properties
// (font-family, color, cursor) across its boundary; it does NOT inherit
// box-sizing / UA margins, and UA form controls override their own font/color
// (breaking inheritance). reset.css restores exactly those — nothing more. It
// deliberately does NOT carry v1's base.css `.cb-*` utilities / form-control
// styling or icons.css `.px-*` masks; those are emotion's job now (Icon emits
// style:{ maskImage, background:currentColor }; form widgets carry their own
// look). Adopting base.css + icons.css here was the v1 appBaseSheets() carry-over
// — removed, because it reintroduced the classname-styling path the v2 model
// forbids.
//
// Host-realm (pc-ui-dom): touches fetch + CSSStyleSheet, runs outside the SES
// compartment. The sheet is fetched + parsed ONCE and shared (one constructable
// stylesheet is cheap to adopt into many roots). `baseURL: /css/` makes any
// relative url(...) resolve regardless of the document's served path.

// Resolve RELATIVE to the document so it works under any deploy base (dev "/",
// prod "/pc/", PR preview "/pc/pr-preview/pr-N/") — a root-absolute "/css/…"
// would 404 off the origin root on a subpath. fetch() URLs aren't remapped by
// the page's import map, so resolve here against location.href.
const RESET_SHEET_HREF = new URL("css/reset.css", location.href).href;

let cached: Promise<CSSStyleSheet> | null = null;

function loadResetSheet(): Promise<CSSStyleSheet> {
  const baseURL = new URL("css/", location.href).href;
  return (async () => {
    const res = await fetch(RESET_SHEET_HREF, { cache: "no-cache" });
    if (!res.ok) throw new Error(`reset-sheet: failed to load ${RESET_SHEET_HREF} (${res.status})`);
    const sheet = new CSSStyleSheet({ baseURL });
    await sheet.replace(await res.text());
    return sheet;
  })();
}

// Adopt reset.css into `root`, PREPENDED before the emotion instance's own
// <style> children — so widget emotion styles always win over the reset.
export async function adoptResetSheet(root: ShadowRoot): Promise<void> {
  cached ??= loadResetSheet();
  const sheet = await cached;
  root.adoptedStyleSheets = [sheet, ...root.adoptedStyleSheets];
}
