export { parser as jsonParser } from "@lezer/json";
export { parser as htmlParser, configureNesting } from "@lezer/html";
export { parser as markdownParser } from "@lezer/markdown";
export { parser as javascriptParser } from "@lezer/javascript";
export { parser as cssParser } from "@lezer/css";
export { highlightTree, styleTags, tagHighlighter, tags } from "@lezer/highlight";
export { TreeFragment, parseMixed } from "@lezer/common";
export { ExternalTokenizer, LRParser, type InputStream, type Stack } from "@lezer/lr";
