// WebviewSurface — the STATIC chrome representation of the Webview, used ONLY by
// the widget-gallery parity diff. The real Webview (pc-ui) mounts a live
// sandboxed <iframe>, whose page render the pixel-diff can't compare apples-to-
// apples, so the gallery renders this empty framed box instead — the same
// representation v1's gallery uses (scripts/visual/widgets/v1-gallery/boot.js
// `webview`). Emotion-only, token colors only. Pure inert-spec builder, no DOM.
import { Box } from "pc-ui";
import type { ElementSpec, StyleObject } from "pc-ui";

export interface WebviewSurfaceProps {
  width?: number;
  height?: number;
  style?: StyleObject;
}

export function WebviewSurface(props: WebviewSurfaceProps = {}): ElementSpec {
  const width = props.width ?? 240;
  const height = props.height ?? 160;
  // The empty framed box, byte-matching the v1 gallery `webview` render: 1px
  // accent/0.5 border + var(--bg-input) backdrop + an inset accent/0.12 hairline.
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
        ...props.style,
      }}
    />
  );
}
