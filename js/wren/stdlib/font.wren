// A font as one immutable value: face, size (pixels) and three styles.
// Wrench controls read and set it (`Title.font = Title.font.withBold(true)`);
// Dialog.pickFont returns one; PrintDocument lines carry one. Hand-written:
// a value descriptor has no constructor or `with…` copies yet; font.ts
// declares its shape for the bindings that take one. Immutable, so
// `x.font.withBold(true)` can never be mistaken for changing x's font in
// place.
//
//   var f = Font.new("serif", 18)
//   f = f.withBold(true).withSize(24)
//
// `name` is one of the desktop's faces ("" is the default, "display",
// "code", "serif", …).

class Font {
  construct new(name, size) {
    Ensure.string(name, "name")
    Ensure.positiveNum(size, "size")
    _name = name
    _size = size
    _bold = false
    _italic = false
    _underline = false
  }

  construct new(name, size, bold, italic, underline) {
    Ensure.string(name, "name")
    Ensure.positiveNum(size, "size")
    Ensure.bool(bold, "bold")
    Ensure.bool(italic, "italic")
    Ensure.bool(underline, "underline")
    _name = name
    _size = size
    _bold = bold
    _italic = italic
    _underline = underline
  }

  // The bindings' bridge (the generated code calls these): a Font from a
  // Map with name, size, bold, italic and underline, and back.
  static fromMap_(map) {
    Ensure.map(map, "map")
    return Font.new(
      map["name"] == null ? "" : map["name"],
      map["size"] == null ? 14 : map["size"],
      map["bold"] == true,
      map["italic"] == true,
      map["underline"] == true)
  }

  name { _name }
  size { _size }
  bold { _bold }
  italic { _italic }
  underline { _underline }

  withName(name) { Font.new(name, _size, _bold, _italic, _underline) }
  withSize(size) { Font.new(_name, size, _bold, _italic, _underline) }
  withBold(bold) { Font.new(_name, _size, bold, _italic, _underline) }
  withItalic(italic) { Font.new(_name, _size, _bold, italic, _underline) }
  withUnderline(underline) { Font.new(_name, _size, _bold, _italic, underline) }

  toMap_ { {"name": _name, "size": _size, "bold": _bold, "italic": _italic, "underline": _underline} }

  ==(other) {
    return other is Font && other.name == _name && other.size == _size &&
      other.bold == _bold && other.italic == _italic && other.underline == _underline
  }
  !=(other) { !(this == other) }

  toString {
    var styles = (_bold ? " bold" : "") + (_italic ? " italic" : "") + (_underline ? " underline" : "")
    return "%(_name == "" ? "default" : _name) %(_size)px%(styles)"
  }
}
