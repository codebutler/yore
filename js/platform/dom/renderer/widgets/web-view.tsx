// Webview — a functional sandboxed <iframe> for in-window page render (the Text
// markdown/html preview; later Surf, Quick Look). HOST REALM (js/platform/dom):
// an iframe is a real host node, so this realizes an inert Box and, on mount,
// builds the iframe inside it + hands the app an INERT controller (setSrcdoc —
// string in, void out; the iframe + its contentWindow never cross to the
// compartment).
//
// The iframe is SANDBOXED (default sandbox="" — no permissions, so scripts are
// neutralized): a markdown/html document's raw-HTML passthrough can't execute,
// which is exactly why v1 needs no separate sanitizer (legacy/markdown.js — the
// preview is rendered into a sandboxed iframe by both Text + Surf).
import { Box } from "/js/ui/primitives.ts";
import { onCleanup } from "solid";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import type { ElementSpec, StyleObject } from "/js/ui/types.ts";

/** The inert control handle a realized Webview yields — scalars/void only, so
 *  the host iframe never crosses the realm boundary. */
export interface WebviewController {
  /** Replace the iframe's document with `html` (written through srcdoc). */
  setSrcdoc(html: string): void;
}

export interface WebviewProps {
  /** Initial sandboxed document HTML (srcdoc). */
  srcdoc?: string;
  /** Sandbox token list; default "" (no permissions — scripts disabled). */
  sandbox?: string;
  /** Receives the inert controller once the iframe is mounted. */
  controllerRef?: (c: WebviewController) => void;
  style?: StyleObject;
}

const HOST_STYLE: StyleObject = {
  display: "block",
  width: "100%",
  height: "100%",
  minHeight: "0",
  overflow: "hidden",
};

export function Webview(props: WebviewProps): ElementSpec {
  let disposed = false;
  let frame: HTMLIFrameElement | null = null;
  onCleanup(() => {
    disposed = true;
    frame = null;
  });

  const host = <Box data-webview="" style={{ ...HOST_STYLE, ...props.style }} />;

  setMountHook(host, (el: HTMLElement) => {
    if (disposed) return;
    const iframe = el.ownerDocument.createElement("iframe");
    iframe.setAttribute("sandbox", props.sandbox ?? "");
    iframe.style.cssText = "width:100%;height:100%;border:0;display:block;background:transparent;";
    if (props.srcdoc != null) iframe.srcdoc = props.srcdoc;
    el.appendChild(iframe);
    frame = iframe;
    const controller: WebviewController = Object.freeze({
      setSrcdoc(html: string) {
        if (frame) frame.srcdoc = html;
      },
    });
    props.controllerRef?.(controller);
  });

  return host;
}
