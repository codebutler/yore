import { Box, Para, accentColor, windowColor } from "../sdk/gui/toolkit.ts";
import type { UiEnvironment } from "../sdk/platform/ui-environment.ts";
import type { BootCurtain, BootPresentation } from "../sdk/platform/boot-presentation.ts";
import { Z_LAYERS } from "../sdk/platform/z-bands.ts";

/** Retained realization of the host's boot overlay. Login and actions remain
 * the same toolkit windows on both renderers. */
export function createRetainedBootPresentation(
  environment: UiEnvironment,
): BootPresentation & { dispose(): void } {
  const curtains = new Map<BootCurtain, { unmount(): void; label: Para }>();
  function mountBootCurtain(): BootCurtain {
    const token: BootCurtain = { kind: "boot-curtain" };
    const label = new Para().hidden(true).foreground(accentColor());
    const root = new Box()
      .fixed()
      .inset(0)
      .z(Z_LAYERS.curtain)
      .background(windowColor())
      .linearGradient(160, [
        { color: accentColor(0.4), position: 0 },
        { color: windowColor(), position: 100 },
      ])
      .flexCol()
      .items("center")
      .justify("center")
      .child(label);
    const mount = environment.mount(root);
    curtains.set(token, { unmount: () => mount.unmount(), label });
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
      curtains
        .get(curtain)
        ?.label.hidden(!readout)
        .text(readout ? `${readout.label} ${Math.round(readout.fraction * 100)}%` : "");
    },
    dispose() {
      for (const curtain of curtains.keys()) this.dismissBootCurtain(curtain);
    },
  };
}
