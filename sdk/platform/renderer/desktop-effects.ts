import { promiseFrom } from "../../std/promise.ts";
import type { Dispose } from "../../gui/widget-kernel.ts";
export interface DesktopEffectsHost {
  enabled(): boolean;
  /** Capture and cover the outgoing desktop, then invoke each semantic switch
   * before capturing its face. False means no switch was performed. */
  cube(steps: number, advance: () => void): Promise<boolean>;
  warm(): void;
}
interface Registration {
  host: DesktopEffectsHost;
  previous: Registration | null;
  active: boolean;
}
let installed: Registration | null = null;
const disabled: DesktopEffectsHost = {
  enabled: () => false,
  cube: () => promiseFrom(() => false),
  warm: () => {},
};
export function desktopEffects(): DesktopEffectsHost {
  return installed?.host ?? disabled;
}
export function registerDesktopEffects(host: DesktopEffectsHost): Dispose {
  const owner: Registration = { host, previous: installed, active: true };
  installed = owner;
  return () => {
    if (!owner.active) return;
    owner.active = false;
    if (installed !== owner) return;
    let previous = owner.previous;
    while (previous && !previous.active) previous = previous.previous;
    installed = previous;
  };
}
