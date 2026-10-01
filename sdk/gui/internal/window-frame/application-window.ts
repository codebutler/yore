import {
  accentColor,
  buttonColor,
  foregroundColor,
  mixPaint,
  colorPaint,
  percent,
  px,
  rgbColor,
  transparentColor,
  type Widget,
} from "../widgets/widget.ts";
import type { WindowFrameOptions } from "../../../platform/renderer/window-frame-contract.ts";
import { WinButton } from "./frame-button.ts";
import {
  registerWindowFrameNode,
  WindowFrameNode,
  type WindowFrameNodeHooks,
} from "./frame-node.ts";
import { WindowResizeHandle } from "./resize-handle.ts";
import { WindowTitle } from "./title.ts";
import { WindowTitleBar } from "./title-bar.ts";
import { WindowTitleChevron } from "./title-chevron.ts";
import { WindowTitleIcon } from "./title-icon.ts";
import { WindowTitleLabel } from "./title-label.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

/**
 * Build the renderer-neutral chrome around a semantic Window's content.
 *
 * The frame — not the content — is the mounted root, so the returned node owns
 * the window's renderer identity while `body` (the Window itself) is simply its
 * content child, between the titlebar and the resize grip.
 */
export function buildApplicationWindow(
  body: Widget,
  options: WindowFrameOptions,
  hooks: WindowFrameNodeHooks,
): WindowFrameNode {
  const frame = new WindowFrameNode(hooks);
  widgetKernel(frame.flexCol()).content({ windowFrame: options });
  const { titlebar, resizeHandle } = buildWindowChrome(options);
  if (titlebar) frame.append(titlebar);
  frame.append(body);
  registerWindowFrameNode(body, frame);
  if (resizeHandle) frame.append(resizeHandle);
  return frame;
}

/** Titlebar band height for a frame. The one source for chrome metrics. */
export function windowTitlebarHeight(options: WindowFrameOptions): number {
  if (options.noTitlebar) return 0;
  return windowChromeCompact(options) ? 14 : 20;
}

function windowChromeCompact(options: WindowFrameOptions): boolean {
  return !!options.utility || options.paper === true || !!options.compact;
}

export interface WindowChrome {
  readonly titlebar: WindowTitleBar | null;
  readonly resizeHandle: WindowResizeHandle | null;
}

/**
 * The semantic chrome parts a frame draws around its content: titlebar (with
 * its controls and title pill) and the resize grip. Real windows and
 * `WindowFramePreview` both build their chrome here, so a change to the frame
 * reaches both.
 */
export function buildWindowChrome(options: WindowFrameOptions): WindowChrome {
  const isPaper = options.paper === true;
  const compact = windowChromeCompact(options);
  return {
    titlebar: options.noTitlebar ? null : buildTitlebar(options, isPaper, compact),
    resizeHandle: options.noResize ? null : buildResizeHandle(options),
  };
}

function buildTitlebar(
  options: WindowFrameOptions,
  isPaper: boolean,
  compact: boolean,
): WindowTitleBar {
  const height = windowTitlebarHeight(options);
  const bar = new WindowTitleBar({ drag: !options.noActivate })
    .flexRow()
    .justify(isPaper ? "start" : "center")
    .relative()
    .boxBorder()
    .flexNone()
    .h(height)
    .padX(isPaper ? 4 : 6)
    .borderBottom(accentColor(0.55))
    .repeatingLinearGradient(0, [
      { color: transparentColor(), position: px(0) },
      { color: transparentColor(), position: px(1) },
      { color: accentColor(0.25), position: px(1) },
      { color: accentColor(0.25), position: px(2) },
    ]);
  const buttonSize = compact ? 8 : 11;
  const buttonTop = (height - buttonSize) / 2;
  const gap = compact ? 10 : 14;
  const leftStart = compact ? 4 : 6;
  const buttons: WinButton[] = [];
  if (!options.noClose) buttons.push(new WinButton("close", buttonSize, isPaper));
  if (!options.noMinimize) buttons.push(new WinButton("min", buttonSize));
  if (!options.noMaximize) buttons.push(new WinButton("max", buttonSize));
  buttons.forEach((button, index) => {
    button
      .absolute()
      .top(buttonTop)
      .left(leftStart + index * gap);
    bar.child(button);
  });
  const title = widgetKernel(
    new WindowTitle()
      .inlineFlex()
      .gap(compact ? 2 : 4)
      .font("'VT323', monospace")
      .size(compact ? 11 : 16)
      .letterSpacing(0.05)
      .padX(isPaper ? 6 : 10)
      .h(compact ? 12 : 18)
      .lineHeight(compact ? "12px" : "18px")
      .foreground(isPaper ? accentColor() : foregroundColor(0.75)),
  )
    .paint({
      background: isPaper
        ? mixPaint(accentColor(), 0.22, rgbColor(255, 255, 255))
        : colorPaint(buttonColor()),
    })
    .maxW(isPaper ? "calc(100% - 32px)" : "calc(100% - 100px)");
  if (isPaper) {
    title.absolute().left("50%").noPointer();
    title.translate(percent(-50), px(0));
  }
  if (!options.document) title.uppercase();
  // documentTitle marks the pill so the frame can synthesize a click. Titlebar
  // pointerdown preventDefaults the native click, and only that marker gets a
  // replacement — a chevron without it never reaches onTitleClick.
  if (options.document || options.titleMenu) title.documentTitle();
  if (options.document && options.documentIcon)
    title.child(new WindowTitleIcon(options.documentIcon).flexNone());
  title.child(
    new WindowTitleLabel(options.label ?? options.name, options.labelSuffix).minW(0).ellipsis(),
  );
  if (options.document || options.titleMenu) title.child(new WindowTitleChevron().flexNone());
  bar.child(title);
  if (!options.noCollapse && !isPaper) {
    bar.child(
      new WinButton("collapse", buttonSize)
        .absolute()
        .top(buttonTop)
        .right(options.utility ? 4 : 6),
    );
  }
  return bar;
}

function buildResizeHandle(options: WindowFrameOptions): WindowResizeHandle {
  return new WindowResizeHandle()
    .absolute()
    .bottom(0)
    .right(0)
    .w(10)
    .h(10)
    .cursor(options.resizeY ? "ns-resize" : "nwse-resize")
    .z(10);
}
