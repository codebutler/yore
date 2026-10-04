// Closed window-effects seam. Policy supplies semantic window handles and
// value rectangles; the active renderer supplies native realization.

import type {
  WindowCloseEffect,
  WindowEffectDirection,
  WindowEffectRect,
  WindowEffectsHost,
  WindowWobbleGesture,
} from "./window-effects-contract.ts";
import { windowEffectsCompositor } from "./dom/compositor.ts";
import type { Dispose } from "../../gui/widget-kernel.ts";

interface WindowEffectsRegistration {
  readonly host: WindowEffectsHost;
  readonly previous: WindowEffectsRegistration | null;
  active: boolean;
}

let installed: WindowEffectsRegistration | null = null;

const noop: WindowEffectsHost = {
  hostsEnabled: () => false,
  minimizeTarget: () => null,
  clearMinimizeTarget: () => {},
  flip: (_windows, _target, _direction, onComplete) => onComplete(),
  genieMinimize: async (_lead, _target, _members, _onComplete) => false,
  genieRestore: async (_lead, _target, _members, _onComplete) => false,
  dissolve: () => {},
  reveal: async () => false,
  morphResize: async (_window, apply) => apply(),
  wobble: () => null,
  compositor: windowEffectsCompositor,
};

export function registerWindowEffects(host: WindowEffectsHost): Dispose {
  const registration: WindowEffectsRegistration = { host, previous: installed, active: true };
  installed = registration;
  return () => {
    if (!registration.active) return;
    registration.active = false;
    if (installed !== registration) return;
    let previous = registration.previous;
    while (previous && !previous.active) previous = previous.previous;
    installed = previous;
  };
}

export function windowEffects(): WindowEffectsHost {
  return installed?.host ?? noop;
}

export type {
  WindowCloseEffect,
  WindowEffectDirection,
  WindowEffectRect,
  WindowEffectsHost,
  WindowWobbleGesture,
};
