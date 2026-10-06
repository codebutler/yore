import { ident, lexer } from "css-tree";
export { parse, generate, walk } from "css-tree";
export const decodeIdentifier = (value) => ident.decode(value);
export const encodeIdentifier = (value) => ident.encode(value);
export const matchProperty = (property, value) => lexer.matchProperty(property, value);
