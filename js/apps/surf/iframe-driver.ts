// surf/iframe-driver.ts — the one DOM-owning module for Surf's iframe
// navigation. The view hands the ContentFrame widget's opaque host element
// over via `.hostEl()` (sdk/gui/toolkit.ts's ESCAPE HATCH); this module casts
// it to a real HTMLIFrameElement and wires js/net-web/iframe-nav.js's
// link/form interception — the genuine third-party DOM integration surf's
// zero-CSS toolkit view can't (and shouldn't) express itself.
//
// NOT listed in tsconfig.nodom.json (DOM types are legal here), but IS
// covered by the root tsconfig.json's strict `.ts` check like every other
// file under js/.

import { wireIframeNav } from "../../net-web/iframe-nav.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

export interface FrameNavHandlers {
  onLink: (href: string) => void;
  onPost: (fields: Record<string, string>) => void;
  onGet: (fields: Record<string, string>) => void;
}

/** Route in-page navigation (link clicks, POST/GET forms) through Surf. */
export function wireFrameNav(hostEl: Host, handlers: FrameNavHandlers): void {
  // This module is still pulled into the DOM-free apps' `tsconfig.nodom.json`
  // program (view.ts imports it), so it can't name a DOM lib type like
  // HTMLIFrameElement directly even though it's excluded from that config's
  // `files` list — check-app-nodom.mjs flags any diagnostic under js/apps/,
  // not just root files. `wireIframeNav`'s own JSDoc types the parameter as
  // HTMLIFrameElement; since it's a .js file (checkJs:false), that type name
  // is never checked here — only the local `unknown → cast` boundary matters.
  wireIframeNav(hostEl.node().raw as Parameters<typeof wireIframeNav>[0], handlers);
}

/** Show/hide the ContentFrame host (iframe) without naming DOM types in the view. */
export function setFrameDisplay(hostEl: unknown, display: string): void {
  const el = hostEl as { style?: { display?: string } } | null;
  if (el?.style) el.style.display = display;
}
