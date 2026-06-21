// The generic foreign primitive every host call funnels through. Defined
// once per VM by createVM(); typed-arg helpers (callJSON) layer on top.
//
// Host.call(name, arg)  — both strings, returns a string. Used by app code
//   that wants to stay close to the bridge (slide/pager/surf/weave).
// Host.callBin(name, bytes) — raw byte buffers both ways. Wren has no Bytes
//   type, but its String is length-counted and carries arbitrary bytes
//   (build one with String.fromBytes). Routes to the JS-side `binMethods`
//   table, which exchanges Uint8Arrays — no base64, no UTF-8 transcode.
// Host.callJSON(name, arg) — JSON-encodes arg, JSON-decodes the result.
//   The JS-side host method named under a dotted namespace
//   (vfs.read / dialog.alert / …) is expected to mirror the convention.
//   This is what every stdlib class below uses.

class Host {
  foreign static call(name, arg)
  foreign static callBin(name, arg)
  static callJSON(name, arg) { JSON.parse(Host.call(name, JSON.stringify(arg))) }
  static callJSON(name) { Host.callJSON(name, null) }
}
