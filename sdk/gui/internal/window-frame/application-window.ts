import { calculatedLength } from "../widgets/widget.ts";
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
  viewportHeight,
  viewportWidth,
  type RepeatingGradientStop,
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
  if (options.mobile)
    frame
      .noBorder()
      .borderTop(transparentColor(), 0)
      .borderLeft(transparentColor(), 0)
      .borderRight(transparentColor(), 0)
      .shadow(transparentColor(), 0, 0, 0);
  if (options.dialog === "alert") {
    frame
      .minW(280)
      .maxW(440)
      .maxH(calculatedLength(viewportHeight(100), "subtract", px(32)));
  } else if (options.dialog === "resizable") {
    frame
      .minW(typeof options.minWidth === "number" ? options.minWidth : 280)
      .minH(typeof options.minHeight === "number" ? options.minHeight : 0)
      .maxW("none")
      .maxH("none");
  }
  if (options.sheet) {
    applySheetLayout(frame);
  } else if (options.mobile && options.dialog && options.dialog !== "floating") {
    frame
      .fixed()
      .inset(0)
      .w(percent(100))
      .h(percent(100))
      .minW(0)
      .minH(0)
      .maxW("none")
      .maxH("none");
  }
  const { titlebar, resizeHandle } = buildWindowChrome(options);
  if (titlebar) frame.append(titlebar);
  frame.append(body);
  registerWindowFrameNode(body, frame);
  if (resizeHandle) frame.append(resizeHandle);
  applyWindowGroupPresentation(frame, options);
  return frame;
}

/** A sheet stays within the working viewport, including prebuilt windows. */
export function applySheetLayout(frame: WindowFrameNode): void {
  frame
    .absolute()
    .maxW(calculatedLength(viewportWidth(100), "subtract", px(24)))
    .maxH(calculatedLength(viewportHeight(100), "subtract", px(24)));
}

/** Group role is mutable; preserve the controls so promotion can reveal them. */
export function applyWindowGroupPresentation(
  frame: WindowFrameNode,
  options: Pick<
    WindowFrameOptions,
    "group" | "groupLead" | "independentClose" | "mobile" | "mobileGroupStack"
  >,
): void {
  const subordinate = !!options.group && !options.groupLead;
  const frameHidden = !!options.mobile && subordinate && !options.mobileGroupStack;
  if (!!widgetKernel(frame).state.layout.hidden !== frameHidden) frame.hidden(frameHidden);
  for (const bar of frame.childNodes) {
    if (!(bar instanceof WindowTitleBar)) continue;
    for (const button of bar.childNodes) {
      if (!(button instanceof WinButton)) continue;
      const hidden =
        button.kind === "window-close"
          ? subordinate && !options.independentClose
          : (button.kind === "window-minimize" || button.kind === "window-maximize") && subordinate;
      if (!!widgetKernel(button).state.layout.hidden !== hidden) button.hidden(hidden);
    }
  }
}

/** Titlebar band height for a frame. The one source for chrome metrics. */
export function windowTitlebarHeight(options: WindowFrameOptions): number {
  if (options.noTitlebar || options.sheet) return 0;
  if (options.mobile) return options.dialog && options.dialog !== "floating" ? 44 : 0;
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
    titlebar: windowTitlebarHeight(options) === 0 ? null : buildTitlebar(options, isPaper, compact),
    resizeHandle: options.noResize || options.mobile ? null : buildResizeHandle(options),
  };
}

/** The titlebar's pin-stripes: 1px of nothing, then 1px of accent, running
 * up from the bottom of the bar's padding box (above its bottom rule), so the
 * row just above the rule is clear. Every renderer draws them from these
 * stops and that origin. */
export const TITLEBAR_STRIPES: readonly RepeatingGradientStop[] = [
  { color: transparentColor(), position: px(0) },
  { color: transparentColor(), position: px(1) },
  { color: accentColor(0.25), position: px(1) },
  { color: accentColor(0.25), position: px(2) },
];

function buildTitlebar(
  options: WindowFrameOptions,
  isPaper: boolean,
  compact: boolean,
): WindowTitleBar {
  const height = windowTitlebarHeight(options);
  const touchDialog = !!options.mobile && !!options.dialog && options.dialog !== "floating";
  const bar = new WindowTitleBar({ drag: !options.noActivate })
    .flexRow()
    .justify(isPaper ? "start" : "center")
    .relative()
    .boxBorder()
    .flexNone()
    .h(height)
    .padX(touchDialog ? 8 : isPaper ? 4 : 6)
    .borderBottom(accentColor(0.55))
    .repeatingLinearGradient(0, TITLEBAR_STRIPES);
  const buttonSize = compact ? 8 : 11;
  const buttonTop = (height - buttonSize) / 2;
  const gap = compact ? 10 : 14;
  const leftStart = compact ? 4 : 6;
  const buttons: WinButton[] = [];
  if (!options.noClose)
    buttons.push(new WinButton("close", touchDialog ? 36 : buttonSize, isPaper));
  if (!options.noMinimize) buttons.push(new WinButton("min", buttonSize));
  if (!options.noMaximize) buttons.push(new WinButton("max", buttonSize));
  buttons.forEach((button, index) => {
    button
      .absolute()
      .top(touchDialog ? 4.5 : buttonTop)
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
    .maxW(
      isPaper
        ? calculatedLength(percent(100), "subtract", px(32))
        : calculatedLength(percent(100), "subtract", px(100)),
    );
  if (touchDialog) title.h("auto").lineHeight(1.2).padY(4).padX(12);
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
  if (!options.noCollapse && !options.dialog && !isPaper) {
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
