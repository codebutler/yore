import { Box, accentColor, windowColor, Text } from "../sdk/gui/toolkit.ts";
import type { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import type { BootCurtain, BootPresentation } from "../sdk/platform/boot-presentation.ts";
import { BOOT_LOOK, litSegments } from "../sdk/platform/renderer/boot-look.js";
import { widgetKernel } from "../sdk/gui/internal/widget-kernel-access.ts";
import { followScreen } from "../sdk/platform/screens.ts";
import { Z_LAYERS } from "../sdk/platform/z-bands.ts";

const px = (value: number) => ({ unit: "px", value }) as const;

/** The ruler ticks down one side of the curtain. */
function ticks(side: "left" | "right"): Box {
  const t = BOOT_LOOK.ticks;
  const box = new Box()
    .absolute()
    .top(t.verticalInset)
    .bottom(t.verticalInset)
    .w(t.width)
    .repeatingLinearGradient(180, [
      { color: accentColor(t.accentOpacity), position: px(0) },
      { color: accentColor(t.accentOpacity), position: px(1) },
      { color: windowColor().withOpacity(0), position: px(1) },
      { color: windowColor().withOpacity(0), position: px(t.periodPx) },
    ]);
  return side === "left" ? box.left(t.inset) : box.right(t.inset);
}

/** What the curtain is drawn on: the wash and its scanlines. */
function backdrop(): Box {
  const { wash, scanlines } = BOOT_LOOK;
  const half = scanlines.periodPx / 2;
  const clear = windowColor().withOpacity(0);
  const line = accentColor(scanlines.accentOpacity);
  return new Box()
    .absolute()
    .inset(0)
    .noPointer()
    .background(windowColor())
    .linearGradient(wash.angleDegrees, [
      { color: accentColor(wash.accentOpacity), position: 0 },
      { color: windowColor(), position: 100 },
    ])
    .child(
      new Box()
        .absolute()
        .inset(0)
        .noPointer()
        .repeatingLinearGradient(0, [
          { color: clear, position: px(0) },
          { color: clear, position: px(half) },
          { color: line, position: px(half) },
          { color: line, position: px(scanlines.periodPx) },
        ]),
    );
}

/** The curtain at rest, with nothing written on it: what a login lies on. */
export const curtainBackdrop = (): Box => backdrop().children([ticks("left"), ticks("right")]);

/** Retained realization of the host's boot overlay, in the same look as the
 * page's early curtain (BOOT_LOOK). Login and actions remain the same
 * toolkit windows on both renderers. */
export function createRetainedBootPresentation(
  environment: UiEnvironment,
): BootPresentation & { dispose(): void } {
  const curtains = new Map<
    BootCurtain,
    { unmount(): void; readout: Box; label: Text; segments: Box[] }
  >();
  function mountBootCurtain(): BootCurtain {
    const token: BootCurtain = { kind: "boot-curtain" };
    const { title, bar, label: l } = BOOT_LOOK;
    const segments = Array.from({ length: bar.segments }, () =>
      new Box().w(bar.width).h(bar.height).flexNone().border(accentColor(bar.borderOpacity)),
    );
    const label = new Text()
      .size(l.size)
      .letterSpacing(l.letterSpacing)
      .opacity(l.opacity)
      .textAlign("center")
      .maxW(l.maxWidth)
      .minH("1em");
    const readout = new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .items("center")
      .justify("center")
      .gap(BOOT_LOOK.readoutGap)
      .noPointer()
      .foreground(accentColor())
      .hidden(true)
      .children([
        ticks("left"),
        ticks("right"),
        new Text(title.text).size(title.size).letterSpacing(title.letterSpacing),
        new Box().flexRow().gap(bar.gap).children(segments),
        label,
      ]);
    const root = new Box()
      .fixed()
      .inset(0)
      .z(Z_LAYERS.curtain)
      .background(windowColor())
      .child(backdrop())
      .child(readout);
    const mount = environment.mount(root);
    const unfollow = followScreen((_, inset) => {
      widgetKernel(readout).layout({ inset });
    });
    curtains.set(token, {
      unmount: () => {
        unfollow();
        mount.unmount();
      },
      readout,
      label,
      segments,
    });
    return token;
  }
  return {
    mountBootCurtain,
    mountEnteringBootCurtain: mountBootCurtain,
    dismissBootCurtain(curtain) {
      const owner = curtains.get(curtain);
      curtains.delete(curtain);
      owner?.unmount();
    },
    setBootCurtainReadout(curtain, readout) {
      const owner = curtains.get(curtain);
      if (!owner) return;
      owner.readout.hidden(!readout);
      owner.label.text(readout?.label ?? "");
      const lit = readout ? litSegments(readout.fraction) : 0;
      owner.segments.forEach((segment, index) =>
        segment.background(index < lit ? accentColor(BOOT_LOOK.bar.onOpacity) : null),
      );
    },
    dispose() {
      for (const curtain of curtains.keys()) this.dismissBootCurtain(curtain);
    },
  };
}
