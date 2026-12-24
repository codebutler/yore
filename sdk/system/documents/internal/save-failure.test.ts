import { expect, test } from "bun:test";
import {
  notSavedText,
  recoveryAction,
  saveFailureNotice,
  sharingEndedText,
} from "./save-failure.ts";
import { authorizeDocumentClose } from "./document-close-lifecycle.ts";

const replaced = Object.assign(new Error("ENOENT: id real:1:2"), { code: "ENOENT" });

test("the question of a closing window offers what the notice does", () => {
  expect(recoveryAction({ format: "txt", full: true }, "Plain Text")).toBe("Save a Copy…");
  expect(recoveryAction({ format: "html", full: false, loses: "it is flat" }, "Web Page")).toBe(
    "Export as Web Page…",
  );
  expect(recoveryAction(undefined, undefined)).toBeNull();
});

test("a full recovery copy is offered as Save a Copy", () => {
  const notice = saveFailureNotice(
    "letter.txt",
    "Text",
    replaced,
    { format: "txt", full: true },
    "Plain Text",
  );
  expect(notice.action).toBe("Save a Copy…");
  expect(notice.text).toContain("not saved");
  expect(notice.text).toContain("replaced or removed");
  expect(notice.text).toContain("Save a copy to keep them");
});

test("a lossy recovery export says so, and is never called a copy", () => {
  const notice = saveFailureNotice(
    "Essay",
    "Page",
    replaced,
    {
      format: "html",
      full: false,
      loses: "its theme colours become fixed colours and it is a web page, not a Page document",
    },
    "Web Page",
  );
  expect(notice.action).toBe("Export as Web Page…");
  expect(notice.text).not.toMatch(/save a copy/i);
  expect(notice.text).toContain("not a Page document");
});

test("the notice says that sharing has ended, only if it has", () => {
  const notice = (ended?: boolean) =>
    saveFailureNotice("x", "Sheet", replaced, undefined, undefined, ended).text;
  expect(notice(true)).toEndWith("Closing the window loses them. Sharing has ended.");
  expect(notice(false)).toEndWith("Closing the window loses them.");
  expect(notice()).toBe(notice(false));
});

test("a save that does not end, and a document that is not shared any more", () => {
  const slow = Object.assign(new Error("late"), { code: "ETIMEDOUT" });
  expect(saveFailureNotice("x", "Text", slow, undefined, undefined).text).toContain(
    "Saving takes too long.",
  );
  expect(sharingEndedText("Plan")).toBe("“Plan” is no longer shared.");
  expect(notSavedText("Plan", "failed")).toBe("Your latest changes to “Plan” were not saved.");
  expect(notSavedText("Plan", "late")).toBe(
    "Your latest changes to “Plan” may be missing. Open it to check.",
  );
});

test("a document whose folder is another by now offers a copy", () => {
  const notice = saveFailureNotice(
    "settings",
    "Text",
    Object.assign(new Error("EMOVED"), { code: "EMOVED" }),
    { format: "txt", full: true },
    "Plain Text",
  );
  expect(notice.action).toBe("Save a Copy…");
  expect(notice.text).toContain("Its folder was replaced.");
});

test("a document too large for its format says so", () => {
  const notice = saveFailureNotice(
    "Book",
    "Page",
    Object.assign(new Error("The document is too large"), { code: "EFBIG" }),
    undefined,
    undefined,
  );
  expect(notice.text).toContain("The document is too large.");
});

test("without a recovery export the notice still says the edits are not saved", () => {
  const notice = saveFailureNotice(
    "x",
    "Sheet",
    Object.assign(new Error("EROFS"), { code: "EROFS" }),
    undefined,
    undefined,
  );
  expect(notice.action).toBeNull();
  expect(notice.text).toContain("read-only");
});

test("closing a window whose save failed asks first; Cancel keeps it", async () => {
  const asked: string[] = [];
  let ran = false;
  const close = (answer: boolean) =>
    authorizeDocumentClose({
      draft: false,
      edited: false,
      unsaved: true,
      confirmDiscard: () => {
        asked.push("discard");
        return Promise.resolve(answer);
      },
      confirmDelete: () => Promise.resolve(true),
      beforeClose: () => {
        ran = true;
      },
    });
  expect(await close(false)).toBe(false);
  expect(ran).toBe(false);
  expect(await close(true)).toBe(true);
  expect(ran).toBe(true);
  expect(asked).toEqual(["discard", "discard"]);
});

test("a last save that could not ask is followed by the question whether to close", async () => {
  const unasked = new Error("not asked");
  const closed: unknown[] = [];
  const close = (answer: boolean, failure: Error) =>
    authorizeDocumentClose({
      draft: false,
      edited: false,
      confirmDiscard: () => Promise.resolve(answer),
      asksAfter: (error) => error === unasked,
      confirmDelete: () => Promise.resolve(true),
      save: () => Promise.reject(failure),
      beforeClose: (closing) => {
        closed.push(closing);
      },
    }).catch((error: unknown) => error);
  expect(await close(true, unasked)).toBe(true);
  expect(closed).toEqual([{ discards: true }]);
  expect(await close(false, unasked)).toBe(unasked);
  const other = new Error("no room");
  expect(await close(true, other)).toBe(other);
  expect(closed).toHaveLength(1);
});
