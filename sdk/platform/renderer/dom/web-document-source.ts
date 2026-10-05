import { isHtmlPath, mdToHtml, wrapMarkdownHtml } from "../../../lib/markdown.ts";

export function renderWebDocument(body: string, path: string): string {
  if (isHtmlPath(path) && /^\s*<(!doctype\b|html\b)/i.test(body)) return body;
  return wrapMarkdownHtml(isHtmlPath(path) ? body : mdToHtml(body), "", {
    fonts: `/.yore/fonts.css`,
  });
}
