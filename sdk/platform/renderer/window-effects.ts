// Closed window-effects seam. Policy supplies semantic window handles and
// value rectangles; the active renderer supplies native realization.

import type {
  WindowCloseEffect,
  WindowEffectDirection,
  WindowEffectRect,
  WindowEffectsHost,
  WindowRevealOptions,
  WindowWobbleGesture,
} from "./window-effects-contract.ts";
import { windowEffectsCompositor } from "../compositor.ts";

let installed: WindowEffectsHost | null = null;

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

export function registerWindowEffects(host: WindowEffectsHost): void {
  installed = host;
}

export function windowEffects(): WindowEffectsHost {
  return installed ?? noop;
}

export type {
  WindowCloseEffect,
  WindowEffectDirection,
  WindowEffectRect,
  WindowEffectsHost,
  WindowRevealOptions,
  WindowWobbleGesture,
};
