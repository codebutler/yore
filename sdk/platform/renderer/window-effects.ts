// Closed window-effects seam. Policy supplies semantic window handles and
// value rectangles; the active renderer supplies native realization.

import { promiseFrom } from "../../std/promise.ts";
import type {
  WindowCloseEffect,
  WindowEffectDirection,
  WindowEffectRect,
  WindowEffectsHost,
  WindowWobbleGesture,
} from "./window-effects-contract.ts";
import type { Dispose } from "../../gui/widget-kernel.ts";

interface WindowEffectsRegistration {
  readonly host: WindowEffectsHost;
  readonly previous: WindowEffectsRegistration | null;
  active: boolean;
}

let installed: WindowEffectsRegistration | null = null;

const noop: WindowEffectsHost = {
  sheet: () => promiseFrom(() => false),
  hostsEnabled: () => false,
  flip: (_windows, _target, _direction, onComplete) => {
    onComplete();
  },
  genieMinimize: (_lead, _target, _members, _onComplete) => promiseFrom(() => false),
  genieRestore: (_lead, _target, _members, _onComplete) => promiseFrom(() => false),
  dissolve: () => {},
  reveal: () => promiseFrom(() => false),
  morphResize: (_window, apply) =>
    promiseFrom(() => {
      apply();
    }),
  wobble: () => null,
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

let desktopPlays: (() => boolean) | null = null;

/** Where each app is a process of its own, its windows' effects are the
 *  desktop's to play, not this renderer's: whether that desktop does. */
export function bindDesktopEffectsHost(plays: () => boolean): Dispose {
  if (desktopPlays) throw new Error("The desktop's window effects are already bound");
  desktopPlays = plays;
  return () => {
    if (desktopPlays === plays) desktopPlays = null;
  };
}

/** Whether windows here have effects: drawn by this renderer, or by the
 *  desktop the app runs on. */
export function windowEffectsAvailable(): boolean {
  return windowEffects().hostsEnabled() || (desktopPlays?.() ?? false);
}

export type {
  WindowCloseEffect,
  WindowEffectDirection,
  WindowEffectRect,
  WindowEffectsHost,
  WindowWobbleGesture,
};
