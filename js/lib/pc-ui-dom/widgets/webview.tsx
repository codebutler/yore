// Webview — the framed box chrome we own around a native <iframe> (spec §Widget
// catalog, "DOM-only"). v1 has NO dedicated webview component: an <iframe> is
// dropped in raw at three render sites —
//   js/apps/surf/template.html:19  + style.css:112  (.browser-frame: border 0,
//                                                     background var(--bg-window))
//   js/apps/text/template.html:8   + style.css:96   (.text-preview-frame: same)
//   js/quick-look.js:300           + cb-quick-look.css:152 (.cb-ql-frame: 1px
//                                                     accent/0.3, background white)
// — all full-bleed inside their window chrome, so the visible "frame" is really
// the surrounding window edge.
//
// matchTarget = CHROME-ONLY. The inner playing surface is the browser's native
// <iframe> (sandboxed page render) — its pixels are NOT comparable and are out
// of scope. What THIS widget owns — and what the chrome-only parity diff covers
// — is the empty framed box.
//
// FAITHFUL TO THE v1 WIDGET-GALLERY REFERENCE RENDER, not the raw app iframe:
// because an in-window iframe has no border of its own, the v1 gallery
// represents the webview chrome as a STANDALONE bordered frame
// (scripts/visual/widgets/v1-gallery/boot.js `webview(s)`):
//   width×height box, border 1px solid rgb(var(--c-accent) / 0.5),
//   background var(--bg-input), box-shadow inset 0 0 0 1px rgb(var(--c-accent)
//   / 0.12). Both galleries render this SAME representation so the diff is
//   apples-to-apples — this widget RE-CREATES it in style:{}.
//
// Emotion-only (the v2 CSS model): every visual is a `style:{}` on a primitive —
// NO `.cb-*` / `px-*` class hooks, NO adopting v1's css/*.css, token colors only
// (var(--bg-input), rgb(var(--c-accent) / α)). The v1 chrome is RE-CREATED
// here, not imported.
//
// HOST REALM (pc-ui-dom): it frames a native <iframe> at runtime, but the
// builder is PURE — it returns an inert ElementSpec (see
// js/lib/pc-ui/primitives/spec.ts), so the compartment gets plain DATA, no DOM.
import { Box } from "/js/lib/pc-ui/primitives.ts";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";

export interface WebviewProps {
  // Outer frame dimensions in px. v1's app frame flex-fills its window; the
  // v1 gallery reference (and so our sample) fixes a 240×160 box.
  width?: number;
  height?: number;
  style?: StyleObject;
}

export function Webview(props: WebviewProps = {}): ElementSpec {
  const width = props.width ?? 240;
  const height = props.height ?? 160;

  // The empty framed box, byte-matching the v1 gallery `webview(s)` render:
  // 1px accent/0.5 border + var(--bg-input) backdrop + an inset accent/0.12
  // hairline (the recessed-frame look). box-sizing: border-box so the border
  // is drawn INSIDE the given dimensions. The native <iframe> residual is left
  // to the host at mount time; the chrome-only diff covers this empty frame.
  return (
    <Box
      style={{
        width: `${width}px`,
        height: `${height}px`,
        boxSizing: "border-box",
        border: "1px solid rgb(var(--c-accent) / 0.5)",
        background: "var(--bg-input)",
        boxShadow: "inset 0 0 0 1px rgb(var(--c-accent) / 0.12)",
        overflow: "hidden",
        ...(props.style ?? {}),
      }}
    />
  ) as ElementSpec;
}
