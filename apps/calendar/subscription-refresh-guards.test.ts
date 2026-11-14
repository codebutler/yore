import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import { canCommitSubscription, settleSubscriptionRefresh } from "./subscription-refresh-guards.ts";

test("unsubscribe during a delayed remote read prevents the metadata write", async () => {
  const current = new Map([
    [
      "sub",
      { path: "/Home/Library/Calendar/Remote", subscription: { source: "/Neighbors/Host/a.ics" } },
    ],
  ]);
  let finishRead: () => void = () => {};
  const remoteRead = new Promise<void>((resolve) => {
    finishRead = resolve;
  });
  let wrote = false;
  const refresh = (async () => {
    await remoteRead;
    if (
      await canCommitSubscription(
        "sub",
        "/Home/Library/Calendar/Remote",
        () => current.get("sub"),
        () => fixturePromise(() => true),
      )
    )
      wrote = true;
  })();
  current.delete("sub");
  finishRead();
  await refresh;
  expect(wrote).toBe(false);
  current.set("sub", {
    path: "/Home/Library/Calendar/Remote",
    subscription: { source: "/Neighbors/Host/a.ics" },
  });
  expect(
    await canCommitSubscription(
      "sub",
      "/Home/Library/Calendar/Remote",
      () => current.get("sub"),
      () => fixturePromise(() => false),
    ),
  ).toBe(false);
});

test("a refresh failure is traced without rejecting its polling or watch caller", async () => {
  const failures: string[] = [];
  await settleSubscriptionRefresh(
    "sub",
    () => {
      return fixturePromise(() => {
        throw new Error("ENOENT");
      });
    },
    (id, error) => failures.push(`${id}:${String(error)}`),
  );
  expect(failures).toEqual(["sub:Error: ENOENT"]);
});
