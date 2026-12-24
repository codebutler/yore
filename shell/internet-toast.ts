// The Internet uplink's dial toast. The uplink is on by default and dials its
// relay only when a guest first goes off-LAN (sdk/system/vnet.ts), so without
// this the first connection just waits, and an unreachable relay fails with
// nothing on screen. Same shape as YoreNet's connect toast
// (shell/tray/yorenet.ts): a progress toast while dialing, "Connected" when the
// relay answers, a notification with a way to Network settings when it does
// not.
//
// It follows vnet's state topic and nothing else. The topic string mirrors
// TOPIC_VNET_STATE: importing vnet.ts here would load the TCP/IP stack at boot,
// which boot.ts keeps lazy (the same reason it mirrors the enabled key).

import { on as busOn } from "../sdk/system/bus.ts";
import { notify, notifyProgress } from "../sdk/system/notify.ts";
import { openApp } from "../sdk/system/apps.ts";
import type { getStatus } from "../sdk/system/vnet.ts";

const TOPIC_VNET_STATE = "vnet:state";

type WanStatus = NonNullable<ReturnType<typeof getStatus>["wan"]>;
type Phase = WanStatus["phase"];

/** What the toast should do for one state change. */
export type DialToastEffect =
  | { kind: "none" }
  | { kind: "begin"; text: string }
  | { kind: "done"; text: string }
  | { kind: "dismiss" }
  | { kind: "fail"; text: string };

export interface DialToastState {
  /** The phase last seen (null: no uplink). */
  phase: Phase | null;
  /** A failure was reported since the last success; later dials stay quiet
   *  until one connects, so a guest retrying a dead relay is not a toast every
   *  ten seconds. */
  failed: boolean;
}

export const INITIAL_DIAL_TOAST: DialToastState = { phase: null, failed: false };

/** The pure step: the next state and the toast effect for an uplink status. */
export function dialToastStep(
  state: DialToastState,
  wan: Pick<WanStatus, "phase" | "dialFailed" | "label"> | null,
): { state: DialToastState; effect: DialToastEffect } {
  const phase = wan?.phase ?? null;
  if (phase === state.phase) return { state, effect: { kind: "none" } };
  if (!wan || phase === null) {
    // Uplink turned off or the network went down: start over.
    return { state: INITIAL_DIAL_TOAST, effect: { kind: "dismiss" } };
  }
  if (phase === "dialing") {
    return {
      state: { ...state, phase },
      effect: state.failed
        ? { kind: "none" }
        : { kind: "begin", text: `Connecting through ${wan.label}…` },
    };
  }
  if (phase === "ready") {
    return {
      state: { phase, failed: false },
      // A quiet redial (after a reported failure) showed no progress to finish.
      effect:
        state.phase === "dialing" && !state.failed
          ? { kind: "done", text: "Connected." }
          : { kind: "none" },
    };
  }
  // waiting or idle
  if (state.phase === "dialing" && wan.dialFailed) {
    return {
      state: { phase, failed: true },
      effect: state.failed
        ? { kind: "none" }
        : { kind: "fail", text: `Can’t reach the Internet. Check Network settings.` },
    };
  }
  return {
    state: { ...state, phase },
    effect: state.phase === "dialing" ? { kind: "dismiss" } : { kind: "none" },
  };
}

/** Starts following the uplink; returns the stop function. */
export function initInternetToast(): () => void {
  let state = INITIAL_DIAL_TOAST;
  let toast: ReturnType<typeof notifyProgress> | null = null;
  const dismiss = () => {
    toast?.dismiss();
    toast = null;
  };
  const off = busOn<ReturnType<typeof getStatus> | null | undefined>(TOPIC_VNET_STATE, (status) => {
    const step = dialToastStep(state, status?.wan ?? null);
    state = step.state;
    const effect = step.effect;
    switch (effect.kind) {
      case "begin":
        dismiss();
        toast = notifyProgress(effect.text, { title: "Internet" });
        break;
      case "done":
        toast?.done(effect.text);
        toast = null;
        break;
      case "fail":
        dismiss();
        notify(
          effect.text,
          { title: "Internet", timeout: 8000, actions: ["Network Settings"] },
          () => void openApp("settings-network"),
        );
        break;
      case "dismiss":
        dismiss();
        break;
    }
  });
  return () => {
    off();
    dismiss();
  };
}
