// import "system/dialog" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record ColorDialogOptions {
  fixed as Bool or Null
  title as String or Null
}

record CustomDialogOptions {
  title as String or Null
  body as WidgetNode or Null
  okLabel as String or Null
  cancelLabel as String or Null
  extraButtons as List(of DialogExtraButton) or Null
  over as Bool or Null
  cancel as Bool or Null
  destructive as Bool or Null
  growBody as Bool or Null
  edgeToEdge as Bool or Null
  primaryEnabled as Bool or Null
  resize as DialogResize or Null
  initialFocus as WidgetNode or Null
  modal as Bool or Null
  agree as List(of String) or Null
}

record DatePromptOptions {
  title as String or Null
  defaultValue as String or Null
  okLabel as String or Null
  cancelLabel as String or Null
}

record DateTimeDialogOptions {
  value as String or Null
  title as String or Null
  okLabel as String or Null
  cancelLabel as String or Null
  type as "date" or "time" or "datetime-local"
  min as String or Null
  max as String or Null
  step as String or Null
  stepBase as String or Null
}

record DialogExtraButton {
  label as String
  value as Any
  leading as Bool or Null
  tooltip as String or Null
}

record DialogResize {
  width as Num
  height as Num
  minWidth as Num
  minHeight as Num
}

record FileFilter {
  label as String
  accept as String
}

record MessageBoxOptions {
  title as String or Null
  buttons as List(of String) or Null
  destructive as List(of String) or Null
  icon as "info" or "warning" or "error" or "question" or Null
  over as Bool or Null
  modal as Bool or Null
  agree as List(of String) or Null
}

record MessageDialogOptions {
  title as String or Null
  okLabel as String or Null
  cancelLabel as String or Null
  defaultButton as "ok" or "cancel" or Null
  destructive as Bool or Null
}

record OpenFileOptions {
  title as String or Null
  folder as String or Null
  kinds as List(of "note" or "image" or "music" or "movie" or "file") or Null
  fileAccept as String or Null
  filters as List(of FileFilter) or Null
  okLabel as String or Null
}

record OpenFolderOptions {
  title as String or Null
  folder as String or Null
  okLabel as String or Null
}

record PickerDialogOptions {
  title as String or Null
}

record ProgressDialogOptions {
  title as String or Null
  message as String or Null
  oneLine as Bool or Null
  opensInactive as Bool or Null
  cancelLabel as String or Null
  onlyButton as Bool or Null
}

record PromptOptions {
  title as String or Null
  defaultValue as String or Null
  placeholder as String or Null
  okLabel as String or Null
  cancelLabel as String or Null
  trim as Bool or Null
  password as Bool or Null
}

record SaveFileOptions {
  description as String or Null
  title as String or Null
  folder as String or Null
  name as String or Null
  okLabel as String or Null
}

// Asks the user something in a dialog box and returns the answer.
class Dialog {
  // Shows message with an OK button, and waits until the user closes it.
  static alert(message as String)

  // Shows message with an OK button, and waits until the user closes it.
  static alert(message as String, opts as MessageDialogOptions)

  // Asks message with OK and Cancel: true for OK, false otherwise.
  static confirm(message as String) as Bool

  // Asks message with OK and Cancel: true for OK, false otherwise.
  static confirm(message as String, opts as MessageDialogOptions) as Bool

  // Shows message with buttons of your own; returns the label of the one
  // chosen, or null (Escape).
  static show(message as String) as String or Null

  // Shows message with buttons of your own; returns the label of the one
  // chosen, or null (Escape).
  static show(message as String, opts as MessageBoxOptions) as String or Null

  // A colour picker starting at color; returns the Color chosen, or null.
  static pickColor() as Color or Null

  // A colour picker starting at color; returns the Color chosen, or null.
  static pickColor(color as Color) as Color or Null

  // A colour picker starting at color; returns the Color chosen, or null.
  static pickColor(color as Color, opts as ColorDialogOptions) as Color or Null

  // A font picker starting at font; returns the Font chosen, or null.
  static pickFont() as Font or Null

  // A font picker starting at font; returns the Font chosen, or null.
  static pickFont(font as Font) as Font or Null

  // A font picker starting at font; returns the Font chosen, or null.
  static pickFont(font as Font, opts as PickerDialogOptions) as Font or Null

  // Opens a "please wait" window with a progress bar, which stays until
  // closed.
  static progress() as ProgressDialog

  // Opens a "please wait" window with a progress bar, which stays until
  // closed.
  static progress(options as ProgressDialogOptions) as ProgressDialog

  // Opens a "please wait" window with a progress bar, which stays until
  // closed.
  static progress(options as ProgressDialogOptions, onCancel as Fn()) as ProgressDialog

  // Asks for a line of text; returns what the user typed, or null on Cancel.
  static prompt(message as String) as String or Null

  // Asks for a line of text; returns what the user typed, or null on Cancel.
  static prompt(message as String, opts as PromptOptions) as String or Null

  // Asks for a date; returns it as "YYYY-MM-DD" ("" if the field was
  // cleared), or null on Cancel.
  static promptDate() as String or Null

  // Asks for a date; returns it as "YYYY-MM-DD" ("" if the field was
  // cleared), or null on Cancel.
  static promptDate(opts as DatePromptOptions) as String or Null

  // A themed calendar and editable date/time field. null cancels; "" clears.
  static pickDateTime(options as DateTimeDialogOptions) as String or Null

  // The desktop's file picker; returns the chosen file's path, or null.
  static openFile() as String or Null

  // The desktop's file picker; returns the chosen file's path, or null.
  static openFile(opts as OpenFileOptions) as String or Null

  // Choose several files; returns only the paths explicitly selected.
  static openFiles() as List(of String) or Null

  // Choose several files; returns only the paths explicitly selected.
  static openFiles(opts as OpenFileOptions) as List(of String) or Null

  // The desktop's folder picker; returns the chosen folder's path, or null.
  static openFolder() as String or Null

  // The desktop's folder picker; returns the chosen folder's path, or null.
  static openFolder(opts as OpenFolderOptions) as String or Null

  // The desktop's Save As picker; returns the path to write to, or null.
  static saveFile() as String or Null

  // The desktop's Save As picker; returns the path to write to, or null.
  static saveFile(opts as SaveFileOptions) as String or Null

  // Shows a dialog around a widget tree, and returns it open.
  static custom() as CustomDialog

  // Shows a dialog around a widget tree, and returns it open.
  static custom(options as CustomDialogOptions) as CustomDialog
}

// A "please wait" window `Dialog.progress` opened: update it, then close it.
class ProgressDialog {
  // Changes the text over the bar.
  setMessage(message as String)

  // Moves the bar to fraction (0 to 1), or null for a bar that just moves.
  setProgress()

  // Moves the bar to fraction (0 to 1), or null for a bar that just moves.
  setProgress(fraction as Num)

  // Takes the window away (the work is done); its cancel is not called.
  close()
}

// An open dialog around a widget tree: wait for its answer, gate or press its
// OK button, or close it.
class CustomDialog {
  // Waits until the user answers: true for OK, false for Cancel (or Escape),
  // or the value of the extra button pressed.
  result() as Any

  // Enables or disables the OK button (and Enter, which presses it).
  setPrimaryEnabled(enabled as Bool)

  // Presses OK, as the user would; nothing while it is disabled.
  accept()

  // Closes the dialog as if cancelled (an answer that came some other way).
  dismiss()
}
