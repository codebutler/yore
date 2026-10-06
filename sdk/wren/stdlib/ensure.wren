// Argument validation. Adapted (verbatim minus the import) from
// wren-console's ensure module (MIT, see LICENSE-wren-console.txt).
// Used by the rest of the stdlib to fail fast on bad inputs from user
// scripts — e.g. Files.read(123) aborts the fiber with a clear message
// instead of confusing the JS bridge with a non-string arg.

class Error {
  // Usable on its own (Error.new("…").raise()) or as a base class. A
  // subclass has its own fields, so it either overrides `message` or
  // calls super(message) from its constructor.
  construct new(message) {
    _message = message
  }
  message { _message }
  toString { message == null ? type.name : message.toString }
  // Fiber.abort only renders a String. Aborting the error object reaches
  // the embedder as the literal "[error object]", which hides the
  // validation message; aborting with null doesn't abort at all.
  raise() { Fiber.abort(toString) }
}

class ArgumentError is Error {
  construct new(message) {
    _message = message
  }
  message { _message }
}

class Ensure {
  static argumentError(msg) { ArgumentError.new(msg).raise() }

  // A generated value is its fields: it may stand where a Map is taken.
  static map(v, name) { v is Value_ ? v : type(v, Map, name) }
  static list(v, name) { type(v, List, name ) }
  static num(v, name) { type(v, Num, name) }
  static string(v, name) { type(v, String, name) }
  static bool(v, name) { type(v, Bool, name) }

  static int(v, name) {
    if (!(v is Num) || !v.isInteger) argumentError("Expected integer (Num) argument for '%(name)'")
  }

  // "Positive" is strictly greater than zero; `!(v > 0)` also turns away
  // nan, which compares false with everything.
  static positiveNum(v, name) {
    if (!(v is Num) || !(v > 0)) argumentError("Expected positive 'Num' argument for '%(name)'")
  }

  static positiveInt(v, name) {
    if (!(v is Num) || !v.isInteger || !(v > 0)) argumentError("Expected positive integer (Num) argument for '%(name)'")
  }

  static fn(v, arity, name) {
    if (!(v is Fn) || v.arity != arity) argumentError("Expected 'Fn' with %(arity) parameters argument for '%(name)'")
  }

  static type(v, type, name) {
    if (!(v is type)) argumentError("Expected '%(type)' argument for '%(name)'")
  }
}
