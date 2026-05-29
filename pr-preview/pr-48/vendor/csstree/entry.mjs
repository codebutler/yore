// Re-export surface for css-tree — the most complete CSS parser/lexer
// available as a vendorable library. Apps program against the canvas
// backend; canvas-side grid-string parsing uses css-tree's parser to
// build an AST and the lexer to validate, then walks into the
// structured form yoga-bind consumes.

import { parse, walk, fromPlainObject, toPlainObject, lexer, generate } from "css-tree";

export { parse, walk, fromPlainObject, toPlainObject, lexer, generate };
