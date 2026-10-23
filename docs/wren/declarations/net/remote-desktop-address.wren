// import "net/remote-desktop-address" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A normalized, pinned host key with an optional short-lived invite token.
class RemoteDesktopAddress {
  // The normalized 64-digit public key of the host.
  key as String

  // The optional one-use token carried by an invite link.
  invite as String or Null
}
