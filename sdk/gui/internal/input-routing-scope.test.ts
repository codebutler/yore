import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { describe, expect, spyOn, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import { UiKeyboard } from "../../platform/ui-keyboard.ts";
import {
  InputRoutingScope,
  type KeyOperationReceipt,
  type RootKeyRoute,
} from "./input-routing-scope.ts";
import { forgetBudgetWindow, windowBudget } from "../../platform/window-budget.ts";
import type { WidgetId } from "../../platform/renderer/types.ts";
import { currentKeyHold, deferKeyDefault, type KeyDeferral } from "./key-hold.ts";

const key = (kind: "down" | "up" = "down", repeat = false): KeyInput => ({
  kind,
  key: "Enter",
  code: "Enter",
  keyCode: 13,
  location: 0,
  repeat,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

const route = (
  name: string,
  calls: string[],
  response: WidgetEventResponse = { type: "ignored" },
): RootKeyRoute => ({
  alive: () => true,
  captureRoute: () => () => true,
  focusLost: () => {},
  focusGained: () => {},
  ownsFocus: () => true,
  focusEligible: () => true,
  restoreFocus: () => true,
  keyDefault: () => "none",
  keyAlive: () => true,
  replayKeyDefault: () => {},
  runDeferredCommands: () => false,
  publicKey: () => {
    calls.push(`${name}:public`);
    return response;
  },
  shortcut: () => {
    calls.push(`${name}:shortcut`);
    return { type: "ignored" };
  },
  rendererDefault: () => {
    calls.push(`${name}:default`);
    return { handled: true, response: { type: "ignored" }, nativeDefault: "allow" };
  },
  noFocusDefault: () => ({ handled: false, response: { type: "ignored" }, nativeDefault: "allow" }),
});

describe("InputRoutingScope", () => {
  for (const splitLead of [false, true])
    test(`a shortcut re-hold keeps Enter ahead of later typing (${splitLead ? "split lead" : "same root"})`, () => {
      const answers: KeyDeferral[] = [];
      const values: string[] = [];
      let value = "";
      const shortcut: RootKeyRoute["shortcut"] = (input) => {
        if (input.key === "Enter")
          answers.push(
            requiredFixtureValue(
              deferKeyDefault({ origin: "window" }),
              'sdk/gui/internal/input-routing-scope.test.ts requires deferKeyDefault({ origin: "window" })',
            ),
          );
        return { type: "ignored" };
      };
      const root: RootKeyRoute = {
        ...route("window", []),
        shortcut,
        keyDefault: (_id, input) => (input.key === "b" ? "replay" : "none"),
        publicKey: () => {
          answers.push(
            requiredFixtureValue(
              deferKeyDefault({ origin: "widget" }),
              'sdk/gui/internal/input-routing-scope.test.ts requires deferKeyDefault({ origin: "widget" })',
            ),
          );
          return { type: "ignored" };
        },
        replayKeyDefault: (_id, input) => {
          if (input.key === "b") value += "b";
          else if (input.key === "Enter") values.push(value);
        },
      };
      const scope = new InputRoutingScope();
      const lead = splitLead ? { ...route("lead", []), shortcut } : root;
      scope.focus.observe({ root, id: 7 }, true);
      scope.selectLead(lead);
      scope.dispatch(key());
      scope.dispatch({ ...key(), key: "b", code: "KeyB", inText: true });
      answers[0].answer("default");
      expect(answers).toHaveLength(3);
      answers[1].answer("default");
      answers[2].answer("default");
      expect(values).toEqual([""]);
      expect(value).toBe("b");
    });

  test("a deferred command runs when a TypeScript response prevents the hold", () => {
    let runs = 0;
    let answer: KeyDeferral | null = null;
    const readAnswer = (): KeyDeferral | null => answer;
    const root: RootKeyRoute = {
      ...route("window", []),
      publicKey: () => {
        answer = deferKeyDefault({ origin: "widget" });
        requiredFixtureValue(
          currentKeyHold(),
          "a deferred command runs when a TypeScript response prevents the hold requires currentKeyHold()",
        ).deferCommands();
        return { type: "prevent-default" };
      },
      runDeferredCommands: () => (++runs, true),
    };
    const scope = new InputRoutingScope();
    scope.focus.observe({ root, id: 7 }, true);
    scope.selectLead(root);
    scope.dispatch({ ...key(), key: "s", code: "KeyS", ctrl: true });
    requiredFixtureValue(
      readAnswer(),
      "a deferred command runs when a TypeScript response prevents the hold requires answer",
    ).answer("default");
    expect(runs).toBe(1);
  });
  test("TypeScript consume after a deferral stops replay and window commands", () => {
    const calls: string[] = [];
    let answer: KeyDeferral | null = null;
    const readAnswer = (): KeyDeferral | null => answer;
    const root: RootKeyRoute = {
      ...route("window", calls),
      publicKey: () => {
        answer = deferKeyDefault({ origin: "widget" });
        requiredFixtureValue(
          currentKeyHold(),
          "TypeScript consume after a deferral stops replay and window commands requires currentKeyHold()",
        ).deferCommands();
        return { type: "consume" };
      },
      replayKeyDefault: () => void calls.push("replay"),
      runDeferredCommands: () => (calls.push("command"), true),
    };
    const scope = new InputRoutingScope();
    scope.focus.observe({ root, id: 7 }, true);
    scope.selectLead(root);
    expect(scope.dispatch({ ...key(), key: "s", code: "KeyS", ctrl: true })).toMatchObject({
      handled: true,
      nativeDefault: "suppress",
    });
    requiredFixtureValue(
      readAnswer(),
      "TypeScript consume after a deferral stops replay and window commands requires answer",
    ).answer("default");
    expect(calls).toEqual(["window:default"]);
  });
  test("uses focused sibling, selected cluster lead, then focused renderer default", () => {
    const calls: string[] = [];
    const focused = route("sibling", calls);
    const lead = route("lead", calls);
    const scope = new InputRoutingScope();
    scope.focus.observe({ root: focused, id: 7 }, true);
    scope.selectLead(lead);
    expect(scope.dispatch(key())).toMatchObject({ handled: true, nativeDefault: "allow" });
    expect(calls).toEqual(["sibling:public", "lead:shortcut", "sibling:default"]);
  });

  test("an activated member hears a key before the group lead fallback", () => {
    const calls: string[] = [];
    const member: RootKeyRoute = {
      ...route("member", calls),
      rootKey: () => (calls.push("member:key"), { type: "ignored" }),
    };
    const lead = route("lead", calls);
    const scope = new InputRoutingScope();
    scope.selectLead(member, true, lead);
    scope.dispatch(key());
    expect(calls).toEqual(["member:key", "member:shortcut", "lead:shortcut"]);
  });

  test("a key consumed by the activated member never reaches the group lead", () => {
    const calls: string[] = [];
    const member: RootKeyRoute = {
      ...route("member", calls),
      shortcut: () => (calls.push("member:shortcut"), { type: "consume" }),
    };
    const scope = new InputRoutingScope();
    scope.selectLead(member, true, route("lead", calls));
    expect(scope.dispatch(key())).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(calls).toEqual(["member:shortcut"]);
  });

  test("a group lead's shortcut is charged to the lead, the rest to the focused window", () => {
    let now = Math.floor(performance.now());
    const calls: string[] = [];
    const focusedFrame = 9101 as WidgetId;
    const leadFrame = 9102 as WidgetId;
    const sibling = route("sibling", calls);
    const focused: RootKeyRoute = {
      ...sibling,
      budgetFrame: focusedFrame,
      publicKey: (...args) => {
        now += 2;
        return sibling.publicKey(...args);
      },
      rendererDefault: (...args) => {
        now += 3;
        return sibling.rendererDefault(...args);
      },
    };
    const lead: RootKeyRoute = {
      ...route("lead", calls),
      budgetFrame: leadFrame,
      shortcut: () => {
        now += 8;
        return { type: "ignored" };
      },
    };
    const scope = new InputRoutingScope();
    scope.focus.observe({ root: focused, id: 7 }, true);
    scope.selectLead(lead);
    const budget = windowBudget();
    const stop = budget.subscribe(() => {});
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    try {
      scope.dispatch(key());
      budget.endFrame();
      const leadKey = requiredFixtureValue(
        budget.read(leadFrame),
        "a group lead's shortcut is charged to the lead, the rest to the focused window requires budget.read(leadFrame)",
      ).byKind.key;
      const focusedKey = requiredFixtureValue(
        budget.read(focusedFrame),
        "a group lead's shortcut is charged to the lead, the rest to the focused window requires budget.read(focusedFrame)",
      ).byKind.key;
      expect(leadKey).toBe(8);
      expect(focusedKey).toBe(5);
    } finally {
      clock.mockRestore();
      stop();
      forgetBudgetWindow(focusedFrame);
      forgetBudgetWindow(leadFrame);
    }
  });

  test("public cancellation skips shortcut but reaches the closed default stage", () => {
    const calls: string[] = [];
    const focused = route("focused", calls, { type: "consume" });
    const scope = new InputRoutingScope();
    scope.focus.observe({ root: focused, id: 7 }, true);
    scope.selectLead(route("lead", calls));
    expect(scope.dispatch(key())).toMatchObject({ handled: true, nativeDefault: "suppress" });
    expect(calls).toEqual(["focused:public", "focused:default"]);
  });

  test("a selected lead receives no-focus Calculator keys", () => {
    const calls: string[] = [];
    const scope = new InputRoutingScope();
    scope.selectLead(route("calculator", calls));
    expect(scope.dispatch(key())).toMatchObject({ handled: false, nativeDefault: "allow" });
    expect(calls).toEqual(["calculator:shortcut"]);
  });

  test("keeps stop-propagation while allowing a compatible renderer default", () => {
    const calls: string[] = [];
    const focused = route("focused", calls, { type: "stop-propagation" });
    const scope = new InputRoutingScope();
    scope.focus.observe({ root: focused, id: 7 }, true);
    scope.selectLead(route("lead", calls));
    expect(scope.dispatch(key())).toEqual({
      handled: true,
      response: { type: "stop-propagation" },
      nativeDefault: "allow",
    });
    expect(calls).toEqual(["focused:public", "focused:default"]);
  });

  test("aborts shortcut/default when public dispatch invalidates the focused ancestry", () => {
    const calls: string[] = [];
    let epoch = 0;
    const focused = route("focused", calls);
    const changing: RootKeyRoute = {
      ...focused,
      captureRoute: () => {
        const captured = epoch;
        return () => epoch === captured;
      },
      publicKey: () => {
        calls.push("focused:public");
        epoch++;
        return { type: "ignored" };
      },
    };
    const scope = new InputRoutingScope();
    scope.focus.observe({ root: changing, id: 7 }, true);
    scope.selectLead(route("lead", calls));
    expect(scope.dispatch(key())).toMatchObject({ handled: false, nativeDefault: "suppress" });
    expect(calls).toEqual(["focused:public"]);
  });

  test("inactive routes cannot steal or clear a selected lead", () => {
    const calls: string[] = [];
    const selected = route("selected", calls);
    const inactive = route("inactive", calls);
    const scope = new InputRoutingScope();
    scope.selectLead(selected);
    scope.selectLead(inactive, false);
    scope.dispatch(key());
    expect(calls).toEqual(["selected:shortcut"]);
  });

  for (const nested of ["repeat", "up"] as const) {
    test(`nested ${nested} delivery leaves the outer journal live through exact cleanup`, () => {
      const keyboard = new UiKeyboard();
      const scope = new InputRoutingScope();
      const cancelled: string[] = [];
      let nestedOnce = false;
      let operations = 0;
      const focused: RootKeyRoute = {
        ...route("focused", []),
        publicKey: (_id, input) => {
          if (!nestedOnce && input.kind === "down" && !input.repeat) {
            nestedOnce = true;
            keyboard.dispatch(nested === "repeat" ? key("down", true) : key("up"));
          }
          return { type: "ignored" };
        },
        rendererDefault: (_id, _input, _response, _shortcut, journal) => {
          const name = `operation-${String(++operations)}`;
          let current = true;
          journal.own({
            current: () => current,
            cancel: () => {
              current = false;
              cancelled.push(name);
            },
          });
          return { handled: true, response: { type: "ignored" }, nativeDefault: "allow" };
        },
      };
      scope.focus.observe({ root: focused, id: 7 }, true);
      keyboard.pushRoute("semantic", (_identity, lease) => scope.captureSequence(lease), {
        tier: "semantic",
      });

      keyboard.dispatch(key());
      if (nested === "repeat") keyboard.cancelSequences();

      expect(cancelled).toEqual(["operation-1", "operation-2"]);
      expect(keyboard.activeSequenceCount).toBe(0);
      keyboard.dispose();
    });
  }

  test("throwing undefined remains a failed delivery and retires its exact operation", () => {
    const keyboard = new UiKeyboard();
    const scope = new InputRoutingScope();
    let cancelled = 0;
    const focused: RootKeyRoute = {
      ...route("focused", []),
      rendererDefault: (_id, _input, _response, _shortcut, journal) => {
        journal.own({
          current: () => true,
          cancel: () => cancelled++,
        });
        // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        throw undefined;
      },
    };
    scope.focus.observe({ root: focused, id: 7 }, true);
    keyboard.pushRoute("semantic", (_identity, lease) => scope.captureSequence(lease), {
      tier: "semantic",
    });

    let caught = false;
    let thrown: unknown = Symbol("not thrown");
    try {
      keyboard.dispatch(key());
    } catch (error) {
      caught = true;
      thrown = error;
    }
    expect(caught).toBe(true);
    expect(thrown).toBeUndefined();
    expect(cancelled).toBe(1);
    expect(keyboard.activeSequenceCount).toBe(0);
    keyboard.dispose();
  });

  test("a throwing receipt query cannot skip cancellation of later exact operations", () => {
    const scope = new InputRoutingScope();
    let laterCancelled = 0;
    const receipts: KeyOperationReceipt[] = [
      {
        current: () => {
          throw new Error("receipt query failed");
        },
        cancel() {},
      },
      {
        current: () => true,
        cancel: () => laterCancelled++,
      },
    ];
    const focused: RootKeyRoute = {
      ...route("focused", []),
      rendererDefault: (_id, _input, _response, _shortcut, journal) => {
        for (const receipt of receipts) journal.own(receipt);
        return { handled: true, response: { type: "ignored" }, nativeDefault: "allow" };
      },
    };
    scope.focus.observe({ root: focused, id: 7 }, true);
    const sequence = scope.captureSequence({ current: () => true, retire() {} });
    sequence.deliver(key());

    let thrown: unknown;
    try {
      sequence.cancel("host-cancelled");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors[0]).toEqual(new Error("receipt query failed"));
    expect(laterCancelled).toBe(1);
  });

  test("lead ABA during public delivery invalidates the captured route without shortcut fallthrough", () => {
    const keyboard = new UiKeyboard();
    const scope = new InputRoutingScope();
    const calls: string[] = [];
    const lead = route("lead", calls);
    const other = route("other", calls);
    let reenter = true;
    const focused: RootKeyRoute = {
      ...route("focused", calls),
      publicKey: () => {
        calls.push("focused:public");
        if (reenter) {
          reenter = false;
          scope.selectLead(other);
          scope.selectLead(lead);
        }
        return { type: "ignored" };
      },
    };
    scope.focus.observe({ root: focused, id: 7 }, true);
    scope.selectLead(lead);
    keyboard.pushRoute("semantic", (_identity, lease) => scope.captureSequence(lease), {
      tier: "semantic",
    });

    keyboard.dispatch(key());
    expect(calls).toEqual(["focused:public"]);
    keyboard.dispatch(key("up"));
    keyboard.dispatch(key());
    expect(calls).toEqual(["focused:public", "focused:public", "lead:shortcut", "focused:default"]);
    keyboard.cancelSequences();
    keyboard.dispose();
  });

  test("nested terminal completion followed by outer admission and invalidation finalizes local ownership", () => {
    const keyboard = new UiKeyboard();
    const scope = new InputRoutingScope();
    const initialLead = route("initial", []);
    const replacementLead = route("replacement", []);
    let nested = false;
    let invalidate = true;
    let cancelled = 0;
    const focused: RootKeyRoute = {
      ...route("focused", []),
      publicKey: (_id, input) => {
        if (!nested && input.kind === "down") {
          nested = true;
          keyboard.dispatch(key("up"));
        }
        return { type: "ignored" };
      },
      rendererDefault: (_id, input, _response, _shortcut, journal) => {
        if (input.kind === "down") {
          let current = true;
          journal.own({
            current: () => current,
            cancel: () => {
              current = false;
              cancelled++;
            },
          });
          if (invalidate) {
            invalidate = false;
            scope.selectLead(replacementLead);
          }
        }
        return { handled: true, response: { type: "ignored" }, nativeDefault: "allow" };
      },
    };
    scope.focus.observe({ root: focused, id: 7 }, true);
    scope.selectLead(initialLead);
    keyboard.pushRoute("semantic", (_identity, lease) => scope.captureSequence(lease), {
      tier: "semantic",
    });

    keyboard.dispatch(key());
    expect(cancelled).toBe(1);
    expect(keyboard.activeSequenceCount).toBe(0);

    keyboard.dispatch(key());
    expect(keyboard.activeSequenceCount).toBe(1);
    keyboard.cancelSequences();
    expect(cancelled).toBe(2);
    keyboard.dispose();
  });

  test("outer failure after nested terminal completion preserves the error and cleans late ownership", () => {
    const keyboard = new UiKeyboard();
    const scope = new InputRoutingScope();
    const failure = new Error("outer delivery failed");
    let nested = false;
    let cancelled = 0;
    const focused: RootKeyRoute = {
      ...route("focused", []),
      publicKey: (_id, input) => {
        if (!nested && input.kind === "down") {
          nested = true;
          keyboard.dispatch(key("up"));
        }
        return { type: "ignored" };
      },
      rendererDefault: (_id, input, _response, _shortcut, journal) => {
        if (input.kind === "up")
          return { handled: true, response: { type: "ignored" }, nativeDefault: "allow" };
        journal.own({
          current: () => true,
          cancel: () => cancelled++,
        });
        throw failure;
      },
    };
    scope.focus.observe({ root: focused, id: 7 }, true);
    keyboard.pushRoute("semantic", (_identity, lease) => scope.captureSequence(lease), {
      tier: "semantic",
    });

    expect(() => keyboard.dispatch(key())).toThrow(failure);
    expect(cancelled).toBe(1);
    expect(keyboard.activeSequenceCount).toBe(0);
    keyboard.cancelSequences();
    expect(cancelled).toBe(1);
    keyboard.dispose();
  });
});
