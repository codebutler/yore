import { isHtmlPath, mdToHtml, wrapMarkdownHtml } from "./markdown-source.ts";

export function renderWebDocument(body: string, path: string, title = ""): string {
  if (isHtmlPath(path) && /^\s*<(!doctype\b|html\b)/i.test(body)) return body;
  return wrapMarkdownHtml(isHtmlPath(path) ? body : mdToHtml(body), "", {
    fonts: `/.yore/fonts.css`,
    title,
  });
}
