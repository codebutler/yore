
// Pure-Wren JSON parser + stringifier. Adapted from
// https://github.com/brandly/wren-json (MIT, see LICENSE-brandly-json.txt).
// Used because our embedder shim has no JSON foreign and no module loader,
// so this lives inside the "main" module alongside Host and the rest of the
// stdlib. Safe to keep — no global side effects, just classes. Every host
// result (Host.callJSON) and Bus payload is parsed here, so it has to be
// both strict and quick.
//
// Local changes over the original, to follow RFC 8259: the parser is a
// strict recursive descent (commas are required and trailing ones rejected,
// nothing may follow the value), numbers follow the JSON grammar (exponents
// included, no leading zeros or bare dots), strings reject raw control
// characters and accept every escape (\/, \u with hex letters, surrogate
// pairs), and nan/infinity stringify as null, as in JavaScript. The class
// names are unchanged: the whole stdlib shares the "main" module, so they
// are reserved names in every script.

// A generated binding value (a VfsIcon, a Font) descends from Value_ and
// keeps its fields in toMap_; JSON writes it as those fields, so a value
// can ride inside a Map a script hands the host.
class Value_ {}

class JSON {
  static parse(string) {
    return JSONParser.new(string).parse
  }

  static stringify(object) {
    return JSONStringifier.new(object).toString
  }

  static tokenize(string) {
    return JSONScanner.new(string).tokenize
  }
}

class JSONStringifier {
  construct new(object) {
    _object = object
  }

  toString { stringify(_object) }

  stringify(obj) {
    if (obj is Num) {
      // JSON has no nan or infinity; write null, as JavaScript does.
      return (obj.isNan || obj.isInfinity) ? "null" : obj.toString
    } else if (obj is Bool || obj is Null) {
      return obj.toString
    } else if (obj is String) {
      var substrings = []
      // Escape special characters
      for (char in obj) {
        if (char == "\"") {
          substrings.add("\\\"")
        } else if (char == "\\") {
          substrings.add("\\\\")
        } else if (char == "\b") {
          substrings.add("\\b")
        } else if (char == "\f") {
          substrings.add("\\f")
        } else if (char == "\n") {
          substrings.add("\\n")
        } else if (char == "\r") {
          substrings.add("\\r")
        } else if (char == "\t") {
          substrings.add("\\t")
        } else if (char.bytes[0] <= 0x1f) {
          // Control characters!
          var byte = char.bytes[0]
          var hex = Helper.lpad(Helper.toHex(byte), 4, "0")
          substrings.add("\\u" + hex)
        } else {
          substrings.add(char)
        }
      }
      return "\"" + substrings.join("") + "\""

    } else if (obj is List) {
      var substrings = obj.map { |o| stringify(o) }
      return "[" + substrings.join(",") + "]"

    } else if (obj is Map) {
      var substrings = obj.keys.map { |key|
        return stringify(key) + ":" + stringify(obj[key])
      }
      return "{" + substrings.join(",") + "}"

    } else if (obj is Value_) {
      // A generated value (a VfsIcon, a Font): its fields.
      return stringify(obj.toMap_)
    }
  }
}

class JSONParser {
  construct new(input) {
    _input = input
    _tokens = []
    _pos = 0
  }

  valueTypes { [Token.String, Token.Number, Token.Bool, Token.Null] }

  // value, then nothing but the end of the text.
  parse {
    _tokens = JSONScanner.new(_input).tokenize
    _pos = 0
    var value = parseValue_()
    var rest = _tokens[_pos]
    if (rest.type != Token.End) parsingError(rest)
    return value
  }

  // Parses one value from the front of [tokens], removing what it used. Kept
  // from the original API; parse is the strict whole-text entry point.
  nest(tokens) {
    if (tokens.count == 0) parsingError
    _tokens = tokens
    _pos = 0
    if (tokens[tokens.count - 1].type != Token.End) tokens.add(Token.new(Token.End, null, _input.bytes.count))
    var value = parseValue_()
    for (i in 0..._pos) tokens.removeAt(0)
    return value
  }

  next_() {
    var token = _tokens[_pos]
    if (token.type != Token.End) _pos = _pos + 1
    return token
  }

  expect_(type) {
    var token = next_()
    if (token.type != type) parsingError(token)
    return token
  }

  parseValue_() {
    var token = next_()
    if (token.type == Token.LeftBrace) return parseObject_()
    if (token.type == Token.LeftBracket) return parseArray_()
    if (valueTypes.contains(token.type)) return token.value
    parsingError(token)
  }

  // After "{": "}" or  string ":" value ("," string ":" value)*  "}".
  parseObject_() {
    var map = {}
    if (_tokens[_pos].type == Token.RightBrace) {
      next_()
      return map
    }
    while (true) {
      var key = expect_(Token.String)
      expect_(Token.Colon)
      map[key.value] = parseValue_()
      var token = next_()
      if (token.type == Token.RightBrace) return map
      if (token.type != Token.Comma) parsingError(token)
    }
  }

  // After "[": "]" or  value ("," value)*  "]".
  parseArray_() {
    var list = []
    if (_tokens[_pos].type == Token.RightBracket) {
      next_()
      return list
    }
    while (true) {
      list.add(parseValue_())
      var token = next_()
      if (token.type == Token.RightBracket) return list
      if (token.type != Token.Comma) parsingError(token)
    }
  }

  parsingError (token) {
    var position = Helper.getPositionForIndex(_input, token.index)
    invalidJSON("Unexpected \"%(token)\" at line %(position["line"]), column %(position["column"])")
  }

  parsingError {
    invalidJSON("")
  }

  invalidJSON(message) {
    var base = "Invalid JSON"
    Fiber.abort(message.count > 0 ? "%(base): %(message)" : base)
  }
}

class JSONScanner {
  construct new(input) {
    _input = input
    _tokens = []
    // first unconsumed char
    _start = 0
    // char that will be considered next
    _cursor = 0
  }

  // Characters a number can start with, and characters it can contain.
  // The grammar itself is checked by isNumber_.
  numberStartChars { "0123456789-" }
  numberChars { "0123456789.-+eE" }
  whitespaceChars { " \r\t\n"}
  escapedCharMap {
    return {
      "\"": "\"",
      "\\": "\\",
      "/": "/",
      "b": "\b",
      "f": "\f",
      "n": "\n",
      "r": "\r",
      "t": "\t"
    }
  }

  tokenize {
    while (!isAtEnd()) {
      _start = _cursor
      scanToken()
    }

    addToken(Token.End)

    return _tokens
  }

  scanToken () {
    var char = advance()

    if (char == "{") {
      addToken(Token.LeftBrace)
    } else if (char == "}") {
      addToken(Token.RightBrace)
    } else if (char == "[") {
      addToken(Token.LeftBracket)
    } else if (char == "]") {
      addToken(Token.RightBracket)
    } else if (char == ":") {
      addToken(Token.Colon)
    } else if (char == ",") {
      addToken(Token.Comma)
    } else if (char == "/") {
      // Don't allow comments
      scanningError
    } else if (char == "\"") {
      scanString()
    } else if (numberStartChars.contains(char)) {
      scanNumber()
    } else if (isAlpha(char)) {
      scanIdentifier()
    } else if (whitespaceChars.contains(char)) {
      // pass
    } else {
      scanningError
    }
  }

  // Walks bytes rather than characters: in UTF-8 every byte of a multi-byte
  // character is 0x80 or more, so a quote, a backslash or a control
  // character is always a single byte, and the text between them can be
  // copied as one slice.
  scanString () {
    var parts = []
    var run = _cursor

    while (true) {
      if (isAtEnd()) scanningError // unterminated string
      var b = _input.byteAt_(_cursor)

      if (b == 0x22) { // closing "
        if (_cursor > run) parts.add(_input[run..._cursor])
        _cursor = _cursor + 1
        break
      } else if (b == 0x5C) { // backslash
        if (_cursor > run) parts.add(_input[run..._cursor])
        _cursor = _cursor + 1
        if (isAtEnd()) scanningError
        var char = advance()
        if (escapedCharMap.containsKey(char)) {
          parts.add(escapedCharMap[char])
        } else if (char == "u") { // unicode char!
          var unit = readHex4_()
          // A high surrogate followed by \uDC00-\uDFFF is one code point
          // (JSON writes characters above U+FFFF as UTF-16 pairs).
          if (unit >= 0xD800 && unit <= 0xDBFF && peek() == "\\" &&
              _cursor + 1 < _input.byteCount_ && _input[_cursor + 1] == "u") {
            var save = _cursor
            _cursor = _cursor + 2
            var low = readHex4_()
            if (low >= 0xDC00 && low <= 0xDFFF) {
              unit = 0x10000 + (unit - 0xD800) * 0x400 + (low - 0xDC00)
            } else {
              _cursor = save
            }
          }
          // A lone surrogate has no UTF-8 form; use U+FFFD like a decoder.
          if (unit >= 0xD800 && unit <= 0xDFFF) unit = 0xFFFD
          parts.add(String.fromCodePoint(unit))
        } else {
          scanningError
        }
        run = _cursor
      } else if (b < 0x20) {
        // Control characters must be escaped inside a JSON string.
        _cursor = _cursor + 1
        scanningError
      } else {
        _cursor = _cursor + 1
      }
    }

    addToken(Token.String, parts.count == 1 ? parts[0] : parts.join(""))
  }

  // Four hex digits after \u, as a number. Anything else is an error.
  readHex4_() {
    var value = 0
    for (i in 0...4) {
      if (isAtEnd()) scanningError
      var char = advance()
      var digit = "0123456789abcdef".indexOf(char)
      if (digit < 0) digit = "0123456789ABCDEF".indexOf(char)
      if (digit < 0 || char.bytes.count != 1) scanningError
      value = value * 16 + digit
    }
    return value
  }

  scanNumber () {
    while (numberChars.contains(peek())) {
      advance()
    }

    var text = Helper.slice(_input, _start, _cursor).join("")
    var number = isNumber_(text) ? Num.fromString(text) : null

    if (number == null) {
      scanningError
    } else {
      addToken(Token.Number, number)
    }
  }

  // RFC 8259:  -? (0 | [1-9][0-9]*) (. [0-9]+)? ([eE] [+-]? [0-9]+)?
  isNumber_(text) {
    var digits = "0123456789"
    var chars = text.toList
    var i = 0
    var n = chars.count
    if (i < n && chars[i] == "-") i = i + 1
    if (i >= n || !digits.contains(chars[i])) return false
    if (chars[i] == "0") {
      i = i + 1
    } else {
      while (i < n && digits.contains(chars[i])) i = i + 1
    }
    if (i < n && chars[i] == ".") {
      i = i + 1
      if (i >= n || !digits.contains(chars[i])) return false
      while (i < n && digits.contains(chars[i])) i = i + 1
    }
    if (i < n && (chars[i] == "e" || chars[i] == "E")) {
      i = i + 1
      if (i < n && (chars[i] == "+" || chars[i] == "-")) i = i + 1
      if (i >= n || !digits.contains(chars[i])) return false
      while (i < n && digits.contains(chars[i])) i = i + 1
    }
    return i == n
  }

  scanIdentifier () {
    while (isAlpha(peek())) {
      advance()
    }

    var value = Helper.slice(_input, _start, _cursor).join("")
    if (value == "true") {
      addToken(Token.Bool, true)
    } else if (value == "false") {
      addToken(Token.Bool, false)
    } else if (value == "null") {
      addToken(Token.Null, null)
    } else {
      scanningError
    }
  }

  advance () {
    // Wren string subscripts are BYTE offsets that yield the whole code
    // point starting there, so step by the char's byte width — a +1 step
    // lands mid-codepoint on any non-ASCII char and desyncs the scanner
    // (local fix over the verbatim brandly/wren-json vendor).
    var char = _input[_cursor]
    _cursor = _cursor + char.byteCount_
    return char
  }

  isAlpha (char) {
    var pt = char.codePoints[0]
    return (pt >= "a".codePoints[0] && pt <= "z".codePoints[0]) ||
           (pt >= "A".codePoints[0] && pt <= "Z".codePoints[0])
  }

  isAtEnd () {
    // _cursor is a byte offset (see advance), but String.count is CODE
    // POINTS — compare against the byte length or any multibyte char
    // makes the scanner stop short of the real end.
    return _cursor >= _input.byteCount_
  }

  peek () {
    if (isAtEnd()) return "\0"
    return _input[_cursor]
  }

  addToken(type) { addToken(type, null) }
  addToken(type, value) { _tokens.add(Token.new(type, value, _cursor)) }

  scanningError {
    var value = Helper.slice(_input, _start, _cursor).join("")
    var position = Helper.getPositionForIndex(_input, _start)
    Fiber.abort("Invalid JSON: Unexpected \"%(value)\" at line %(position["line"]), column %(position["column"])")
  }
}

class Token {
  static LeftBracket { "LEFT_BRACKET" }
  static RightBracket { "RIGHT_BRACKET" }
  static LeftBrace { "LEFT_BRACE" }
  static RightBrace { "RIGHT_BRACE" }
  static Colon { "COLON" }
  static Comma { "COMMA" }
  static String { "STRING" }
  static Number { "NUMBER" }
  static Bool { "BOOL" }
  static Null { "NULL"}
  static End { "EOF"}

  construct new(type, value, index) {
    _type = type
    _value = value
    _index = index
  }

  toString {
    return (_value != null) ? (_type + " " + _value.toString) : _type
  }

  type { _type }
  value { _value }
  index { _index }
}

var HEX_CHARS = [
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "A", "B", "C", "D", "E", "F"
]

// TODO: use Pure when we have a nice module system
class Helper {
  static slice(list, start) {
    return slice(list, start, list.count)
  }
  static slice(list, start, end) {
    var result = []
    for (index in start...end) {
      result.add(list[index])
    }
    return result
  }
  // shout out to http://www.permadi.com/tutorial/numHexToDec/
  static hexToDecimal (str) {
    var lastIndex = str.count - 1
    var power = 0
    var result = 0
    for (char in reverse(str)) {
      var num = Num.fromString(char)
      if (num == null) return null
      result = result + (num * exponent(16, power))
      power = power + 1
    }
    return result
  }
  static toHex(byte) {
    var hex = ""
    while (byte > 0) {
      var c = byte % 16
      hex = HEX_CHARS[c] + hex
      byte = byte >> 4
    }
    return hex
  }
  static lpad(s, count, with) {
    while (s.count < count) {
      s = "%(with)%(s)"
    }
    return s
  }
  static reverse (str) {
    var result = ""
    for (char in str) {
      result = char + result
    }
    return result
  }
  static exponent (value, power) {
    if (power == 0) return 1

    var result = value
    for (i in 1...power) {
      result = result * value
    }
    return result
  }
  static getPositionForIndex (text, index) {
    var precedingText = Helper.slice(text, 0, index)
    var linebreaks = precedingText.where {|char| char == "\n"}

    var reversedPreceding = Helper.reverse(precedingText)
    var hasSeenLinebreak = false
    var i = 0
    while (i < reversedPreceding.count && !hasSeenLinebreak) {
      if (reversedPreceding[i] == "\n") {
        hasSeenLinebreak = true
      }
      i = i + 1
    }

    return {
      "line": linebreaks.count,
      "column": i
    }
  }
}
