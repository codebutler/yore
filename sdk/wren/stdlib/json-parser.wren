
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
// pairs), and nan/infinity stringify as null, as in JavaScript. These are
// plumbing (`_` names: "main" is every script's module too); Host.callJSON
// and the bindings use JSON_, programs `import "std/json" for JSON`.

// A generated binding value (a FileIcon, a Font) descends from Value_ and
// keeps its fields in toMap_; JSON writes it as those fields, so a value
// can ride inside a Map a script hands the host. Its fields may also arrive
// as their encoded text (from a VM-thread member), parsed only when one is
// read; wire_ is that text, made once (values are immutable).
class Value_ {
  construct fromMap_(m) {
    _answer = m.containsKey("__answer") ? m.remove("__answer") : null
    _m = m
  }
  construct fromWire_(w) { _w = w }
  answer_ { _answer }
  toMap_ { _m == null && _w != null ? (_m = JSON_.parse(_w)) : _m }
  setMap_(m) {
    _m = m
    _w = null
  }
  setWire_(w) {
    _w = w
    _m = null
  }
  wire_ { _w == null ? (_w = JSON_.stringify(_m)) : _w }
}

class JSON_ {
  static parse(string) {
    // A host call that answers nothing (every fluent setter's) answers
    // "null": no tokenizer for that.
    if (string == "null") return null
    if (string == "true") return true
    if (string == "false") return false
    return JsonParser_.new(string).parse
  }

  static stringify(object) {
    return JsonStringifier_.new(object).toString
  }

  static tokenize(string) {
    return JsonScanner_.new(string).tokenize
  }
}

class JsonStringifier_ {
  construct new(object) {
    _object = object
  }

  toString { stringify(_object) }

  // A map key's JSON text. The first 256 distinct keys are kept quoted:
  // every host call's map has the same few (its parameters' names), and a
  // program's own maps of many keys go on being quoted afresh.
  static key_(key) {
    if (__keys == null) __keys = {}
    var quoted = __keys[key]
    if (quoted != null) return quoted
    quoted = JsonStringifier_.new(key).toString
    if (__keys.count < 256) __keys[key] = quoted
    return quoted
  }

  stringify(obj) {
    if (obj is Num) {
      // JSON has no nan or infinity; write null, as JavaScript does.
      return (obj.isNan || obj.isInfinity) ? "null" : obj.toString
    } else if (obj is Bool || obj is Null) {
      return obj.toString
    } else if (obj is String) {
      // Most strings need no escape: one pass over the bytes finds out,
      // and the string goes as it is (every host call's arguments are
      // stringified, so this is the hot path).
      var plain = true
      for (b in obj.bytes) {
        if (b < 0x20 || b == 0x22 || b == 0x5c) {
          plain = false
          break
        }
      }
      if (plain) return "\"" + obj + "\""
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
          var hex = JsonHelper_.lpad(JsonHelper_.toHex(byte), 4, "0")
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
      // Built by concatenation: no closure or list per map (every host
      // call's arguments are one map), its string keys quoted by key_.
      var out = "{"
      var first = true
      for (key in obj.keys) {
        if (first) {
          first = false
        } else {
          out = out + ","
        }
        out = out + (key is String ? JsonStringifier_.key_(key) : stringify(key)) + ":" + stringify(obj[key])
      }
      return out + "}"

    } else if (obj is Value_) {
      // A generated value (a FileIcon, a Font): its fields, as the wire
      // text it keeps (a value read from the host is that text already).
      return obj.wire_
    }
  }
}

class JsonParser_ {
  construct new(input) {
    _input = input
    _tokens = []
    _pos = 0
  }

  valueTypes { [JsonToken_.String, JsonToken_.Number, JsonToken_.Bool, JsonToken_.Null] }

  // value, then nothing but the end of the text.
  parse {
    _tokens = JsonScanner_.new(_input).tokenize
    _pos = 0
    var value = parseValue_()
    var rest = _tokens[_pos]
    if (rest.type != JsonToken_.End) parsingError(rest)
    return value
  }

  // Parses one value from the front of [tokens], removing what it used. Kept
  // from the original API; parse is the strict whole-text entry point.
  nest(tokens) {
    if (tokens.count == 0) parsingError
    _tokens = tokens
    _pos = 0
    if (tokens[tokens.count - 1].type != JsonToken_.End) tokens.add(JsonToken_.new(JsonToken_.End, null, _input.bytes.count))
    var value = parseValue_()
    for (i in 0..._pos) tokens.removeAt(0)
    return value
  }

  next_() {
    var token = _tokens[_pos]
    if (token.type != JsonToken_.End) _pos = _pos + 1
    return token
  }

  expect_(type) {
    var token = next_()
    if (token.type != type) parsingError(token)
    return token
  }

  parseValue_() {
    var token = next_()
    if (token.type == JsonToken_.LeftBrace) return parseObject_()
    if (token.type == JsonToken_.LeftBracket) return parseArray_()
    if (valueTypes.contains(token.type)) return token.value
    parsingError(token)
  }

  // After "{": "}" or  string ":" value ("," string ":" value)*  "}".
  parseObject_() {
    var map = {}
    if (_tokens[_pos].type == JsonToken_.RightBrace) {
      next_()
      return map
    }
    while (true) {
      var key = expect_(JsonToken_.String)
      expect_(JsonToken_.Colon)
      map[key.value] = parseValue_()
      var token = next_()
      if (token.type == JsonToken_.RightBrace) return map
      if (token.type != JsonToken_.Comma) parsingError(token)
    }
  }

  // After "[": "]" or  value ("," value)*  "]".
  parseArray_() {
    var list = []
    if (_tokens[_pos].type == JsonToken_.RightBracket) {
      next_()
      return list
    }
    while (true) {
      list.add(parseValue_())
      var token = next_()
      if (token.type == JsonToken_.RightBracket) return list
      if (token.type != JsonToken_.Comma) parsingError(token)
    }
  }

  parsingError (token) {
    var position = JsonHelper_.getPositionForIndex(_input, token.index)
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

class JsonScanner_ {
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

    addToken(JsonToken_.End)

    return _tokens
  }

  scanToken () {
    var char = advance()

    if (char == "{") {
      addToken(JsonToken_.LeftBrace)
    } else if (char == "}") {
      addToken(JsonToken_.RightBrace)
    } else if (char == "[") {
      addToken(JsonToken_.LeftBracket)
    } else if (char == "]") {
      addToken(JsonToken_.RightBracket)
    } else if (char == ":") {
      addToken(JsonToken_.Colon)
    } else if (char == ",") {
      addToken(JsonToken_.Comma)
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

    addToken(JsonToken_.String, parts.count == 1 ? parts[0] : parts.join(""))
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

    var text = JsonHelper_.slice(_input, _start, _cursor).join("")
    var number = isNumber_(text) ? Num.fromString(text) : null

    if (number == null) {
      scanningError
    } else {
      addToken(JsonToken_.Number, number)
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

    var value = JsonHelper_.slice(_input, _start, _cursor).join("")
    if (value == "true") {
      addToken(JsonToken_.Bool, true)
    } else if (value == "false") {
      addToken(JsonToken_.Bool, false)
    } else if (value == "null") {
      addToken(JsonToken_.Null, null)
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
  addToken(type, value) { _tokens.add(JsonToken_.new(type, value, _cursor)) }

  scanningError {
    var value = JsonHelper_.slice(_input, _start, _cursor).join("")
    var position = JsonHelper_.getPositionForIndex(_input, _start)
    Fiber.abort("Invalid JSON: Unexpected \"%(value)\" at line %(position["line"]), column %(position["column"])")
  }
}

class JsonToken_ {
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
class JsonHelper_ {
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
    var precedingText = JsonHelper_.slice(text, 0, index)
    var linebreaks = precedingText.where {|char| char == "\n"}

    var reversedPreceding = JsonHelper_.reverse(precedingText)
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
