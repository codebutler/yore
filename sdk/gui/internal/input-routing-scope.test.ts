import { describe, expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import { InputRoutingScope, type RootKeyRoute } from "./input-routing-scope.ts";

const key = (): KeyInput => ({
  kind: "down",
  key: "Enter",
  code: "Enter",
  keyCode: 13,
  location: 0,
  repeat: false,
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
});
