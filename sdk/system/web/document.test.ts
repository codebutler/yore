import { expect, test } from "bun:test";
import { renderWebDocument, gatewayWebUrl } from "./document.ts";

test("publisher output compiles Markdown once, including inline HTML and tables", () => {
  const html = renderWebDocument(
    '# Welcome\n\n**Hello**\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<form method="post"><input name="note"></form>',
    "/index.md",
  );
  expect(html).toContain("<h1>Welcome</h1>");
  expect(html).toContain("<strong>Hello</strong>");
  expect(html).toContain("<table>");
  expect(html).toContain('<form method="post">');
  expect(html).toContain("data-yore-fonts");
  expect(html).not.toContain("styles/tokens.css");
});

test("complete authored HTML is preserved; fragments get one document wrapper", () => {
  const full =
    "<!doctype html><html><head><style>body { color: pink }</style></head><body>**literal**</body></html>";
  expect(renderWebDocument(full, "/page.html")).toBe(full);
  const fragment = renderWebDocument("<h1>HTML</h1><p>**literal**</p>", "/page.htm");
  expect(fragment.match(/<!doctype/gi)).toHaveLength(1);
  expect(fragment).toContain("**literal**");
  expect(fragment).not.toContain("<strong>");
});

test("HTTP adaptation retains explicit target in the path when a GET form replaces its query", () => {
  const target = "yore://alice/page.md?q=hello%20world#section";
  const action = gatewayWebUrl(target, true);
  expect(action).toStartWith("/.yore/submit/");
  const submitted = new URL(action, "http://gateway/");
  submitted.search = new URLSearchParams({ note: "A + café" }).toString();
  expect(decodeURIComponent(submitted.pathname.slice("/.yore/submit/".length))).toBe(target);
  expect(gatewayWebUrl("/next.md")).toBe("/next.md");
});

test("app and unknown schemes use the gateway while web and script links stay unchanged", () => {
  expect(gatewayWebUrl("mail:compose?to=someone")).toBe(
    `/.yore/open/${encodeURIComponent("mail:compose?to=someone")}`,
  );
  expect(gatewayWebUrl("unknownapp:thing")).toBe(
    `/.yore/open/${encodeURIComponent("unknownapp:thing")}`,
  );
  expect(gatewayWebUrl("https://example.org/")).toBe("https://example.org/");
  expect(gatewayWebUrl("javascript:void(0)")).toBe("javascript:void(0)");
});

test("document titles are escaped markup, not stylesheet text", () => {
  const html = renderWebDocument("# Local page", "/note.md", "<My note> & friends");
  expect(html).toContain("<title>&lt;My note&gt; &amp; friends</title>");
  expect(html).not.toContain("<My note>");
});
