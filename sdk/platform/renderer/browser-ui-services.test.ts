import { expect, test } from "bun:test";
import type { KeyDispatchResult } from "../keyboard.ts";
import { routeLocalThenDesktopKey } from "./browser-ui-services.ts";

const allowContinue: KeyDispatchResult = {
  nativeDefault: "allow",
  propagation: "continue",
};
const suppressContinue: KeyDispatchResult = {
  nativeDefault: "suppress",
  propagation: "continue",
};
const allowStop: KeyDispatchResult = { nativeDefault: "allow", propagation: "stop" };
const suppressStop: KeyDispatchResult = { nativeDefault: "suppress", propagation: "stop" };

test("browser routes a local host before desktop with a closed key disposition", () => {
  const calls: string[] = [];
  const route = (local: KeyDispatchResult, desktop: KeyDispatchResult) =>
    routeLocalThenDesktopKey(
      () => {
        calls.push("local");
        return local;
      },
      () => {
        calls.push("desktop");
        return desktop;
      },
    );

  expect(route(suppressContinue, allowContinue)).toEqual(suppressContinue);
  expect(calls.splice(0)).toEqual(["local", "desktop"]);
  expect(route(allowContinue, suppressStop)).toEqual(suppressStop);
  expect(calls.splice(0)).toEqual(["local", "desktop"]);
  expect(route(allowStop, suppressStop)).toEqual(allowStop);
  expect(calls.splice(0)).toEqual(["local"]);
  expect(route(suppressStop, allowContinue)).toEqual(suppressStop);
  expect(calls).toEqual(["local"]);
});
