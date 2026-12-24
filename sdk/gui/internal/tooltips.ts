// One tooltip per UI environment. Renderers report pointer boundaries and
// realize an ordinary retained surface; timing and placement are shared.
import { WidgetNode } from "../widget-kernel.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import type { UiEnvironment, UiMount } from "../../platform/ui-environment.ts";
import type { Rect, WidgetEvent, TooltipHoverObservation } from "../../platform/renderer/types.ts";
import { Z_LAYERS } from "../../platform/z-bands.ts";
import { floatingArea } from "./floating-layer.ts";
import { openedBy } from "./opened-by.ts";

const controllers = new WeakMap<UiEnvironment, TooltipController>();
const px = (value: number) => ({ unit: "px" as const, value });

export function tooltipPlacement(
  anchor: Rect,
  size: Rect,
  viewport: { width: number; height: number },
) {
  const margin = 4;
  const clamp = (value: number, extent: number, limit: number) =>
    Math.max(margin, Math.min(value, limit - extent - margin));
  const above = anchor.top - size.height - 6;
  return {
    left: clamp(anchor.left + (anchor.width - size.width) / 2, size.width, viewport.width),
    top: clamp(above < margin ? anchor.bottom + 6 : above, size.height, viewport.height),
  };
}

// Construct only when needed: the kernel also imports this policy module.
// This is the same retained surface primitive used by the fluent Surface API.
function tooltipSurface(text: string, width: number, hide: () => void): WidgetNode {
  return new (class extends WidgetNode {
    constructor() {
      super("surface");
      this.content({ surface: { shadow: true } });
      this.append(
        new (class extends WidgetNode {
          constructor() {
            super("text");
            this.content({ text });
            this.paint({
              typography: {
                family: "ui",
                size: 12,
                letterSpacing: 0.02,
                nowrap: true,
                ellipsis: true,
              },
            });
          }
        })(),
      );
      this.layout({
        position: "fixed",
        left: px(0),
        top: px(0),
        maxWidth: px(Math.max(0, Math.min(280, width - 8))),
        padding: { top: 3, bottom: 3, left: 8, right: 8 },
        zIndex: Z_LAYERS.tooltip,
        overflowX: "hidden",
      });
      this.paint({
        pointerEvents: "none",
        background: { token: "window" },
        foreground: { token: "foreground", opacity: 0.95 },
        border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.6 } },
        shadow: {
          offsetX: 1,
          offsetY: 1,
          blur: 0,
          spread: 0,
          color: { token: "accent", opacity: 0.25 },
        },
        typography: { family: "ui", size: 12, letterSpacing: 0.02, nowrap: true, ellipsis: true },
      });
      this.semantics({ role: "tooltip" });
      this.onOutsidePressEvent(hide);
    }
  })();
}

class TooltipController {
  target: WidgetNode | null = null;
  #cancel: (() => void) | null = null;
  #mount: UiMount | null = null;
  constructor(readonly environment: UiEnvironment) {
    environment.own(() => {
      this.hide();
    });
    environment.own(
      environment.services.geometry.subscribe(() => {
        this.hide();
      }),
    );
  }
  hide(): void {
    this.target = null;
    this.#cancel?.();
    this.#cancel = null;
    const mount = this.#mount;
    this.#mount = null;
    mount?.dispose();
  }
  enter(
    target: WidgetNode,
    current: () => boolean,
    hint?: NonNullable<TooltipHoverObservation["hint"]>,
  ): void {
    if (target === this.target && !hint) return;
    this.hide();
    this.target = target;
    this.#cancel = this.environment.services.scheduler.delay(350, () => {
      this.#cancel = null;
      const text = hint?.text ?? widgetKernel(target).state.content.tooltip;
      if (
        this.target !== target ||
        !current() ||
        !text ||
        this.environment.services.pointer?.coarse?.()
      ) {
        this.hide();
        return;
      }
      const viewport = this.environment.services.geometry.read();
      const anchor = hint?.bounds ?? target.measure();
      const surface = tooltipSurface(text, viewport.width, () => {
        this.hide();
      });
      openedBy(surface, target, Z_LAYERS.tooltip);
      const mount = this.environment.mount(surface);
      this.#mount = mount;
      try {
        mount.flush();
        // Inside the area it may lie in, in its own coordinates.
        const area = floatingArea(surface, this.environment, anchor);
        const inArea = tooltipPlacement(
          {
            ...anchor,
            left: anchor.left - area.left,
            right: anchor.right - area.left,
            top: anchor.top - area.top,
            bottom: anchor.bottom - area.top,
          },
          surface.measure(),
          area,
        );
        const placed = { left: inArea.left + area.left, top: inArea.top + area.top };
        widgetKernel(surface).layout({ left: px(placed.left), top: px(placed.top) });
        mount.flush();
      } catch (error) {
        this.hide();
        throw error;
      }
    });
  }
}

/** Called before public handlers so consuming a press cannot leave a tooltip up. */
export function observeTooltip(
  environment: UiEnvironment,
  event: WidgetEvent,
  target: WidgetNode,
  current: () => boolean,
): void {
  let controller = controllers.get(environment);
  if (
    (event.type === "pointer" && (event.phase === "down" || event.phase === "cancel")) ||
    event.type === "press" ||
    event.type === "outside-press"
  ) {
    controller?.hide();
    return;
  }
  if (event.type !== "pointer") return;
  if (event.phase === "leave" && controller?.target === target) controller.hide();
  if (
    event.phase !== "enter" ||
    event.buttons !== 0 ||
    event.pointerType === "touch" ||
    environment.services.pointer?.coarse?.() ||
    !widgetKernel(target).state.content.tooltip
  )
    return;
  if (!controller) {
    controller = new TooltipController(environment);
    controllers.set(environment, controller);
  }
  controller.enter(target, current);
}

/** Dismiss any active or pending hover tooltip in this environment (e.g. when a menu opens). */
export function dismissTooltip(environment: UiEnvironment): void {
  controllers.get(environment)?.hide();
}

/** A target or one of its ancestors changed or left its mounted lifetime. */
export function invalidateTooltip(node: WidgetNode): void {
  const environment = widgetKernel(node).environment;
  if (!environment) return;
  const controller = controllers.get(environment);
  for (let target = controller?.target; target; target = target.parent) {
    if (target === node) {
      controller?.hide();
      return;
    }
  }
}

/** Renderer subcontrols share the same environment controller as widgets. */
export function observeTooltipHint(
  environment: UiEnvironment,
  observation: TooltipHoverObservation,
  target: WidgetNode,
  current: () => boolean,
): void {
  let controller = controllers.get(environment);
  if (
    !observation.hint ||
    observation.hint.pointerType === "touch" ||
    environment.services.pointer?.coarse?.()
  ) {
    if (controller?.target === target) controller.hide();
    return;
  }
  if (!controller) {
    controller = new TooltipController(environment);
    controllers.set(environment, controller);
  }
  controller.enter(target, current, observation.hint);
}
