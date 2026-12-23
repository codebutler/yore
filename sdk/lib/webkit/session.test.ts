import { expect, test } from "bun:test";
import { failurePage } from "./failure-page.ts";
import { savedName } from "./questions.ts";
import { locationChanges, outsideAddress } from "./session.ts";

test("a page's addresses: sent there, a link, one put in its place, and back", () => {
  const changes = locationChanges();
  expect(changes.classify("https://a.test/", 0)).toBe("seed");
  expect(changes.classify("https://a.test/", 0)).toBe("same");
  expect(changes.classify("https://a.test/next", 1)).toBe("navigate");
  expect(changes.classify("https://a.test/next?q", 1)).toBe("redirect");
  expect(changes.classify("https://a.test/", 0)).toBe("navigate");
  changes.sent();
  expect(changes.classify("https://b.test/", 1)).toBe("redirect");
});

test("what a server names a download is a name in the folder, never a path", () => {
  expect(savedName("report.pdf")).toBe("report.pdf");
  expect(savedName("../../.bashrc")).toBe(".bashrc");
  expect(savedName("C:\\files\\a.txt")).toBe("a.txt");
  expect(savedName("a\u0000b\n.txt")).toBe("ab.txt");
  expect(savedName("..")).toBe("download");
  expect(savedName("")).toBe("download");
});

test("a page that did not load names its address as text", () => {
  const page = failurePage("No <b>", "why & how", 'https://a.test/"><script>x()</script>');
  expect(page).not.toContain("<script>");
  expect(page).toContain("No &lt;b&gt;");
  expect(page).toContain("Reload");
});

test("what the user is asked to open is what opens", () => {
  expect(outsideAddress("mailto:a@b.test")).toEqual({
    scheme: "mailto",
    address: "mailto:a@b.test",
  });
  expect(outsideAddress("MAILTO:a@b.test")?.scheme).toBe("mailto");
  // dispatchUrl opens what is inside such a one.
  expect(outsideAddress("mailto:a@b.test#link=text%3Anote")).toBeNull();
  expect(outsideAddress("mailto:a@b.test#LINK=text%3Anote")).toBeNull();
  expect(outsideAddress("no address")).toBeNull();
});
