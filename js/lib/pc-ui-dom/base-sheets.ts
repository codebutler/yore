// Adopt the shared GLOBAL stylesheets into each app's per-window shadow root.
//
// WHY THIS EXISTS (Phase 1 visual-review finding): a shadow root only inherits
// :root custom properties (the tokens.css --c-* / --cursor-* vars and the UI
// font) across its boundary — SELECTOR-based rules do not cross. So css/base.css
// (the `input,textarea,select{font:VT323}` + form-control + .cb-* utility rules)
// and css/icons.css (the `.px-icon{ mask: var(--icon) }` + per-glyph
// `.px-<name>{ --icon: url(...) }` mask machinery) never reach widgets mounted
// in the shadow — which left every Icon glyph blank (window close/min/max
// controls invisible) and form controls falling back to Arial/UA chrome. This
// is the v2 equivalent of v1's app-styles.js `appBaseSheets()`, which the v2
// boot path never reimplemented.
//
// Host-realm (pc-ui-dom): touches fetch + CSSStyleSheet, runs outside the SES
// compartment. Sheets are fetched + parsed ONCE and shared (constructable
// stylesheets are cheap to adopt into many roots). `baseURL: /css/` makes the
// sheets' relative `url(../img/...)` resolve correctly no matter what path the
// document is served from. tokens.css + cursors.css are NOT adopted here — their
// :root custom properties already inherit through the boundary for free.

const GLOBAL_SHEET_HREFS = ["/css/base.css", "/css/icons.css"];

let cached: Promise<CSSStyleSheet[]> | null = null;

function loadSheets(): Promise<CSSStyleSheet[]> {
  const baseURL = new URL("/css/", location.href).href;
  return Promise.all(
    GLOBAL_SHEET_HREFS.map(async (href) => {
      const res = await fetch(href, { cache: "no-cache" });
      if (!res.ok) throw new Error(`base-sheets: failed to load ${href} (${res.status})`);
      const sheet = new CSSStyleSheet({ baseURL });
      await sheet.replace(await res.text());
      return sheet;
    }),
  );
}

// Adopt base.css + icons.css into `root`, PREPENDED before any sheets already
// adopted (none, in practice) and before the emotion instance's own <style>
// children — so widget emotion styles still win over the base defaults.
export async function adoptBaseSheets(root: ShadowRoot): Promise<void> {
  cached ??= loadSheets();
  const sheets = await cached;
  root.adoptedStyleSheets = [...sheets, ...root.adoptedStyleSheets];
}
