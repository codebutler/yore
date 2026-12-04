import { expect, test } from "bun:test";
import { saveFailureNotice } from "./save-failure.ts";
import { authorizeDocumentClose } from "./document-close-lifecycle.ts";

const replaced = Object.assign(new Error("ENOENT: id real:1:2"), { code: "ENOENT" });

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
  expect(notice.text).toContain("replaced or removed outside Yore");
  expect(notice.text).toContain("new Plain Text file");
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
  expect(notice.text).not.toContain("Save a Copy");
  expect(notice.text).toContain("not a Page document");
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
  expect(notice.text).toContain("can't be written");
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
