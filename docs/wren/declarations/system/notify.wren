// import "system/notify" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record NotifyOptions {
  title as String or Null
  timeout as Num or Null
  actions as List(of String) or Null
}

record ProgressNotifyOptions {
  title as String or Null
  actions as List(of String) or Null
}

record ProgressUpdate {
  text as String or Null
  value as Num or Null
  max as Num or Null
}

// Shows a small notice in the corner of the desktop that goes away by itself.
class Notify {
  // Shows text as a notification in the corner; it goes by itself after a few
  // seconds.
  static show(text as String) as Notification

  // Shows text as a notification in the corner; it goes by itself after a few
  // seconds.
  static show(text as String, opts as NotifyOptions) as Notification

  // Shows text as a notification in the corner; it goes by itself after a few
  // seconds.
  static show(text as String, opts as NotifyOptions, onAction as Fn(String)) as Notification

  // Shows text with a progress bar that stays until the job says it is done.
  static progress(text as String) as ProgressNotification

  // Shows text with a progress bar that stays until the job says it is done.
  static progress(text as String, opts as ProgressNotifyOptions) as ProgressNotification

  // Shows text with a progress bar that stays until the job says it is done.
  static progress(text as String, opts as ProgressNotifyOptions, onAction as Fn(String)) as ProgressNotification
}

// A notification on the desktop: dismiss it early.
class Notification {
  // Takes it away now (nothing happens if it is already gone).
  dismiss()
}

// A notification with a progress bar, for a job that takes a while.
class ProgressNotification {
  // Changes its text, or moves its bar (value out of max).
  update()

  // Changes its text, or moves its bar (value out of max).
  update(progress as ProgressUpdate)

  // The job is over: shows text (if given), drops the bar and goes two
  // seconds later.
  done()

  // The job is over: shows text (if given), drops the bar and goes two
  // seconds later.
  done(text as String)

  // Takes it away now.
  dismiss()
}
