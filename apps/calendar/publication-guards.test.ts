import { expect, test } from "bun:test";
import {
  safeSubscriptionFolderName,
  forgetPublication,
  reportCalendarAction,
  stalePublicationIds,
} from "./publication-guards.ts";

test("hostile calendar names cannot escape the subscription folder", () => {
  expect(safeSubscriptionFolderName("Evil/../Name\u0000")).toBe("Evil .. Name");
  expect(safeSubscriptionFolderName(".. ")).toBe("Subscribed Calendar");
  expect(safeSubscriptionFolderName("./\\")).toBe("Subscribed Calendar");
});

test("stopping publication forgets an already missing snapshot", async () => {
  const settings = {
    work: { path: "/Home/Shared/Calendars/Work.ics", detail: "full" as const, notes: false },
  };
  let saved = false;
  await forgetPublication(
    "work",
    settings,
    async () => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
    () => {
      saved = true;
    },
  );
  expect(settings).toEqual({});
  expect(saved).toBe(true);
});

test("calendar file actions report failures without rejecting", async () => {
  const messages: string[] = [];
  await reportCalendarAction(
    async () => {
      throw new Error("EEXIST: Calendars is a file");
    },
    (message) => {
      messages.push(message);
    },
  );
  expect(messages).toEqual(["EEXIST: Calendars is a file"]);
});

test("a successfully loaded folder list identifies orphaned publications", () => {
  expect(
    stalePublicationIds({ mine: {}, gone: {}, waiting: {} }, [
      { id: "mine" },
      { id: "pending:/Home/Library/Calendar/waiting", pending: true },
    ]),
  ).toEqual([]);
  expect(stalePublicationIds({ mine: {}, gone: {} }, [{ id: "mine" }])).toEqual(["gone"]);
});
