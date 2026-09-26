// Read/write the system clipboard (the same one navigator.clipboard sees
// from JS — browser permission may prompt the first time).

class Clipboard {
  static read() { Host.callJSON("clipboard.read", null) }

  static write(text) {
    Ensure.string(text, "text")
    return Host.callJSON("clipboard.write", text)
  }
}
