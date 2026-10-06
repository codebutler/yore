// JSON text ↔ Wren values: `import "std/json" for JSON`.
//
// The public face of the stdlib's JSON parser and stringifier. The engine
// itself (js/wren/stdlib/json-parser.wren) is bootstrap plumbing named JSON_,
// compiled into every stdlib VM because Host.callJSON and the generated
// bindings need it before any import runs. Documented in
// docs/wren/desktop/json.md.

import "main" for JSON_

class JSON {
  static parse(string as String) as Any { JSON_.parse(string) }
  static stringify(object as Any) as String { JSON_.stringify(object) }
  static tokenize(string as String) as List { JSON_.tokenize(string) }
}
