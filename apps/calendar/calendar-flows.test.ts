import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  applyLeaveChoice,
  joinLocation,
  pendingMenuItems,
  shareAfterConfirmation,
} from "./calendar-flows.ts";

test("dismiss and Cancel never leave or trash a shared calendar", async () => {
  const actions: string[] = [];
  const leave = () => {
    return fixturePromise(() => {
      actions.push("leave");
    });
  };
  const trash = () => {
    return fixturePromise(() => {
      actions.push("trash");
    });
  };
  await applyLeaveChoice(null, leave, trash);
  await applyLeaveChoice("Cancel", leave, trash);
  expect(actions).toEqual([]);
  await applyLeaveChoice("Keep Local", leave, trash);
  expect(actions).toEqual(["leave"]);
  await applyLeaveChoice("Move to Trash", leave, trash);
  expect(actions).toEqual(["leave", "leave", "trash"]);
});

test("share creation waits for a confirmed action", async () => {
  const actions: string[] = [];
  const link = () => {
    return fixturePromise(() => {
      actions.push("share");
      return "calendar:join";
    });
  };
  const send = () => {
    return fixturePromise(() => {
      actions.push("send");
    });
  };
  await shareAfterConfirmation(false, ["eli"], link, send);
  expect(actions).toEqual([]);
  await shareAfterConfirmation(true, ["eli"], link, send);
  expect(actions).toEqual(["share", "send"]);
});

test("pending calendars with a share can be left", () => {
  expect(pendingMenuItems(true)).toContain("Leave…");
  expect(pendingMenuItems(false)).toEqual([]);
});

test("an existing share outside Calendar is not reported as added", () => {
  expect(joinLocation("/Calendar/Family", "/Sync/Family", "/Calendar")).toBe("already-elsewhere");
  expect(joinLocation("/Calendar/Family-2", "/Calendar/Family", "/Calendar")).toBe("already-here");
});
