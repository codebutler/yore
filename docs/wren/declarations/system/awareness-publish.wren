// import "system/awareness-publish" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Publish app activity to the desktop's local awareness snapshot.
class Awareness {
  // The number of unfinished tasks due today or earlier.
  static setTasksDueToday(count as Num)

  // The number of unread letters in the Inbox.
  static setMailUnread(count as Num)
}
