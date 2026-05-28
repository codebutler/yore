// Wren prelude adopted into every script VM before user source runs.
// Defines the Chat / Sys namespaces that scripts call into; each method
// here is a thin wrapper around Host.call("name", arg) which routes to a
// host-side dispatcher in runtime.js. Multi-field args are passed as
// "\n"-separated strings (the bridge is one-string-in / one-string-out;
// see js/wren/index.js).

export const PRELUDE = `
class Chat {
  static msg(chan, text) { Host.call("msg", "%(chan)\n%(text)") }
}

class Sys {
  static print(s) { Host.call("print", s.toString) }
}
`;
