import {
  ExternalTokenizer,
  type InputStream,
} from "../../../vendor/editor-language/editor-language.mjs";
import { BlockComment, String as StringToken } from "./wren-parser-terms.ts";

const SLASH = 47; // /
const STAR = 42; // *
const QUOTE = 34; // "
const BACKSLASH = 92; // \
const PERCENT = 37; // %
const LPAREN = 40; // (
const RPAREN = 41; // )

function scanStringBody(input: InputStream): void {
  // Opening `"` has already been consumed.
  for (;;) {
    const ch = input.next;
    if (ch < 0) return;
    if (ch === QUOTE) {
      input.advance();
      return;
    }
    if (ch === BACKSLASH) {
      input.advance();
      if (input.next >= 0) input.advance();
      continue;
    }
    if (ch === PERCENT && input.peek(1) === LPAREN) {
      input.advance(2);
      let depth = 1;
      while (input.next >= 0 && depth > 0) {
        if (input.next === QUOTE) {
          input.advance();
          scanStringBody(input);
          continue;
        }
        if (input.next === LPAREN) depth++;
        else if (input.next === RPAREN) depth--;
        input.advance();
      }
      continue;
    }
    input.advance();
  }
}

/** External tokenizer for Wren's nested block comments and
 *  strings (including `\"` escapes, `%(...)` interpolation, raw `"""..."""`
 *  strings, and unterminated literals at EOF). */
export const externalTokens = new ExternalTokenizer((input) => {
  const ch = input.next;
  if (ch === SLASH && input.peek(1) === STAR) {
    input.advance(2);
    let depth = 1;
    while (input.next >= 0 && depth > 0) {
      if (input.next === SLASH && input.peek(1) === STAR) {
        depth++;
        input.advance(2);
      } else if (input.next === STAR && input.peek(1) === SLASH) {
        depth--;
        input.advance(2);
      } else {
        input.advance();
      }
    }
    input.acceptToken(BlockComment);
    return;
  }

  if (ch === QUOTE) {
    // Raw triple-quoted string: """..."""
    if (input.peek(1) === QUOTE && input.peek(2) === QUOTE) {
      input.advance(3);
      while (input.next >= 0) {
        if (input.next === QUOTE && input.peek(1) === QUOTE && input.peek(2) === QUOTE) {
          input.advance(3);
          break;
        }
        input.advance();
      }
      input.acceptToken(StringToken);
      return;
    }
    input.advance();
    scanStringBody(input);
    input.acceptToken(StringToken);
  }
});
