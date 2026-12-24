import { propertyAt } from "../std/record.ts";
// Custom URL-scheme dispatcher. Every app in the registry implicitly
// claims a scheme matching its id (so `notes:foo`, `paint:foo`,
// `mail:foo` all route to their respective apps for free). An app
// entry can also declare `scheme: 'name'` (or `schemes: [...]`) to
// claim additional / friendlier names — e.g. `serpent-app` claims
// `scheme: 'serpent'` to take the short name from its wallpaper twin.
//
// Apps that want to consume the URL payload export an `openUrl(url,
// parsed)` hook. Apps that don't get a default fall-through: the
// dispatcher just launches them (mod.show() for windowed apps,
// a question for visuals, since a link can come from anybody), so `notes:`
// opens Notes, `matrix:` offers the Matrix wallpaper, etc. No per-app code
// required.
//
// Scheme → app id is a flat global namespace. Explicit declarations
// win over implicit (id-based) claims; explicit collisions log a
// warning and the first declaration wins.
//
// Standard schemes (http(s), mailto, tel, file, javascript, data) are
// NOT special-cased here: apps may claim them. That's an in-tree
// decision, since it lets e.g. a Mail app intercept `mailto:` links
// from Write naturally.
//
// openUrl(url, parsed):
//   url    — a URL object if the input parsed (covers both opaque
//            `buzz:xyz` and authority `buzz://host/p` forms), or
//            the raw string if URL() rejected it.
//   parsed — { scheme, url, rest } where `rest` is everything after
//            the leading `scheme:`. Useful for apps that want a quick
//            payload string without URL-parsing it.
//
// Apps are responsible for showing/focusing their own window inside
// openUrl. The module is loaded before openUrl is called, so an app
// that isn't running yet still receives the URL on its first launch.

import { portableLinkBase } from "../platform/portable-link-base.ts";
import { APPS, loadAppModule, openApp, startApp } from "./apps.ts";
import { reportLaunchFailure } from "./apps/internal/launch-alert.ts";
import { alertDialog, confirmDialog } from "./dialog.ts";
import { urlsWorkerTransport } from "./urls/internal/transport.ts";

const VISUAL_KINDS = new Set(["wallpaper", "saver"]);

// RFC 3986 scheme grammar.
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;

export function parseSchemeUrl(raw: unknown) {
  if (typeof raw !== "string") return null;
  const m = SCHEME_RE.exec(raw);
  if (!m) return null;
  const schemePart = m[1];
  if (!schemePart) return null;
  const scheme = schemePart.toLowerCase();
  const rest = raw.slice(m[0].length);
  let url = null;
  try {
    url = new URL(raw);
  } catch {}
  return { scheme, url, rest };
}

// Two-pass build:
//   1. Explicit declarations from `scheme` / `schemes` registry fields.
//      Cross-app explicit collisions warn; first wins.
//   2. Implicit `scheme = id` claims fill the remaining slots. An id
//      whose name was already taken by an explicit declaration loses
//      silently — that's the whole point of letting `serpent-app` claim
//      `serpent:` from the wallpaper twin.
function schemeIndex() {
  const idx = new Map<string, string>();
  const explicit = new Set<string>();
  for (const [id, entry] of Object.entries(APPS)) {
    const decls = ([] as string[]).concat(entry.scheme || [], entry.schemes || []);
    for (const s of decls) {
      if (typeof s !== "string" || !s) continue;
      const k = s.toLowerCase();
      const prior = idx.get(k);
      if (prior && prior !== id) {
        console.warn(
          `[url-schemes] "${k}:" claimed by both "${prior}" and "${id}"; "${prior}" wins`,
        );
        continue;
      }
      idx.set(k, id);
      explicit.add(k);
    }
  }
  for (const id of Object.keys(APPS)) {
    const k = id.toLowerCase();
    if (explicit.has(k)) continue;
    if (idx.has(k)) continue;
    idx.set(k, id);
  }
  return idx;
}

/** The `file:///` URL of a VFS path. Opened, it shows the file in Filer,
 *  selected, and runs nothing: what a link in somebody's document may do. */
export function fileUrlForPath(absPath: string): string {
  const normalized = absPath.startsWith("/") ? absPath : `/${absPath}`;
  const encoded = normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `file://${encoded}`;
}

export function appForScheme(scheme: string) {
  if (!scheme) return null;
  return schemeIndex().get(scheme.toLowerCase()) || null;
}

export function hasScheme(scheme: string) {
  if (!scheme) return false;
  return schemeIndex().has(scheme.toLowerCase());
}

export function listSchemes() {
  return [...schemeIndex().keys()];
}

// Route a `scheme:rest` string to its owning app. Returns true on a
// successful dispatch; false when nothing matched (callers can fall
// through to other dispatch chains, like Run's path/app/browser fallback).
// Surfaces a user-visible alert when the input parsed as a scheme URL
// but no app claims it.
export async function dispatchUrl(raw: string) {
  const remote = urlsWorkerTransport();
  if (remote) return remote.dispatchUrl(raw);
  const unwrapped = fromExternalLink(raw);
  if (unwrapped) {
    // The web-link form is the address in it, with the same questions; one
    // that looks like another site's page first says what it is.
    if (!(await mayUnwrap(raw, unwrapped))) return true;
    raw = unwrapped;
  }
  const parsed = parseSchemeUrl(raw);
  if (!parsed) return false;
  return route(raw, parsed);
}

/**
 * Opens a web address in the program that opens web pages: for one that came
 * from outside (a post, a guest's output). It never reaches an app's own
 * scheme: an address of another scheme is refused, and the web form of an
 * internal URL (`#link=`) opens as the page it is.
 */
export async function openWebUrl(raw: string): Promise<boolean> {
  const remote = urlsWorkerTransport();
  if (remote) return remote.openWebUrl(raw);
  const parsed = parseSchemeUrl(raw);
  if (parsed?.scheme !== "http" && parsed?.scheme !== "https") return false;
  return route(raw, parsed);
}

/** Links made on the production site and in the native apps are Yore's too, on a
 *  preview or a local copy, whose own base is another. */
const PRODUCTION_LINK_BASE = "https://yore.computer/";

/** Whether `url` is a link this deployment or the production site made
 *  (`toExternalLink`), not a stranger's address with a `#link=` of its own: the
 *  base says who made it. */
function isOwnLink(url: URL): boolean {
  if (!url.hash.startsWith("#link=")) return false;
  const base = new URL(url);
  base.hash = "";
  return base.href === PRODUCTION_LINK_BASE || base.href === portableLinkBase();
}

/**
 * Opens a link the user clicked in a text, which may be a stranger's: a
 * document, a message, a stack's button. An internal URL goes to the app that
 * claims its scheme, as does the one inside a link Yore made; any other web
 * address opens as the page it is, whatever its `#link=` says. True when
 * something opened it.
 */
export async function openLinkUrl(href: string): Promise<boolean> {
  const remote = urlsWorkerTransport();
  if (remote) return remote.openLinkUrl(href);
  const url = URL.canParse(href) ? new URL(href) : null;
  const web = url?.protocol === "https:" || url?.protocol === "http:";
  return url && web && !isOwnLink(url) ? openWebUrl(url.href) : dispatchUrl(href);
}

type ParsedUrl = NonNullable<ReturnType<typeof parseSchemeUrl>>;

/** Hands `raw` to the app that claims its scheme. */
async function route(raw: string, parsed: ParsedUrl): Promise<boolean> {
  const appId = appForScheme(parsed.scheme);
  if (!appId) {
    // Screen modal: a yore: URL can be dispatched from anywhere (a link, a
    // script, the Run box) — there is no owning window.
    // The screen modal outlives this failed routing attempt.
    void alertDialog(`No app handles “${parsed.scheme}:” URLs.`, { title: "Can’t open" });
    return false;
  }
  const entry = propertyAt(APPS, appId);
  if (entry && VISUAL_KINDS.has(entry.kind)) {
    await offerVisual(appId, entry.kind, entry.label || appId);
    return true;
  }
  // A link is fired and forgotten (a click, the boot's invite link), so the
  // app that could not start or take the URL says so here; the rejection
  // still tells a caller that awaits it.
  let mod;
  try {
    mod = await loadAppModule(appId);
    if (typeof mod.openUrl === "function") {
      await mod.openUrl(parsed.url || raw, parsed);
      return true;
    }
  } catch (error) {
    // An app the catalog does not carry is refused, not failed (app-runtime.ts).
    if (entry) reportLaunchFailure({ id: appId, label: entry.label || appId }, error);
    throw error;
  }
  // Default: launch the app. Apps that need to consume the payload
  // export openUrl explicitly; this covers the "just open the app"
  // case so every registry entry participates for free. A launch reports
  // its own failure.
  if (entry?.kind === "app" && typeof mod.show === "function") {
    await openApp(appId);
    return true;
  }
  console.warn(
    `[url-schemes] "${parsed.scheme}:" → "${appId}" has no openUrl and no launch surface`,
  );
  return false;
}

/** A link names a wallpaper or a screen saver: it plays when the user agrees. */
async function offerVisual(id: string, kind: string, label: string): Promise<void> {
  const saver = kind === "saver";
  const yes = await confirmDialog(
    saver
      ? `Play the screen saver “${label}”?\n\nIt covers the screen until you press a key or click.`
      : `Show the wallpaper “${label}”?\n\nIt takes the place of the one on the desktop now.`,
    {
      title: saver ? "Play Screen Saver?" : "Show Wallpaper?",
      okLabel: saver ? "Preview" : "Show",
      defaultButton: "cancel",
    },
  );
  if (!yes) return;
  if (saver) {
    const { previewSaver } = await import("./screensaver.ts");
    previewSaver(id);
  } else await startApp(id);
}

/** Yore's own site, whose links every desktop opens (toExternalLink). */
const YORE_ORIGIN = "https://yore.computer";

/** Asks about a web link that names another site and opens an app here. */
async function mayUnwrap(link: string, inner: string): Promise<boolean> {
  const { host, origin } = new URL(link);
  if (origin === YORE_ORIGIN || origin === new URL(portableLinkBase()).origin) return true;
  const appId = appForScheme(parseSchemeUrl(inner)?.scheme ?? "");
  const app = (appId && propertyAt(APPS, appId)?.label) || "an app";
  return confirmDialog(
    `Open this link in ${app}?\n\nIt names the website ${host}, and carries an address for ${app}. Only open it when you know who wrote it.`,
    { title: "Open in App?", okLabel: "Open", defaultButton: "cancel" },
  );
}

// True when `raw` begins with a scheme this registry can route.
export function isInternalUrl(raw: string) {
  const parsed = parseSchemeUrl(raw);
  return !!parsed && hasScheme(parsed.scheme);
}

// Wrap an internal URL into a portable web link that boots this
// deployment and then routes the inner URL. Fragment-encoded so the
// payload never reaches the static server or the relays.
export function toExternalLink(internalUrl: string) {
  // Web URLs are already portable, even though Surf now claims their schemes.
  if (/^https?:\/\//i.test(internalUrl)) return internalUrl;
  const base = portableLinkBase();
  return `${base}#link=${encodeURIComponent(internalUrl)}`;
}

// Inverse of toExternalLink. Returns the inner internal URL, or null if
// `raw` isn't one of our wrappers or the payload isn't a routable
// internal URL (so unrelated #fragments are never mangled). A web address in
// a web address stays what it is: toExternalLink wraps none. Any site's address
// can carry one, so dispatchUrl asks about those that are not Yore's own.
export function fromExternalLink(raw: string) {
  if (typeof raw !== "string" || !/^https?:\/\//i.test(raw) || !URL.canParse(raw)) return null;
  const hash = raw.indexOf("#link=");
  if (hash === -1) return null;
  let inner;
  try {
    inner = decodeURIComponent(raw.slice(hash + "#link=".length));
  } catch {
    return null;
  }
  return isInternalUrl(inner) && !/^https?:/i.test(inner) ? inner : null;
}
