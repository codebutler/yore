// The published representation of a site. Wren runs on the publisher BEFORE
// this conversion; readers never execute it or reinterpret HTML as Markdown.
export { renderWebDocument } from "../../platform/renderer/dom/web-document-source.ts";

export * from "../../platform/renderer/dom/web-document-policy.ts";
