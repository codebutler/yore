import { expect, test } from "bun:test";
import { dialToastStep, INITIAL_DIAL_TOAST, type DialToastState } from "./internet-toast.ts";

type Phase = "idle" | "dialing" | "ready" | "waiting";
const wan = (phase: Phase, dialFailed = false) => ({ phase, dialFailed, label: "Mercury (demo)" });

/** Feed a run of statuses through the step; return the effect kinds. */
function run(statuses: Array<ReturnType<typeof wan> | null>): string[] {
  let state: DialToastState = INITIAL_DIAL_TOAST;
  const kinds: string[] = [];
  for (const s of statuses) {
    const step = dialToastStep(state, s);
    state = step.state;
    if (step.effect.kind !== "none") kinds.push(step.effect.kind);
  }
  return kinds;
}

test("a first dial shows progress, then Connected", () => {
  expect(run([wan("idle"), wan("dialing"), wan("ready")])).toEqual(["begin", "done"]);
  const step = dialToastStep({ phase: "idle", failed: false }, wan("dialing"));
  expect(step.effect).toEqual({ kind: "begin", text: "Connecting through Mercury (demo)…" });
});

test("an unreachable relay reports once, not on every retry", () => {
  expect(
    run([
      wan("idle"),
      wan("dialing"),
      wan("waiting", true),
      wan("dialing", true),
      wan("waiting", true),
      wan("idle", true),
    ]),
  ).toEqual(["begin", "fail"]);
});

test("a success after a failure re-arms the toast", () => {
  expect(
    run([
      wan("dialing"),
      wan("waiting", true),
      wan("dialing", true),
      wan("ready"),
      wan("waiting"),
      wan("dialing"),
      wan("ready"),
    ]),
  ).toEqual(["begin", "fail", "begin", "done"]);
});

test("a drop after connecting is quiet; turning the uplink off clears the toast", () => {
  expect(run([wan("dialing"), wan("ready"), wan("waiting"), wan("idle")])).toEqual([
    "begin",
    "done",
  ]);
  expect(run([wan("dialing"), null])).toEqual(["begin", "dismiss"]);
});
