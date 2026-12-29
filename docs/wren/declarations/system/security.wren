// import "system/security" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A program's own permissions: what the user has said it may (or may not) do
// as them.
class Security {
  // The answers the user has saved for this program (none for the desktop's
  // own code).
  static grants() as List(of ProgramGrant)

  // Gives up this program's Always for `action`, so the next use asks again;
  // false when it had none.
  static revoke(action as String) as Bool
}

// One thing the user has answered for this program.
class ProgramGrant {
  // What it is: "sign", "mail", "nostr", "nostr-account", "nostr-dms",
  // "nostr-settings", "chat", "news", "calendar", "yorelink" or "internet".
  action as String

  // What it lets the program do, as the prompt said it ("send mail as you").
  doing as String

  // "always" or "never".
  value as String
}
