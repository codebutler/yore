// Custom URL-scheme dispatcher. Apps claim a scheme by declaring it on
// their registry entry (e.g. `scheme: 'buddies'`) and exporting an
// `openUrl(url, parsed)` hook. Typing `buddies:xyz` in the Run dialog,
// clicking a `buddies:xyz` link in Write, or any other surface that
// routes through dispatchUrl() lands in that hook.
//
// Scheme → app id is a flat global namespace. Two apps can't both claim
// `chat:` — schemeIndex() warns on collision and keeps the first.
//
// Standard schemes (http(s), mailto, tel, file, javascript, data) are
// NOT special-cased here: apps may claim them. That's an in-tree
// decision, since it lets e.g. a Mail app intercept `mailto:` links
// from Write naturally.
//
// openUrl(url, parsed):
//   url    — a URL object if the input parsed (covers both opaque
//            `buddies:xyz` and authority `buddies://host/p` forms), or
//            the raw string if URL() rejected it.
//   parsed — { scheme, url, rest } where `rest` is everything after
//            the leading `scheme:`. Useful for apps that want a quick
//            payload string without URL-parsing it.
//
// Apps are responsible for showing/focusing their own window inside
// openUrl. The module is loaded before openUrl is called, so an app
// that isn't running yet still receives the URL on its first launch.

import { APPS, loadAppModule } from './app-registry.js';
import { alertDialog } from './dialog.js';

// RFC 3986 scheme grammar.
const SCHEME_RE = /^([a-z][a-z0-9+.\-]*):/i;

export function parseSchemeUrl(raw) {
  if (typeof raw !== 'string') return null;
  const m = SCHEME_RE.exec(raw);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  const rest = raw.slice(m[0].length);
  let url = null;
  try { url = new URL(raw); } catch {}
  return { scheme, url, rest };
}

function schemeIndex() {
  const idx = new Map();
  for (const [id, entry] of Object.entries(APPS)) {
    const decls = [].concat(entry.scheme || [], entry.schemes || []);
    for (const s of decls) {
      if (typeof s !== 'string' || !s) continue;
      const k = s.toLowerCase();
      const prior = idx.get(k);
      if (prior && prior !== id) {
        console.warn(`[url-schemes] "${k}:" claimed by both "${prior}" and "${id}"; "${prior}" wins`);
        continue;
      }
      idx.set(k, id);
    }
  }
  return idx;
}

export function appForScheme(scheme) {
  if (!scheme) return null;
  return schemeIndex().get(scheme.toLowerCase()) || null;
}

export function hasScheme(scheme) {
  if (!scheme) return false;
  return schemeIndex().has(scheme.toLowerCase());
}

export function listSchemes() {
  return [...schemeIndex().keys()];
}

// Route a `scheme:rest` string to its owning app. Returns true on a
// successful dispatch; false when nothing matched (callers can fall
// through to other dispatch chains, like Run's path/app/browser fallback).
// Surfaces a user-visible alert when a scheme parsed but no app claims it,
// or the owning app forgot to export openUrl.
export async function dispatchUrl(raw) {
  const parsed = parseSchemeUrl(raw);
  if (!parsed) return false;
  const appId = appForScheme(parsed.scheme);
  if (!appId) {
    alertDialog(`No app handles “${parsed.scheme}:” URLs.`, { title: 'Can’t open' });
    return false;
  }
  const mod = await loadAppModule(appId);
  if (typeof mod.openUrl !== 'function') {
    const label = APPS[appId]?.label || appId;
    alertDialog(
      `“${label}” claims “${parsed.scheme}:” but has no openUrl handler.`,
      { title: 'Can’t open' },
    );
    return false;
  }
  await mod.openUrl(parsed.url || raw, parsed);
  return true;
}
