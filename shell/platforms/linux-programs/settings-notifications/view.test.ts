import { expect, test } from "bun:test";
import type { Notice } from "../../../../sdk/platform/notices.ts";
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
