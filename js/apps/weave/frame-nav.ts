// weave/frame-nav.ts — typed DOM driver for the preview iframe's form/link
// interception. The preview runs the page through `srcdoc`, which has no
// real URL, so an `<a href>` click goes nowhere and a `<form method=post>`
// submit silently fails — both need to be intercepted and routed into the
// request simulator instead. That's genuine raw-DOM work on a third party's
// (the iframe's) own document, the one thing the DOM-free view can't do
// itself, so it's a focused, named module wrapping the shared
// js/net-web/iframe-nav.js helper (also used by Surf) — view.ts drives it
// only through ContentFrame's opaque `.hostEl` handle, never a DOM type
// name. Note the no-DOM app gate still type-checks this file (it's reached
// transitively from view.ts, so tsconfig.nodom.json's "files" list doesn't
// exempt it) — the cast below is written to survive both that no-dom lib
// AND the root tsconfig's real dom lib, see the comment on IframeArg.

import { wireIframeNav } from "../../net-web/iframe-nav.ts";
import type { ContentFrame } from "../../../sdk/gui/toolkit.ts";

export interface FrameNavHandlers {
  onPost?: (fields: Record<string, string>, action: string) => void;
  onGet?: (fields: Record<string, string>, action: string) => void;
  onLink?: (href: string) => void;
}

// Derived structurally (never spells "HTMLIFrameElement") so this file
// type-checks identically under the root tsconfig.json (dom lib present —
// resolves to the real element type) and under tsconfig.nodom.json's
// no-dom lib, where the no-DOM app gate still reaches this file (it's
// imported by the DOM-free view.ts, so tsc type-checks it transitively
// regardless of tsconfig.nodom.json's "files" list) — there the unresolved
// JSDoc annotation degrades to `any`, so the cast below stays legal.
type IframeArg = Parameters<typeof wireIframeNav>[0];

/** @param frameEl the ContentFrame widget's opaque `.hostEl` handle. */
export function wireFrame(frame: ContentFrame, handlers: FrameNavHandlers): void {
  wireIframeNav(frame.__deprecated_el as IframeArg, handlers);
}
