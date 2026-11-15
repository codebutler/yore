import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { presentProactiveTip } from "./proactive-present.ts";
import type { TipPresentation } from "./proactive-tips.ts";

function sampleTip(): TipPresentation {
  return {
    id: "offline-networked",
    text: "It looks like you're offline. Would you like to dial up?",
    choices: [
      { id: "open-network-status", label: "Open Network Status", action: { kind: "dismiss" } },
      { id: "dismiss", label: "Keep working offline", action: { kind: "dismiss" } },
    ],
  };
}

test("shows proactive tip balloon after speaking when speech is enabled", async () => {
  const order: string[] = [];
  await presentProactiveTip({
    driver: {
      speak: () => {
        return fixturePromise(() => {
          order.push("speak");
        });
      },
      showTipBalloon: () => {
        order.push("balloon");
      },
    },
    tip: sampleTip(),
    speak: true,
    onChoice: () => {},
  });
  expect(order).toEqual(["speak", "balloon"]);
});

test("still shows proactive tip balloon if speech fails", async () => {
  const order: string[] = [];
  let logged: unknown = null;
  await presentProactiveTip({
    driver: {
      speak: () => {
        return fixturePromise(() => {
          order.push("speak");
          throw new Error("voice failed");
        });
      },
      showTipBalloon: () => {
        order.push("balloon");
      },
    },
    tip: sampleTip(),
    speak: true,
    onChoice: () => {},
    onSpeakError: (error) => {
      logged = error;
    },
  });
  expect(order).toEqual(["speak", "balloon"]);
  expect(logged).toBeInstanceOf(Error);
});

test("shows proactive tip balloon immediately when speech is disabled", async () => {
  const order: string[] = [];
  await presentProactiveTip({
    driver: {
      speak: () => {
        return fixturePromise(() => {
          order.push("speak");
        });
      },
      showTipBalloon: () => {
        order.push("balloon");
      },
    },
    tip: sampleTip(),
    speak: false,
    onChoice: () => {},
  });
  expect(order).toEqual(["balloon"]);
});

test("does not restore a tip dismissed while speech is running", async () => {
  let finishSpeech: (() => void) | undefined;
  let pending = true;
  let shown = false;
  const presentation = presentProactiveTip({
    driver: {
      speak: () => new Promise<void>((resolve) => (finishSpeech = resolve)),
      showTipBalloon: () => {
        shown = true;
      },
    },
    tip: sampleTip(),
    speak: true,
    onChoice: () => {},
    isPending: () => pending,
  });

  pending = false;
  finishSpeech?.();
  await presentation;
  expect(shown).toBe(false);
});
