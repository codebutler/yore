import { expect, test } from "bun:test";
import type { Notice } from "../../../../sdk/platform/notices.ts";
import { createNoticeLog } from "../../linux-desktop/notice-log.ts";
import { programsOf } from "./view.ts";

const from = (program: string, programName: string): Notice => ({
  id: 1,
  program,
  programName,
  title: "",
  text: "",
  at: 0,
  shown: true,
});

test("a program that is off is listed though it said nothing since", () => {
  const settings = { quiet: false, muted: { mailer: "Mailer", chat: "Old name" } };
  expect(programsOf([from("chat", "Chat"), from("chat", "Chat")], settings)).toEqual([
    { program: "chat", name: "Chat" },
    { program: "mailer", name: "Mailer" },
  ]);
});

test("a long notification is kept short, and a program's name in its place", () => {
  const log = createNoticeLog();
  log.put({ ...from("x", "Evil\u202e\nname"), title: "t".repeat(500), text: "y".repeat(1e6) });
  const [kept] = log.all();
  expect(kept?.programName).toBe("Evil name");
  expect([kept?.title.length, kept?.text.length]).toEqual([201, 2001]);
});
