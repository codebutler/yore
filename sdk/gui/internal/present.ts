// A live widget (a film, a web page) over a whole screen, and back.
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import { Z_BANDS } from "./floating-layer.ts";
import { fillScreen } from "./full-screen.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Box } from "./widgets/box.ts";
import { Overlay } from "./widgets/overlay.ts";
import { fillLength, px, rgbColor, type Widget } from "./widgets/widget.ts";

/** Moves `widget` out of its window to fill the screen it is on, with `extras`
 *  under it, until Escape, the answer is run, or its place in the window goes.
 *  Then it is back there, as it was, and `ended` runs. */
export function present(
  widget: Widget,
  environment: UiEnvironment,
  extras: readonly Widget[],
  ended: () => void,
): () => void {
  const { parent } = widget;
  if (!parent) throw new Error("Only what is somewhere can fill the screen");
  const original = widgetKernel(widget).state.layout;
  const savedLayout = {
    width: original.width,
    height: original.height,
    minWidth: original.minWidth,
    minHeight: original.minHeight,
    maxWidth: original.maxWidth,
    maxHeight: original.maxHeight,
  };
  const placeholder = new Box();
  widgetKernel(placeholder).layout(savedLayout);
  parent.insert(placeholder, parent.childNodes.indexOf(widget));
  const stage = new Box().relative().grow().minH(0).wFull();
  const overlay = new Overlay({ dismissOnEscape: true })
    .z(Z_BANDS.dialog)
    .background(rgbColor(0, 0, 0))
    .flexCol()
    .children([stage, ...extras]);
  const leaveScreen = fillScreen(overlay, () => widget.measure());
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    leaveScreen();
    const destination = placeholder.parent;
    if (destination && widget.lifecycle !== "disposed") {
      widgetKernel(widget).layout(savedLayout);
      widget.flush();
      destination.insert(widget, destination.childNodes.indexOf(placeholder));
      // Adopt the live widget before closing its temporary renderer root.
      widget.flush();
    }
    placeholder.dispose();
    overlay.close();
    ended();
  };
  placeholder.own(close);
  overlay.onDismiss(close);
  try {
    overlay.open(environment);
    widgetKernel(widget).layout({
      width: fillLength(),
      height: fillLength(),
      minWidth: px(0),
      minHeight: px(0),
      maxWidth: undefined,
      maxHeight: undefined,
    });
    // Settle the old root's layout patches before the live peer changes owners.
    widget.flush();
    stage.child(widget);
    widget.flush();
  } catch (error) {
    close();
    throw error;
  }
  return close;
}
