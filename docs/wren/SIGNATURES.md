# Wren binding signatures

Generated from the binding descriptors by `bun scripts/build-wren-signatures.mjs`;
`bun run typecheck` fails when it is stale. Edit the descriptor, then regenerate —
never this file. Each line is the canonical Wren signature, the host method it
reaches (`(Wren)`: answered in the VM), and its types. See `.claude/rules/wren.md`
§ Bindings.

## Storage (service)

Keeps a script's own values between runs: small settings, a high score, recent files.

- `static get(_,_)` → `app-state.Storage.get` — `get(app: string, key: string) → any`. The value stored under key for app, or null when there is none.
- `static set(_,_,_)` → `app-state.Storage.set` — `set(app: string, key: string, value: any)`. Stores value under key for app, replacing what was there.
- `static remove(_,_)` → `app-state.Storage.remove` — `remove(app: string, key: string)`. Forgets the value stored under key for app.
- `static keys(_)` → `app-state.Storage.keys` — `keys(app: string) → List<string>`. The keys app has stored values under, sorted.

## Clipboard (service)

Reads and replaces the text on the system clipboard, the one Copy and Paste use in every app.

- `static lastCopied()` → `clipboard.Clipboard.lastCopied` — `lastCopied() → string`. The text this desktop last copied, whether or not the system clipboard still holds it.
- `static read()` → `clipboard.Clipboard.read` — `read() → string?`. The text on the system clipboard, or null when the browser will not give it up.
- `static write(_)` → `clipboard.Clipboard.write` — `write(text: string)`. Replaces the clipboard's contents with text.

## Dialog (service)

Asks the user something in a dialog box and returns the answer.

- `static alert(_)` → `dialog.Dialog.alert` — `alert(message: string)`. Shows message with an OK button, and waits until the user closes it.
- `static alert(_,_)` → `dialog.Dialog.alert` — `alert(message: string, opts: {title: string?, okLabel: string?, cancelLabel: string?}?)`. Shows message with an OK button, and waits until the user closes it.
- `static confirm(_)` → `dialog.Dialog.confirm` — `confirm(message: string) → bool`. Asks message with OK and Cancel: true for OK, false otherwise.
- `static confirm(_,_)` → `dialog.Dialog.confirm` — `confirm(message: string, opts: {title: string?, okLabel: string?, cancelLabel: string?}?) → bool`. Asks message with OK and Cancel: true for OK, false otherwise.
- `static show(_)` → `dialog.Dialog.show` — `show(message: string) → string?`. Shows message with buttons of your own; returns the label of the one chosen, or null (Escape).
- `static show(_,_)` → `dialog.Dialog.show` — `show(message: string, opts: {title: string?, buttons: List<string>?, icon: ("info" | "warning" | "error" | "question")?}?) → string?`. Shows message with buttons of your own; returns the label of the one chosen, or null (Escape).
- `static pickColor()` → `dialog.Dialog.pickColor` — `pickColor() → string?`. A colour picker starting at color; returns the "#rrggbb" chosen, or null.
- `static pickColor(_)` → `dialog.Dialog.pickColor` — `pickColor(color: string?) → string?`. A colour picker starting at color; returns the "#rrggbb" chosen, or null.
- `static pickColor(_,_)` → `dialog.Dialog.pickColor` — `pickColor(color: string?, opts: {title: string?}?) → string?`. A colour picker starting at color; returns the "#rrggbb" chosen, or null.
- `static pickFont()` → `dialog.Dialog.pickFont` — `pickFont() → Font?`. A font picker starting at font; returns the Font chosen, or null.
- `static pickFont(_)` → `dialog.Dialog.pickFont` — `pickFont(font: Font?) → Font?`. A font picker starting at font; returns the Font chosen, or null.
- `static pickFont(_,_)` → `dialog.Dialog.pickFont` — `pickFont(font: Font?, opts: {title: string?}?) → Font?`. A font picker starting at font; returns the Font chosen, or null.
- `static prompt(_)` → `dialog.Dialog.prompt` — `prompt(message: string) → string?`. Asks for a line of text; returns what the user typed, or null on Cancel.
- `static prompt(_,_)` → `dialog.Dialog.prompt` — `prompt(message: string, opts: {title: string?, defaultValue: string?, placeholder: string?, okLabel: string?, cancelLabel: string?, trim: bool?}?) → string?`. Asks for a line of text; returns what the user typed, or null on Cancel.
- `static promptDate()` → `dialog.Dialog.promptDate` — `promptDate() → string?`. Asks for a date; returns it as "YYYY-MM-DD" ("" if the field was cleared), or null on Cancel.
- `static promptDate(_)` → `dialog.Dialog.promptDate` — `promptDate(opts: {title: string?, defaultValue: string?, okLabel: string?, cancelLabel: string?}?) → string?`. Asks for a date; returns it as "YYYY-MM-DD" ("" if the field was cleared), or null on Cancel.

## FilePicker (service)

The desktop's file pickers: choose a file to open, or where to save one.

- `static openFile()` → `file-picker.FilePicker.openFile` — `openFile() → string?`. The desktop's file picker; returns the chosen file's path, or null.
- `static openFile(_)` → `file-picker.FilePicker.openFile` — `openFile(opts: {title: string?, folder: string?, kinds: List<"note" | "image" | "music" | "movie" | "file">?}?) → string?`. The desktop's file picker; returns the chosen file's path, or null.
- `static saveFile()` → `file-picker.FilePicker.saveFile` — `saveFile() → string?`. The desktop's Save As picker; returns the path to write to, or null.
- `static saveFile(_)` → `file-picker.FilePicker.saveFile` — `saveFile(opts: {title: string?, folder: string?, name: string?}?) → string?`. The desktop's Save As picker; returns the path to write to, or null.

## Font (value)

A font as one immutable value: face, size in pixels, and three styles.

- `static new(_,_)` (Wren) — `new(name: string, size: num)`. A Font in face name at size pixels, with the styles given (none by default).
- `static new(_,_,_)` (Wren) — `new(name: string, size: num, bold: bool?)`. A Font in face name at size pixels, with the styles given (none by default).
- `static new(_,_,_,_)` (Wren) — `new(name: string, size: num, bold: bool?, italic: bool?)`. A Font in face name at size pixels, with the styles given (none by default).
- `static new(_,_,_,_,_)` (Wren) — `new(name: string, size: num, bold: bool?, italic: bool?, underline: bool?)`. A Font in face name at size pixels, with the styles given (none by default).
- `name` — `name: string`. The face: "" for the default, or one of the desktop's faces.
- `size` — `size: num`. The size in pixels, 6 to 96.
- `bold` — `bold: bool`. true when the text is bold.
- `italic` — `italic: bool`. true when the text is italic.
- `underline` — `underline: bool`. true when the text is underlined.
- `toString` → `font.Font.toString` — `toString: string (read-only)`. The face, the size and the styles that are on ("serif 18px bold").
- `withName(_)` → `font.Font.withName` — `withName(name: string) → Font`. A copy in face name.
- `withSize(_)` → `font.Font.withSize` — `withSize(size: num) → Font`. A copy at size pixels.
- `withBold(_)` → `font.Font.withBold` — `withBold(bold: bool) → Font`. A copy, bold or not.
- `withItalic(_)` → `font.Font.withItalic` — `withItalic(italic: bool) → Font`. A copy, italic or not.
- `withUnderline(_)` → `font.Font.withUnderline` — `withUnderline(underline: bool) → Font`. A copy, underlined or not.
- `equals(_)` → `font.Font.equals` — `equals(other: Font) → bool`. Whether other has the same face, size and styles.

## Identity (service)

Who this desktop's user is: the public key that signs what they send, their screen name and profile.

- `static me()` → `identity.Identity.me` — `me() → IdentityCard`. This user's public key, screen name and profile.
- `static setScreenName(_)` → `identity.Identity.setScreenName` — `setScreenName(name: string)`. Changes the user's screen name: what Buzz, Mail and the log-on panel show.
- `static setProfile(_)` → `identity.Identity.setProfile` — `setProfile(text: string)`. Changes the user's profile text (Buzz's Get Info shows it).

## IdentityCard (value)

The public half of the identity: what a script may read.

- `pubkey` — `pubkey: string`. The public key, 64 hex digits: the stable id others know this user by.
- `screenName` — `screenName: string?`. The screen name, or null before the user has chosen one.
- `profile` — `profile: string`. The profile text ("" when empty).

## Notify (service)

Shows a small notice in the corner of the desktop that goes away by itself.

- `static show(_)` → `notify.Notify.show` — `show(text: string) → Notification`. Shows text as a notification in the corner; it goes by itself after a few seconds.
- `static show(_,_)` → `notify.Notify.show` — `show(text: string, opts: {title: string?, timeout: num?}?) → Notification`. Shows text as a notification in the corner; it goes by itself after a few seconds.
- `static progress(_)` → `notify.Notify.progress` — `progress(text: string) → ProgressNotification`. Shows text with a progress bar that stays until the job says it is done.
- `static progress(_,_)` → `notify.Notify.progress` — `progress(text: string, opts: {title: string?}?) → ProgressNotification`. Shows text with a progress bar that stays until the job says it is done.

## Notification (class)

A notification on the desktop: dismiss it early.

- `dismiss()` → `notify.Notification.dismiss` — `dismiss()`. Takes it away now (nothing happens if it is already gone).

## ProgressNotification (class)

A notification with a progress bar, for a job that takes a while.

- `update()` → `notify.ProgressNotification.update` — `update()`. Changes its text, or moves its bar (value out of max).
- `update(_)` → `notify.ProgressNotification.update` — `update(progress: {text: string?, value: num?, max: num?}?)`. Changes its text, or moves its bar (value out of max).
- `done()` → `notify.ProgressNotification.done` — `done()`. The job is over: shows text (if given), drops the bar and goes two seconds later.
- `done(_)` → `notify.ProgressNotification.done` — `done(text: string?)`. The job is over: shows text (if given), drops the bar and goes two seconds later.
- `dismiss()` → `notify.ProgressNotification.dismiss` — `dismiss()`. Takes it away now.

## App (service)

Launches, arranges and controls other apps: the Standard Suite every app answers, and each app's own verbs.

- `static list()` → `scripting/apps.App.list` — `list() → List<AppInfo>`. Every app on the desktop: id, label, kind, category, icon, and whether it is running.
- `static exists(_)` → `scripting/apps.App.exists` — `exists(id: string) → bool`. Whether an app with this id is installed.
- `static isRunning(_)` → `scripting/apps.App.isRunning` — `isRunning(id: string) → bool`. Whether the app is running now (a window open, a tray icon, a service).
- `static launch(_)` → `scripting/apps.App.launch` — `launch(id: string)`. Starts the app: a windowed app shows its window; a wallpaper, screensaver or game starts.
- `static activate(_)` → `scripting/apps.App.activate` — `activate(id: string)`. Launches the app if it is not running and brings a window of it to the front.
- `static quit(_)` → `scripting/apps.App.quit` — `quit(id: string)`. Asks the app to quit, as its Quit menu would: it may ask to save first.
- `static kill(_)` → `scripting/apps.App.kill` — `kill(id: string)`. Ends the app at once, without asking it to save.
- `static show(_)` → `scripting/apps.App.show` — `show(id: string)`. Shows the app's windows (a windowed app only: others abort with KIND_MISMATCH).
- `static hide(_)` → `scripting/apps.App.hide` — `hide(id: string)`. Hides the app's windows without quitting it (a windowed app only).
- `static isVisible(_)` → `scripting/apps.App.isVisible` — `isVisible(id: string) → bool`. Whether a window of the app shows (a wallpaper, screensaver or game: whether it runs).
- `static windows(_)` → `scripting/apps.App.windows` — `windows(id: string) → List<Win>`. The app's open windows, as Win handles (none for a wallpaper, screensaver or game).
- `static windowCount(_)` → `scripting/apps.App.windowCount` — `windowCount(id: string) → int`. How many windows the app has open.
- `static tell(_,_)` → `scripting/apps.App.tell` — `tell(id: string, verb: string) → any`. Calls a verb the app declares, with its arguments (a Map), and returns the verb's answer.
- `static tell(_,_,_)` → `scripting/apps.App.tell` — `tell(id: string, verb: string, args: any?) → any`. Calls a verb the app declares, with its arguments (a Map), and returns the verb's answer.
- `static tell(_,_,_,_)` → `scripting/apps.App.tell` — `tell(id: string, verb: string, args: any?, options: {timeout: num?, window: string?}?) → any`. Calls a verb the app declares, with its arguments (a Map), and returns the verb's answer.

## AppInfo (value)

One app on the desktop, as `App.list` reports it.

- `id` — `id: string`. Its id (`calc`).
- `label` — `label: string`. Its name as the Start menu shows it (`Calculator`).
- `kind` — `kind: string`. "app", "game", "wallpaper" or "saver".
- `category` — `category: string`. Its Start-menu category.
- `icon` — `icon: string?`. Its icon's `px-*` class, if it has one.
- `isRunning` — `isRunning: bool`. Whether it is running now.

## Win (class)

One window of an app, as App.windows hands it over: read where it is, move it, close it.

- `app` → `scripting/apps.Win.app` — `app: string (read-only)`. The id of the app it belongs to.
- `id` → `scripting/apps.Win.id` — `id: string (read-only)`. Its id, stable while it is open.
- `label` → `scripting/apps.Win.label` — `label: string (read-only)`. Its title.
- `group` → `scripting/apps.Win.group` — `group: string? (read-only)`. Its group, shared by the windows of one app cluster; null when it has none.
- `minimized` → `scripting/apps.Win.minimized` — `minimized: bool (read-only)`. Whether it is minimized.
- `focused` → `scripting/apps.Win.focused` — `focused: bool (read-only)`. Whether it is the active window.
- `bounds` → `scripting/apps.Win.bounds` — `bounds: List<num> (read-only)`. Where it is: [left, top, width, height] in pixels.
- `refresh()` → `scripting/apps.Win.refresh` — `refresh()`. Reads its properties again, now.
- `setTitle(_)` → `scripting/apps.Win.setTitle` — `setTitle(title: string)`. Changes its title.
- `setBounds(_)` → `scripting/apps.Win.setBounds` — `setBounds(bounds: List<num>)`. Moves and sizes it: [left, top, width, height] in pixels (kept on screen).
- `close()` → `scripting/apps.Win.close` — `close()`. Closes it, as its close box would (the app may ask to save).
- `focus()` → `scripting/apps.Win.focus` — `focus()`. Brings it to the front and makes it the active window.
- `minimize()` → `scripting/apps.Win.minimize` — `minimize()`. Minimizes it.
- `restore()` → `scripting/apps.Win.restore` — `restore()`. Restores it from minimized and raises it.

## Bus (service)

Listens for desktop events (a window opened, a file added) and sends events of your own to other scripts.

- `static on(_,_)` → `scripting/bus.Bus.on` — `on(topic: string, handler: Fn(payload)) → Subscription`. Calls handler with each event's payload on topic, until cancelled.
- `static onAny(_)` → `scripting/bus.Bus.onAny` — `onAny(handler: Fn(topic, payload)) → Subscription`. Calls handler with the topic and payload of every event on the public topics, until cancelled.
- `static emit(_)` → `scripting/bus.Bus.emit` — `emit(topic: string)`. Sends payload to every listener on topic (other scripts included).
- `static emit(_,_)` → `scripting/bus.Bus.emit` — `emit(topic: string, payload: any?)`. Sends payload to every listener on topic (other scripts included).
- `static publicTopics()` → `scripting/bus.Bus.publicTopics` — `publicTopics() → List<string>`. The desktop's public topics, the ones onAny listens to.

## Subscription (class)

A subscription `Bus.on` or `Bus.onAny` made: cancel it to stop listening.

- `active` → `scripting/bus.Subscription.active` — `active: bool (read-only)`. Whether it still delivers events.
- `cancel()` → `scripting/bus.Subscription.cancel` — `cancel()`. Stops it for good.

## Time (service)

The desktop's clock: the time now, and a pause.

- `static now()` → `time.Time.now` — `now() → num`. The time now, as milliseconds since 1 January 1970 UTC.
- `static yyyymmdd()` → `time.Time.yyyymmdd` — `yyyymmdd() → string`. Today's date as eight digits, year first ("20030923").
- `static sleep(_)` → `time.Time.sleep` — `sleep(ms: num)`. Waits ms milliseconds, then carries on.

## Date (value)

One moment in local time, read all at once so its parts always agree.

- `static now()` → `time.Date.now` — `now() → Date`. The local date and time now (in the desktop's year, 2003).
- `static fromEpoch(_)` → `time.Date.fromEpoch` — `fromEpoch(ms: num) → Date`. The local date and time ms milliseconds after 1 January 1970 UTC.
- `year` — `year: num`. The year.
- `month` — `month: num`. The month, 1 (January) to 12.
- `day` — `day: num`. The day of the month, 1 to 31.
- `weekday` — `weekday: num`. The day of the week, 0 (Sunday) to 6 (Saturday).
- `hour` — `hour: num`. The hour, 0 to 23.
- `minute` — `minute: num`. The minute, 0 to 59.
- `second` — `second: num`. The second, 0 to 59.
- `millisecond` — `millisecond: num`. The millisecond, 0 to 999.
- `epoch` — `epoch: num`. Milliseconds since 1 January 1970 UTC: the moment itself.

## Timer (service)

Runs code later, or again and again, while the rest of the program carries on.

- `static every(_,_)` → `timers.Timer.every` — `every(ms: num, fn: Fn()) → TimerHandle`. Runs fn every ms milliseconds (more than 0), starting ms from now, until it is cancelled.
- `static after(_,_)` → `timers.Timer.after` — `after(ms: num, fn: Fn()) → TimerHandle`. Runs fn once, ms milliseconds from now (0 or more).

## TimerHandle (class)

A timer `Timer.every` or `Timer.after` made: pause it, change its pace, or cancel it.

- `interval` → `timers.TimerHandle.interval` — `interval: num`. Its milliseconds. Setting it starts the wait again from now.
- `interval=(_)` → `timers.TimerHandle.interval=` — `interval=(value: num)`. Its milliseconds. Setting it starts the wait again from now.
- `enabled` → `timers.TimerHandle.enabled` — `enabled: bool`. false pauses it; true starts it again from now. A cancelled or finished timer reads false.
- `enabled=(_)` → `timers.TimerHandle.enabled=` — `enabled=(value: bool)`. false pauses it; true starts it again from now. A cancelled or finished timer reads false.
- `cancel()` → `timers.TimerHandle.cancel` — `cancel()`. Stops it for good.

## VFS (service)

Reads and writes files on the desktop's filesystem, the same one Filer shows.

- `static TRASH` (Wren) — `TRASH = "/Home/Trash"`. The Trash folder's path.
- `static unmount(_)` → `vfs.VFS.unmount` — `unmount(path: string)`. Ejects the removable volume mounted at path (a disc); its files stay stored.
- `static isEjectable(_)` → `vfs.VFS.isEjectable` — `isEjectable(path: string) → bool`. Whether path is a removable volume Eject would unmount (a mounted disc).
- `static listMounts()` → `vfs.VFS.listMounts` — `listMounts() → List<MountInfo>`. Every mounted volume: where it is, what stores it, and whether it can be written.
- `static list(_)` → `vfs.VFS.list` — `list(path: string) → List<VfsEntry>`. The files and folders in the folder at path, as VfsEntry values.
- `static stat(_)` → `vfs.VFS.stat` — `stat(path: string) → VfsEntry?`. The entry at path, or null if nothing is there.
- `static exists(_)` → `vfs.VFS.exists` — `exists(path: string) → bool`. Whether a file or folder is at path.
- `static isWritablePath(_)` → `vfs.VFS.isWritablePath` — `isWritablePath(path: string) → bool`. Whether path can be written: it lies under a mount that accepts changes there.
- `static isSharedPath(_)` → `vfs.VFS.isSharedPath` — `isSharedPath(path: string) → bool`. Whether path is a folder this desktop shares with its neighbors on YoreNet.
- `static read(_)` → `vfs.VFS.read` — `read(path: string) → VfsEntry`. The entry at path; aborts with `ENOENT: <path>` if nothing is there.
- `static write(_,_)` → `vfs.VFS.write` — `write(path: string, record: {id: string?, parentId: string?, name: string?, type: string?, path: string?, parent: string?, modifiedAt: num?, writable: bool?, versioning: bool?, target: string?, body: string?, file: string?, mime: string?, size: num?, kind: string?, origName: string?, originalPath: string?, x: num?, y: num?, hidden: bool?, creator: string?}) → VfsEntry`. Writes an entry to path and returns it as stored.
- `static openWrite(_)` → `vfs.VFS.openWrite` — `openWrite(path: string) → VfsWriter`. Opens a file for writing piece by piece (created or emptied, or appended to), as a VfsWriter.
- `static openWrite(_,_)` → `vfs.VFS.openWrite` — `openWrite(path: string, opts: {append: bool?, mime: string?, versioning: bool?, deferPersistence: bool?}?) → VfsWriter`. Opens a file for writing piece by piece (created or emptied, or appended to), as a VfsWriter.
- `static storageQuotaShortfall(_)` → `vfs.VFS.storageQuotaShortfall` — `storageQuotaShortfall(bytesNeeded: num) → string?`. null when bytesNeeded more bytes fit in the browser's storage, else why they do not.
- `static mkdir(_)` → `vfs.VFS.mkdir` — `mkdir(path: string) → VfsEntry`. Creates the folder at path (its parent must exist) and returns it; a folder already there is kept.
- `static patch(_,_)` → `vfs.VFS.patch` — `patch(path: string, partial: {id: string?, parentId: string?, name: string?, type: string?, path: string?, parent: string?, modifiedAt: num?, writable: bool?, versioning: bool?, target: string?, body: string?, file: string?, mime: string?, size: num?, kind: string?, origName: string?, originalPath: string?, x: num?, y: num?, hidden: bool?, creator: string?}) → VfsEntry`. Changes some of the fields of the entry at path and returns it.
- `static rename(_,_)` → `vfs.VFS.rename` — `rename(srcPath: string, dstPath: string) → VfsEntry`. Renames (or moves, within one volume) the item at srcPath to dstPath; returns it.
- `static copy(_,_)` → `vfs.VFS.copy` — `copy(srcPath: string, dstPath: string) → VfsEntry`. Copies the file at srcPath to dstPath (across volumes too) and returns the copy.
- `static move(_,_)` → `vfs.VFS.move` — `move(srcPath: string, dstPath: string) → VfsEntry`. Moves the item at srcPath to dstPath within one volume; returns it.
- `static readBlob(_)` → `vfs.VFS.readBlob` — `readBlob(path: string) → bytes`. The raw bytes of the file at path, as a String of bytes, however the file stores them.
- `static readText(_)` → `vfs.VFS.readText` — `readText(path: string) → string`. The text of the file at path (a note, a `.txt`, a `.wren` script), decoded as UTF-8.
- `static writeText(_,_)` → `vfs.VFS.writeText` — `writeText(path: string, text: string) → VfsEntry`. Writes text to path as a text file and returns the file's entry.
- `static writeBlob(_,_)` → `vfs.VFS.writeBlob` — `writeBlob(path: string, bytes: bytes) → VfsEntry`. Writes raw bytes to path as a file and returns its entry; the kind is guessed from the extension.
- `static readFork(_,_)` → `vfs.VFS.readFork` — `readFork(path: string, name: string) → bytes?`. The named alternate stream of the file at path (a Mac resource fork is "rsrc"), or null.
- `static readURL(_)` → `vfs.VFS.readURL` — `readURL(path: string) → string`. A URL for the file at path that a picture or player can load, valid for a few minutes.
- `static remove(_)` → `vfs.VFS.remove` — `remove(path: string)`. Deletes the item at path for good, with its version history. Moving it to the Trash is kinder: `moveToTrash`.
- `static statById(_)` → `vfs.VFS.statById` — `statById(id: string) → VfsEntry?`. The entry with id (it survives renames and moves), or null if it is gone.
- `static readById(_)` → `vfs.VFS.readById` — `readById(id: string) → VfsEntry`. The entry with id; aborts with `ENOENT` if it is gone.
- `static writeById(_,_)` → `vfs.VFS.writeById` — `writeById(id: string, record: {id: string?, parentId: string?, name: string?, type: string?, path: string?, parent: string?, modifiedAt: num?, writable: bool?, versioning: bool?, target: string?, body: string?, file: string?, mime: string?, size: num?, kind: string?, origName: string?, originalPath: string?, x: num?, y: num?, hidden: bool?, creator: string?}) → VfsEntry`. Replaces the entry with id (wherever it now is) with record; returns it.
- `static patchById(_,_)` → `vfs.VFS.patchById` — `patchById(id: string, partial: {id: string?, parentId: string?, name: string?, type: string?, path: string?, parent: string?, modifiedAt: num?, writable: bool?, versioning: bool?, target: string?, body: string?, file: string?, mime: string?, size: num?, kind: string?, origName: string?, originalPath: string?, x: num?, y: num?, hidden: bool?, creator: string?}) → VfsEntry`. Changes some fields of the entry with id; returns it.
- `static removeById(_)` → `vfs.VFS.removeById` — `removeById(id: string)`. Deletes the entry with id for good. Nothing happens if it is already gone.
- `static renameById(_)` → `vfs.VFS.renameById` — `renameById(id: string) → VfsEntry`. Renames the entry with id, or moves it into the folder with parentId; returns it.
- `static renameById(_,_)` → `vfs.VFS.renameById` — `renameById(id: string, options: {name: string?, parentId: string?}?) → VfsEntry`. Renames the entry with id, or moves it into the folder with parentId; returns it.
- `static listVersionsById(_)` → `vfs.VFS.listVersionsById` — `listVersionsById(id: string) → List<FileVersion>`. The saved versions of the file with id, oldest first (see `listVersions`).
- `static listVersions(_)` → `vfs.VFS.listVersions` — `listVersions(path: string) → List<FileVersion>`. The saved versions of the file at path, oldest first: each overwrite keeps the old contents.
- `static readVersionById(_,_)` → `vfs.VFS.readVersionById` — `readVersionById(id: string, vid: num) → FileVersionRecord?`. One saved version of the file with id, with the record as it was; null if there is none.
- `static restoreVersionById(_,_)` → `vfs.VFS.restoreVersionById` — `restoreVersionById(id: string, vid: num) → VfsEntry`. Puts a saved version back as the file's contents; returns the file.
- `static deleteVersionById(_,_)` → `vfs.VFS.deleteVersionById` — `deleteVersionById(id: string, vid: num)`. Forgets one saved version of the file with id.
- `static pathFor(_)` → `vfs.VFS.pathFor` — `pathFor(id: string) → string?`. The path of the entry with id now, or null if it is gone.
- `static mkAlias(_,_)` → `vfs.VFS.mkAlias` — `mkAlias(path: string, target: string) → VfsEntry`. Creates an alias at path that opens target; returns it.
- `static resolveAlias(_)` → `vfs.VFS.resolveAlias` — `resolveAlias(path: string) → VfsEntry?`. The entry an alias at path finally leads to (path's own entry if it is no alias), or null if a link is missing.
- `static resolveAlias(_,_)` → `vfs.VFS.resolveAlias` — `resolveAlias(path: string, limit: int?) → VfsEntry?`. The entry an alias at path finally leads to (path's own entry if it is no alias), or null if a link is missing.
- `static uniqueName(_,_)` → `vfs.VFS.uniqueName` — `uniqueName(parent: string, base: string) → string`. base, or base with " (2)", " (3)"… before its extension: the first name not taken in the folder parent.
- `static moveToTrash(_)` → `vfs.VFS.moveToTrash` — `moveToTrash(path: string) → string`. Moves the item at path to the Trash and returns its path there.
- `static restoreFromTrash(_)` → `vfs.VFS.restoreFromTrash` — `restoreFromTrash(trashPath: string) → string`. Moves an item out of the Trash to where it was (beside it, if that name is taken); returns its path.
- `static emptyTrash()` → `vfs.VFS.emptyTrash` — `emptyTrash()`. Deletes everything in the Trash for good.
- `static isUserReadOnly(_)` → `vfs.VFS.isUserReadOnly` — `isUserReadOnly(path: string) → bool`. Whether Filer treats path as read-only for the user (system folders under /Home such as the Trash itself).

## MountInfo (value)

One mounted volume, as listMounts reports it.

- `path` — `path: string`. Where it is mounted.
- `backend` — `backend: string`. Its kind of storage ("user-fs", "static-fs", "net-fs", …).
- `writable` — `writable: "yes" | "partial" | "no"`. Whether it can be written: every path, some paths, or none.

## VfsEntry (value)

A file or folder on the desktop's filesystem, as VFS reports it.

- `id` — `id: string?`. Its id: it survives renames and moves (VFS.statById).
- `parentId` — `parentId: string?`. Its folder's id.
- `name` — `name: string?`. Its name, with any extension.
- `type` — `type: string?`. Its kind: "folder", "note", "image", "music", "movie", "file", "alias", "app"…
- `path` — `path: string?`. Its full path.
- `parent` — `parent: string?`. Its folder's path.
- `modifiedAt` — `modifiedAt: num?`. When it last changed, in milliseconds since 1970.
- `writable` — `writable: bool?`. Whether it can be changed.
- `versioning` — `versioning: bool?`. Whether overwriting it keeps a version (false: no history).
- `target` — `target: string?`. An alias's target path.
- `body` — `body: string?`. A note's text, or an image inline as a data URL.
- `file` — `file: string?`. A seeded file's static asset URL.
- `mime` — `mime: string?`. Its media type ("image/png").
- `size` — `size: num?`. Its size in bytes.
- `kind` — `kind: string?`. An app entry's kind ("app", "game", "wallpaper", "saver").
- `origName` — `origName: string?`. The name it arrived with (a dropped file).
- `originalPath` — `originalPath: string?`. In the Trash: where it came from.
- `x` — `x: num?`. Its position on the desktop, left.
- `y` — `y: num?`. Its position on the desktop, top.
- `hidden` — `hidden: bool?`. Present on former-label aliases: list() omits them, stat() still finds them.
- `creator` — `creator: string?`. The app that made it ("script" for a script's).

## VfsWriter (class)

A file being written piece by piece: VFS.openWrite made it.

- `path` → `vfs/open-write.VfsWriter.path` — `path: string (read-only)`. The file's path.
- `size` → `vfs/open-write.VfsWriter.size` — `size: num (read-only)`. Current logical byte length, including deferred mutations.
- `write(_)` → `vfs/open-write.VfsWriter.write` — `write(data: bytes)`. Append bytes and persist (or buffer when deferPersistence is enabled).
- `truncate(_)` → `vfs/open-write.VfsWriter.truncate` — `truncate(size: num)`. Shrink the file to `size` bytes (0 ≤ size ≤ current).
- `flush()` → `vfs/open-write.VfsWriter.flush` — `flush()`. Persist buffered mutations, if any.
- `close()` → `vfs/open-write.VfsWriter.close` — `close()`. Finish the writer. Further write/truncate reject.
- `abort()` → `vfs/open-write.VfsWriter.abort` — `abort()`. Abandon the writer without deleting the partial file — resume later with `openWrite(path, { append: true })`. Same as close() for durability.

## FileVersion (value)

One saved version of a file: its number, when it was saved, and its size.

- `vid` — `vid: num`. The version's number (VFS.restoreVersionById takes it).
- `ts` — `ts: num`. When it was saved, in milliseconds since 1970.
- `size` — `size: num`. Its size in bytes.
- `type` — `type: string?`. The file's type then.

## FileVersionRecord (value)

One saved version of a file, with the record as it was.

- `vid` — `vid: num`. The version's number (VFS.restoreVersionById takes it).
- `recordId` — `recordId: string`. The id of the file it is a version of.
- `ts` — `ts: num`. When it was saved, in milliseconds since 1970.
- `size` — `size: num`. Its size in bytes.
- `snapshot` — `snapshot: StoredRecord`. The file's record as it was.

## StoredRecord (value)

A stored file's record as a version saved it: its fields, id and name included.

- `id` — `id: string`. Its id: it survives renames and moves (VFS.statById).
- `parentId` — `parentId: string?`. Its folder's id.
- `name` — `name: string`. Its name, with any extension.
- `type` — `type: string`. Its kind: "folder", "note", "image", "music", "movie", "file", "alias", "app"…
- `path` — `path: string?`. Its full path.
- `parent` — `parent: string?`. Its folder's path.
- `modifiedAt` — `modifiedAt: num`. When it last changed, in milliseconds since 1970.
- `writable` — `writable: bool?`. Whether it can be changed.
- `versioning` — `versioning: bool?`. Whether overwriting it keeps a version (false: no history).
- `target` — `target: string?`. An alias's target path.
- `body` — `body: string?`. A note's text, or an image inline as a data URL.
- `file` — `file: string?`. A seeded file's static asset URL.
- `mime` — `mime: string?`. Its media type ("image/png").
- `size` — `size: num?`. Its size in bytes.
- `kind` — `kind: string?`. An app entry's kind ("app", "game", "wallpaper", "saver").
- `origName` — `origName: string?`. The name it arrived with (a dropped file).
- `originalPath` — `originalPath: string?`. In the Trash: where it came from.
- `x` — `x: num?`. Its position on the desktop, left.
- `y` — `y: num?`. Its position on the desktop, top.
- `hidden` — `hidden: bool?`. Present on former-label aliases: list() omits them, stat() still finds them.
- `creator` — `creator: string?`. The app that made it ("script" for a script's).

## Event (value)

What every event handler and on<Event> closure receives: button1_Click(e), digitClick(e) { display.text = display.text + e.sender.text }, text1.onKeyDown {|e| … }. Key events are a KeyEvent, mouse events a MouseEvent, drags a DragEvent — each is an Event. A handler that declares no parameter just ignores it.

- `sender` — `sender: Control | Form | Menu`. The control, form or menu item the event happened to.
- `type` — `type: string`. The event's name: "Click", "KeyDown", "MouseMove" …
- `defaultPrevented` (Wren) — `defaultPrevented: bool (read-only)`. Whether preventDefault() was called.
- `toString` (Wren) — `toString: string (read-only)`. The event and its sender, as text.
- `preventDefault()` (Wren) — `preventDefault()`. KeyDown: the key's default does not happen — the character is not typed, Enter does not press the Default button, a menu shortcut does not run. MouseDown: the click this press makes does not run. Other events have no default.

## KeyEvent (value is Event)

What KeyDown and KeyUp handlers receive — an Event with the key: if (e.ctrl && e.key == "s") { e.preventDefault() … }. The caret keys (arrows, Home, End, Tab) and the clipboard chords are the browser's and cannot be stopped.

- `key` — `key: string`. The key as the browser names it: "a", "A", "7", " " (Space), "Enter", "Escape", "Backspace", "ArrowUp", "F5".
- `repeat` — `repeat: bool`. Whether the key is held down and repeating.
- `ctrl` — `ctrl: bool`. Whether Ctrl was held.
- `shift` — `shift: bool`. Whether Shift was held.
- `alt` — `alt: bool`. Whether Alt (Option) was held.
- `meta` — `meta: bool`. Whether ⌘ (or the Windows key) was held.

## MouseEvent (value is Event)

What MouseDown, MouseUp and MouseMove handlers receive — an Event with the pointer: e.button, e.x, e.y.

- `button` — `button: ("left" | "right" | "middle")?`. MouseDown/MouseUp: "left", "right" or "middle" (null for MouseMove).
- `buttons` — `buttons: List<"left" | "right" | "middle">`. The buttons held, as a List ("left", "right", "middle").
- `x` — `x: num`. Pixels from the sender's left edge.
- `y` — `y: num`. Pixels from the sender's top edge.
- `ctrl` — `ctrl: bool`. Whether Ctrl was held.
- `shift` — `shift: bool`. Whether Shift was held.
- `alt` — `alt: bool`. Whether Alt (Option) was held.
- `meta` — `meta: bool`. Whether ⌘ (or the Windows key) was held.

## DragEvent (value is Event)

The one event object every drag and drop handler receives — an Event (sender, type) with the drag's own members. `Fruit_DragStart(e) { e.data = Fruit.selected }`, `Basket_DragOver(e) { e.accept() }`, `Basket_Drop(e) { Basket.items.add(e.data) }`; a shared handler or `Basket.onDrop {|e| … }` gets the same object.

- `x` — `x: num`. Where the pointer is, in pixels from the left of the sender.
- `y` — `y: num`. Where the pointer is, in pixels from the top of the sender.
- `state` — `state: ("enter" | "over" | "leave")?`. DragOver: "enter" as the drag arrives, "over" as it moves, "leave" as it goes.
- `paths` — `paths: List<path>?`. Files from Filer: the list of their full paths. Null for a control's drag.
- `data` (Wren) — `data: any`. What the drag carries: the dragged control, unless DragStart set something else (any value). For files from Filer, their paths.
- `data=(_)` (Wren) — `data=(value: any)`. What the drag carries: the dragged control, unless DragStart set something else (any value). For files from Filer, their paths.
- `dropped` (Wren) — `dropped: bool (read-only)`. DragEnd: whether a Drop handler took the drag.
- `target` (Wren) — `target: (Control | Form | Menu)? (read-only)`. DragEnd: the control or form it was dropped on (null when nothing took it).
- `accept()` (Wren) — `accept()`. DragOver: take the drop here (the outline lights up). A target with a DragOver handler takes nothing it does not accept; one with none takes whatever AllowDrop lets in.
- `preventDefault()` (Wren) — `preventDefault()`. DragStart: do not drag after all. DragOver: the same as accept(), as in a browser.

## Control (class)

The base of every control: its name, where it is, whether it shows, its tag and group, and the focus and stacking methods.

- `name` (Wren) — `name: string? (read-only)`. The identifier code uses for this control: a member of its form (button1, or Forms.Main.button1 from elsewhere). Starts with a lowercase letter; letters, digits and underscores only.
- `left` → `control.left` — `left: num`. Distance from the left edge of the form, in pixels.
- `left=(_)` → `control.left=` — `left=(value: num)`. Distance from the left edge of the form, in pixels.
- `top` → `control.top` — `top: num`. Distance from the top edge of the form, in pixels.
- `top=(_)` → `control.top=` — `top=(value: num)`. Distance from the top edge of the form, in pixels.
- `width` → `control.width` — `width: num`. Width of the control, in pixels.
- `width=(_)` → `control.width=` — `width=(value: num)`. Width of the control, in pixels.
- `height` → `control.height` — `height: num`. Height of the control, in pixels.
- `height=(_)` → `control.height=` — `height=(value: num)`. Height of the control, in pixels.
- `visible` → `control.visible` — `visible: bool`. Whether the control is shown at run time. The designer always shows it.
- `visible=(_)` → `control.visible=` — `visible=(value: bool)`. Whether the control is shown at run time. The designer always shows it.
- `tag` (Wren) — `tag: any`. Text to keep with the control. In code, tag holds any value (a Map, a List, a number) and starts as this text.
- `tag=(_)` (Wren) — `tag=(value: any)`. Text to keep with the control. In code, tag holds any value (a Map, a List, a number) and starts as this text.
- `group` → `control.group` — `group: text`. A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order — a keypad or a board as one list. Blank is no group.
- `group=(_)` → `control.group=` — `group=(value: text)`. A set this control belongs to. this.group("digits") lists every control whose Group is digits, in Tab order — a keypad or a board as one list. Blank is no group.
- `setFocus()` → `control.setFocus` — `setFocus()`. Gives the control the keyboard focus.
- `move(_,_)` → `control.move` — `move(left: num, top: num)`. Moves the control (and resizes it, given a width and height) in one step.
- `move(_,_,_)` → `control.move` — `move(left: num, top: num, width: num?)`. Moves the control (and resizes it, given a width and height) in one step.
- `move(_,_,_,_)` → `control.move` — `move(left: num, top: num, width: num?, height: num?)`. Moves the control (and resizes it, given a width and height) in one step.
- `bringToFront()` → `control.bringToFront` — `bringToFront()`. Puts the control in front of the other controls in its container.
- `sendToBack()` → `control.sendToBack` — `sendToBack()`. Puts the control behind the other controls in its container.
- `remove()` (Wren) — `remove()`. Takes the control off its form. It keeps its properties and handlers and can be added again.

## VisualControl (class is Control)

The base of every control with a face: enabled, the Tab order, a tooltip, colours, a Font, and drag and drop.

- `enabled` → `visualcontrol.enabled` — `enabled: bool`. Whether the control responds to the user.
- `enabled=(_)` → `visualcontrol.enabled=` — `enabled=(value: bool)`. Whether the control responds to the user.
- `backColor` → `visualcontrol.backColor` — `backColor: color?`. Background colour. Theme follows the desktop's light/dark palette.
- `backColor=(_)` → `visualcontrol.backColor=` — `backColor=(value: color?)`. Background colour. Theme follows the desktop's light/dark palette.
- `draggable` → `visualcontrol.draggable` — `draggable: bool`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `draggable=(_)` → `visualcontrol.draggable=` — `draggable=(value: bool)`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `allowDrop` → `visualcontrol.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `allowDrop=(_)` → `visualcontrol.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `tabIndex` → `visualcontrol.tabIndex` — `tabIndex: int`. The control's position in the form's Tab order.
- `tabIndex=(_)` → `visualcontrol.tabIndex=` — `tabIndex=(value: int)`. The control's position in the form's Tab order.
- `toolTip` → `visualcontrol.toolTip` — `toolTip: text`. Text shown when the pointer rests on the control at run time.
- `toolTip=(_)` → `visualcontrol.toolTip=` — `toolTip=(value: text)`. Text shown when the pointer rests on the control at run time.
- `foreColor` → `visualcontrol.foreColor` — `foreColor: color?`. Text colour. Theme follows the desktop's light/dark palette.
- `foreColor=(_)` → `visualcontrol.foreColor=` — `foreColor=(value: color?)`. Text colour. Theme follows the desktop's light/dark palette.
- `font` → `visualcontrol.font` — `font: Font`. The text's Font: face, size and styles, as one value. Change it with the Font's with… methods: title.font = title.font.withSize(24).withBold(true).
- `font=(_)` → `visualcontrol.font=` — `font=(value: Font)`. The text's Font: face, size and styles, as one value. Change it with the Font's with… methods: title.font = title.font.withSize(24).withBold(true).

## PictureBox (class is VisualControl)

A picture, a surface to draw on (line, circle, print…), and a container for other controls.

- `static new()` (Wren) — `new()`. Makes a PictureBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `picture` → `picturebox.picture` — `picture: path`. A picture shown behind the drawing: type a file path, or browse for one.
- `picture=(_)` → `picturebox.picture=` — `picture=(value: path)`. A picture shown behind the drawing: type a file path, or browse for one.
- `stretch` → `picturebox.stretch` — `stretch: bool`. Whether the picture is stretched to fill the box.
- `stretch=(_)` → `picturebox.stretch=` — `stretch=(value: bool)`. Whether the picture is stretched to fill the box.
- `borderStyle` → `picturebox.borderStyle` — `borderStyle: "none" | "fixed"`. Whether the box has a border.
- `borderStyle=(_)` → `picturebox.borderStyle=` — `borderStyle=(value: "none" | "fixed")`. Whether the box has a border.
- `drawWidth` → `picturebox.drawWidth` — `drawWidth: num`. How wide line, box and circle draw, in pixels.
- `drawWidth=(_)` → `picturebox.drawWidth=` — `drawWidth=(value: num)`. How wide line, box and circle draw, in pixels.
- `currentX` → `picturebox.currentX` — `currentX: num`. Where the next print writes, from the left, in pixels.
- `currentX=(_)` → `picturebox.currentX=` — `currentX=(value: num)`. Where the next print writes, from the left, in pixels.
- `currentY` → `picturebox.currentY` — `currentY: num`. Where the next print writes, from the top, in pixels.
- `currentY=(_)` → `picturebox.currentY=` — `currentY=(value: num)`. Where the next print writes, from the top, in pixels.
- `cls()` → `picturebox.cls` — `cls()`. Clears everything drawn; CurrentX/CurrentY go to 0, 0.
- `line(_,_,_,_)` → `picturebox.line` — `line(x1: num, y1: num, x2: num, y2: num)`. Draws a line in ForeColor (or the colour given, a Color value), DrawWidth wide.
- `line(_,_,_,_,_)` → `picturebox.line` — `line(x1: num, y1: num, x2: num, y2: num, color: color?)`. Draws a line in ForeColor (or the colour given, a Color value), DrawWidth wide.
- `box(_,_,_,_)` → `picturebox.box` — `box(x: num, y: num, width: num, height: num)`. Draws a rectangle's outline in ForeColor.
- `fillBox(_,_,_,_,_)` → `picturebox.fillBox` — `fillBox(x: num, y: num, width: num, height: num, color: color)`. Fills a rectangle with the colour given.
- `circle(_,_,_)` → `picturebox.circle` — `circle(x: num, y: num, radius: num)`. Draws a circle's outline around (x, y) in ForeColor (or the colour given).
- `circle(_,_,_,_)` → `picturebox.circle` — `circle(x: num, y: num, radius: num, color: color?)`. Draws a circle's outline around (x, y) in ForeColor (or the colour given).
- `fillCircle(_,_,_,_)` → `picturebox.fillCircle` — `fillCircle(x: num, y: num, radius: num, color: color)`. Fills a circle with the colour given.
- `pset(_,_)` → `picturebox.pset` — `pset(x: num, y: num)`. Sets one pixel to ForeColor (or the colour given).
- `pset(_,_,_)` → `picturebox.pset` — `pset(x: num, y: num, color: color?)`. Sets one pixel to ForeColor (or the colour given).
- `print(_)` → `picturebox.print` — `print(text: text)`. Writes text at CurrentX, CurrentY; the next print goes on the line below.
- `refresh()` → `picturebox.refresh` — `refresh()`. Runs Paint now (after clearing, when AutoRedraw is off).
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the box.
- `onPaint(_)` (Wren) — `onPaint(fn: Fn(e))`. Draw here: runs when the box is first shown, resized, or refreshed.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the box.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Label (class is VisualControl)

Text the user reads: a caption, a result, an access key for the next control.

- `static new()` (Wren) — `new()`. Makes a Label at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `label.text` — `text: text`. The text displayed in the label. Line breaks are kept. An & before a letter makes it an access key that moves the focus to the next control in Tab order.
- `text=(_)` → `label.text=` — `text=(value: text)`. The text displayed in the label. Line breaks are kept. An & before a letter makes it an access key that moves the focus to the next control in Tab order.
- `alignment` → `label.alignment` — `alignment: "left" | "right" | "center"`. How the text is aligned inside the label.
- `alignment=(_)` → `label.alignment=` — `alignment=(value: "left" | "right" | "center")`. How the text is aligned inside the label.
- `useMnemonic` → `label.useMnemonic` — `useMnemonic: bool`. Whether an & in the text marks an access key. Off shows every & as written.
- `useMnemonic=(_)` → `label.useMnemonic=` — `useMnemonic=(value: bool)`. Whether an & in the text marks an access key. Off shows every & as written.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the label.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the label.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## TextBox (class is VisualControl)

An editable text field (one line, or several).

- `static new()` (Wren) — `new()`. Makes a TextBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `textbox.text` — `text: text`. The text in the box.
- `text=(_)` → `textbox.text=` — `text=(value: text)`. The text in the box.
- `alignment` → `textbox.alignment` — `alignment: "left" | "right" | "center"`. How the text is aligned inside the box.
- `alignment=(_)` → `textbox.alignment=` — `alignment=(value: "left" | "right" | "center")`. How the text is aligned inside the box.
- `multiline` → `textbox.multiline` — `multiline: bool`. Whether the box holds several lines.
- `multiline=(_)` → `textbox.multiline=` — `multiline=(value: bool)`. Whether the box holds several lines.
- `password` → `textbox.password` — `password: bool`. Whether typed characters are hidden behind dots (a password field).
- `password=(_)` → `textbox.password=` — `password=(value: bool)`. Whether typed characters are hidden behind dots (a password field).
- `locked` → `textbox.locked` — `locked: bool`. Whether the text can be read but not edited.
- `locked=(_)` → `textbox.locked=` — `locked=(value: bool)`. Whether the text can be read but not edited.
- `maxLength` → `textbox.maxLength` — `maxLength: num`. The most characters allowed; 0 is no limit.
- `maxLength=(_)` → `textbox.maxLength=` — `maxLength=(value: num)`. The most characters allowed; 0 is no limit.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user changed the text (typing, pasting, cutting). Setting text from code raises nothing.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked in the box.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked in the box.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## GroupBox (class is VisualControl)

A captioned frame around related controls; its RadioButtons are one set.

- `static new()` (Wren) — `new()`. Makes a GroupBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `groupbox.text` — `text: text`. The title on the frame's top edge.
- `text=(_)` → `groupbox.text=` — `text=(value: text)`. The title on the frame's top edge.
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the frame.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the frame.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Button (class is VisualControl)

A push button: the user clicks it (or presses its access key) to act.

- `static new()` (Wren) — `new()`. Makes a Button at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `button.text` — `text: text`. The text displayed on the button. An & before a letter makes it the access key.
- `text=(_)` → `button.text=` — `text=(value: text)`. The text displayed on the button. An & before a letter makes it the access key.
- `default` → `button.default` — `default: bool`. Whether Enter clicks this button at run time (unless another button has the focus). One per form.
- `default=(_)` → `button.default=` — `default=(value: bool)`. Whether Enter clicks this button at run time (unless another button has the focus). One per form.
- `cancel` → `button.cancel` — `cancel: bool`. Whether Escape clicks this button at run time. One per form.
- `cancel=(_)` → `button.cancel=` — `cancel=(value: bool)`. Whether Escape clicks this button at run time. One per form.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The button was clicked (or its key was pressed).
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## CheckBox (class is VisualControl)

An on/off option with a caption.

- `static new()` (Wren) — `new()`. Makes a CheckBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `checkbox.text` — `text: text`. The text beside the box. An & before a letter makes it the access key.
- `text=(_)` → `checkbox.text=` — `text=(value: text)`. The text beside the box. An & before a letter makes it the access key.
- `value` → `checkbox.value` — `value: bool`. Whether the box is checked.
- `value=(_)` → `checkbox.value=` — `value=(value: bool)`. Whether the box is checked.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user checked or cleared the box.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## RadioButton (class is VisualControl)

One of a set of exclusive options: the RadioButtons in one container are one set.

- `static new()` (Wren) — `new()`. Makes a RadioButton at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `text` → `radiobutton.text` — `text: text`. The text beside the button. An & before a letter makes it the access key.
- `text=(_)` → `radiobutton.text=` — `text=(value: text)`. The text beside the button. An & before a letter makes it the access key.
- `value` → `radiobutton.value` — `value: bool`. Whether this option is the chosen one. Choosing it clears the others in its container.
- `value=(_)` → `radiobutton.value=` — `value=(value: bool)`. Whether this option is the chosen one. Choosing it clears the others in its container.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user chose this option.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## ComboBox (class is VisualControl)

A drop-down list of items the user picks one from.

- `static new()` (Wren) — `new()`. Makes a ComboBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `items` (Wren) — `items: any`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `items=(_)` (Wren) — `items=(value: any)`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `sorted` → `combobox.sorted` — `sorted: bool`. Whether the items are shown in alphabetical order.
- `sorted=(_)` → `combobox.sorted=` — `sorted=(value: bool)`. Whether the items are shown in alphabetical order.
- `selectedIndex` → `combobox.selectedIndex` — `selectedIndex: int?`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selectedIndex=(_)` → `combobox.selectedIndex=` — `selectedIndex=(value: int?)`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selected` → `combobox.selected` — `selected: text?`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `selected=(_)` → `combobox.selected=` — `selected=(value: text?)`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user picked an item.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user picked an item (e.sender.selected is it).
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## ListBox (class is VisualControl)

A scrolling list of items the user picks from.

- `static new()` (Wren) — `new()`. Makes a ListBox at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `items` (Wren) — `items: any`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `items=(_)` (Wren) — `items=(value: any)`. The items, live: add(x), insert(i, x), removeAt(i), clear(), count, [i], [i] = x, indexOf(x), and every Sequence method (for, map, where, join, toList). items = ["a", "b"] replaces them all. Items are text.
- `sorted` → `listbox.sorted` — `sorted: bool`. Whether the items are shown in alphabetical order.
- `sorted=(_)` → `listbox.sorted=` — `sorted=(value: bool)`. Whether the items are shown in alphabetical order.
- `selectedIndex` → `listbox.selectedIndex` — `selectedIndex: int?`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selectedIndex=(_)` → `listbox.selectedIndex=` — `selectedIndex=(value: int?)`. Which item is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selected` → `listbox.selected` — `selected: text?`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `selected=(_)` → `listbox.selected=` — `selected=(value: text?)`. The selected item's text, or null. Setting it selects that item (it must be in the list); null clears.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user picked an item (e.sender.selected is it).
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked an item.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## HSlider (class is VisualControl)

A horizontal slider the user drags to a value between Min and Max.

- `static new()` (Wren) — `new()`. Makes a HSlider at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `value` → `hslider.value` — `value: num`. The current position, between Min and Max.
- `value=(_)` → `hslider.value=` — `value=(value: num)`. The current position, between Min and Max.
- `min` → `hslider.min` — `min: num`. The value at the start of the track.
- `min=(_)` → `hslider.min=` — `min=(value: num)`. The value at the start of the track.
- `max` → `hslider.max` — `max: num`. The value at the end of the track.
- `max=(_)` → `hslider.max=` — `max=(value: num)`. The value at the end of the track.
- `smallChange` → `hslider.smallChange` — `smallChange: num`. How far one arrow key moves it.
- `smallChange=(_)` → `hslider.smallChange=` — `smallChange=(value: num)`. How far one arrow key moves it.
- `largeChange` → `hslider.largeChange` — `largeChange: num`. How far one Page key moves it.
- `largeChange=(_)` → `hslider.largeChange=` — `largeChange=(value: num)`. How far one Page key moves it.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user settled on a value (a drag released, a key pressed).
- `onScroll(_)` (Wren) — `onScroll(fn: Fn(e))`. The thumb is being dragged.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## VSlider (class is VisualControl)

A vertical slider (Min at the bottom) the user drags to a value between Min and Max.

- `static new()` (Wren) — `new()`. Makes a VSlider at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `value` → `vslider.value` — `value: num`. The current position, between Min and Max.
- `value=(_)` → `vslider.value=` — `value=(value: num)`. The current position, between Min and Max.
- `min` → `vslider.min` — `min: num`. The value at the start of the track.
- `min=(_)` → `vslider.min=` — `min=(value: num)`. The value at the start of the track.
- `max` → `vslider.max` — `max: num`. The value at the end of the track.
- `max=(_)` → `vslider.max=` — `max=(value: num)`. The value at the end of the track.
- `smallChange` → `vslider.smallChange` — `smallChange: num`. How far one arrow key moves it.
- `smallChange=(_)` → `vslider.smallChange=` — `smallChange=(value: num)`. How far one arrow key moves it.
- `largeChange` → `vslider.largeChange` — `largeChange: num`. How far one Page key moves it.
- `largeChange=(_)` → `vslider.largeChange=` — `largeChange=(value: num)`. How far one Page key moves it.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. The user settled on a value (a drag released, a key pressed).
- `onScroll(_)` (Wren) — `onScroll(fn: Fn(e))`. The thumb is being dragged.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Image (class is VisualControl)

A picture from a file, fitted into the control or stretched to fill it.

- `static new()` (Wren) — `new()`. Makes a Image at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `picture` → `image.picture` — `picture: path`. The picture to show: type a file path, or browse for one with the button beside it.
- `picture=(_)` → `image.picture=` — `picture=(value: path)`. The picture to show: type a file path, or browse for one with the button beside it.
- `stretch` → `image.stretch` — `stretch: bool`. Whether the picture is stretched to fill the control, or fitted inside it.
- `stretch=(_)` → `image.stretch=` — `stretch=(value: bool)`. Whether the picture is stretched to fill the control, or fitted inside it.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the picture.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the picture.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## ProgressBar (class is VisualControl)

A bar that shows how far along something is, between Min and Max.

- `static new()` (Wren) — `new()`. Makes a ProgressBar at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `value` → `progressbar.value` — `value: num`. How far along the bar is, between Min and Max.
- `value=(_)` → `progressbar.value=` — `value=(value: num)`. How far along the bar is, between Min and Max.
- `min` → `progressbar.min` — `min: num`. The value of an empty bar.
- `min=(_)` → `progressbar.min=` — `min=(value: num)`. The value of an empty bar.
- `max` → `progressbar.max` — `max: num`. The value of a full bar.
- `max=(_)` → `progressbar.max=` — `max=(value: num)`. The value of a full bar.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the bar.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## DirList (class is VisualControl)

The folders from the root down to Path, for the user to open.

- `static new()` (Wren) — `new()`. Makes a DirList at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `path` → `dirlist.path` — `path: path`. The open folder. Double-clicking a folder opens it.
- `path=(_)` → `dirlist.path=` — `path=(value: path)`. The open folder. Double-clicking a folder opens it.
- `onChange(_)` (Wren) — `onChange(fn: Fn(e))`. Path changed (a folder was opened).
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user selected a folder.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## FileList (class is VisualControl)

The files in a folder, matching a pattern, for the user to pick from.

- `static new()` (Wren) — `new()`. Makes a FileList at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `path` → `filelist.path` — `path: path`. The folder whose files are listed, e.g. /Home/Documents.
- `path=(_)` → `filelist.path=` — `path=(value: path)`. The folder whose files are listed, e.g. /Home/Documents.
- `pattern` → `filelist.pattern` — `pattern: text`. Which files to list: wildcards separated by ; (*.txt;*.md). *.* lists all.
- `pattern=(_)` → `filelist.pattern=` — `pattern=(value: text)`. Which files to list: wildcards separated by ; (*.txt;*.md). *.* lists all.
- `items` → `filelist.items` — `items: List<string> (read-only)`. The names of the files listed, as a List.
- `selectedIndex` → `filelist.selectedIndex` — `selectedIndex: int?`. Which file is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selectedIndex=(_)` → `filelist.selectedIndex=` — `selectedIndex=(value: int?)`. Which file is selected, counting from 0; null when none is. Setting it (null clears it) raises no Click.
- `selected` → `filelist.selected` — `selected: text?`. The selected file's name, or null. Setting it selects that file (it must be listed); null clears.
- `selected=(_)` → `filelist.selected=` — `selected=(value: text?)`. The selected file's name, or null. Setting it selects that file (it must be listed); null clears.
- `reload()` → `filelist.reload` — `reload()`. Reads the folder again (files added or removed since show up).
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user selected a file.
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked a file.
- `onGotFocus(_)` (Wren) — `onGotFocus(fn: Fn(e))`. The control received the keyboard focus.
- `onLostFocus(_)` (Wren) — `onLostFocus(fn: Fn(e))`. The control lost the keyboard focus.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down while the control had the focus: e.key ("a", "Enter", "ArrowUp"), e.ctrl, e.shift, e.alt, e.meta, e.repeat. e.preventDefault() keeps its default from happening (the character typed, the Default button).
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up while the control had the focus: e.key and the modifiers.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Shape (class is Control)

A drawn figure — rectangle, square, oval, circle, rounded — with a fill and an outline.

- `static new()` (Wren) — `new()`. Makes a Shape at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `shape` → `shape.shape` — `shape: "rectangle" | "square" | "oval" | "circle" | "roundedRectangle" | "roundedSquare"`. The figure drawn in the control's rectangle.
- `shape=(_)` → `shape.shape=` — `shape=(value: "rectangle" | "square" | "oval" | "circle" | "roundedRectangle" | "roundedSquare")`. The figure drawn in the control's rectangle.
- `fillStyle` → `shape.fillStyle` — `fillStyle: "transparent" | "solid"`. Whether the inside is filled with FillColor.
- `fillStyle=(_)` → `shape.fillStyle=` — `fillStyle=(value: "transparent" | "solid")`. Whether the inside is filled with FillColor.
- `fillColor` → `shape.fillColor` — `fillColor: color?`. The inside's colour when FillStyle is Solid.
- `fillColor=(_)` → `shape.fillColor=` — `fillColor=(value: color?)`. The inside's colour when FillStyle is Solid.
- `borderColor` → `shape.borderColor` — `borderColor: color?`. The outline's colour.
- `borderColor=(_)` → `shape.borderColor=` — `borderColor=(value: color?)`. The outline's colour.
- `borderStyle` → `shape.borderStyle` — `borderStyle: "transparent" | "solid"`. Whether the outline is drawn.
- `borderStyle=(_)` → `shape.borderStyle=` — `borderStyle=(value: "transparent" | "solid")`. Whether the outline is drawn.
- `borderWidth` → `shape.borderWidth` — `borderWidth: num`. The outline's width, in pixels.
- `borderWidth=(_)` → `shape.borderWidth=` — `borderWidth=(value: num)`. The outline's width, in pixels.

## Line (class is Control)

A drawn line across the control's rectangle: horizontal, vertical or diagonal.

- `static new()` (Wren) — `new()`. Makes a Line at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `direction` → `line.direction` — `direction: "horizontal" | "vertical" | "down" | "up"`. Which way the line crosses the control's rectangle.
- `direction=(_)` → `line.direction=` — `direction=(value: "horizontal" | "vertical" | "down" | "up")`. Which way the line crosses the control's rectangle.
- `borderColor` → `line.borderColor` — `borderColor: color?`. The line's colour.
- `borderColor=(_)` → `line.borderColor=` — `borderColor=(value: color?)`. The line's colour.
- `borderWidth` → `line.borderWidth` — `borderWidth: num`. The line's width, in pixels.
- `borderWidth=(_)` → `line.borderWidth=` — `borderWidth=(value: num)`. The line's width, in pixels.

## Row (class is Control)

A layout box whose controls flow from left to right, spaced and aligned.

- `static new()` (Wren) — `new()`. Makes a Row at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `enabled` → `row.enabled` — `enabled: bool`. Whether the control responds to the user.
- `enabled=(_)` → `row.enabled=` — `enabled=(value: bool)`. Whether the control responds to the user.
- `backColor` → `row.backColor` — `backColor: color?`. Background colour. Theme follows the desktop's light/dark palette.
- `backColor=(_)` → `row.backColor=` — `backColor=(value: color?)`. Background colour. Theme follows the desktop's light/dark palette.
- `draggable` → `row.draggable` — `draggable: bool`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `draggable=(_)` → `row.draggable=` — `draggable=(value: bool)`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `allowDrop` → `row.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `allowDrop=(_)` → `row.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `spacing` → `row.spacing` — `spacing: num`. The gap between the controls inside, in pixels.
- `spacing=(_)` → `row.spacing=` — `spacing=(value: num)`. The gap between the controls inside, in pixels.
- `padding` → `row.padding` — `padding: num`. The space inside the box's edges, in pixels.
- `padding=(_)` → `row.padding=` — `padding=(value: num)`. The space inside the box's edges, in pixels.
- `justify` → `row.justify` — `justify: "start" | "center" | "end" | "between"`. Where the controls sit from left to right: packed at the start, centred, at the end, or spread out.
- `justify=(_)` → `row.justify=` — `justify=(value: "start" | "center" | "end" | "between")`. Where the controls sit from left to right: packed at the start, centred, at the end, or spread out.
- `align` → `row.align` — `align: "start" | "center" | "end" | "stretch"`. Where the controls sit across the box; Stretch makes them fill it.
- `align=(_)` → `row.align=` — `align=(value: "start" | "center" | "end" | "stretch")`. Where the controls sit across the box; Stretch makes them fill it.
- `borderStyle` → `row.borderStyle` — `borderStyle: "none" | "fixed"`. Whether the box draws a border at run time.
- `borderStyle=(_)` → `row.borderStyle=` — `borderStyle=(value: "none" | "fixed")`. Whether the box draws a border at run time.
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the box (not a control in it).
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Column (class is Control)

A layout box whose controls flow from top to bottom, spaced and aligned.

- `static new()` (Wren) — `new()`. Makes a Column at run time, with its default properties. Set them, give it handlers, then this.add(it).
- `enabled` → `column.enabled` — `enabled: bool`. Whether the control responds to the user.
- `enabled=(_)` → `column.enabled=` — `enabled=(value: bool)`. Whether the control responds to the user.
- `backColor` → `column.backColor` — `backColor: color?`. Background colour. Theme follows the desktop's light/dark palette.
- `backColor=(_)` → `column.backColor=` — `backColor=(value: color?)`. Background colour. Theme follows the desktop's light/dark palette.
- `draggable` → `column.draggable` — `draggable: bool`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `draggable=(_)` → `column.draggable=` — `draggable=(value: bool)`. Whether the user can drag the control at run time: press and move it. DragStart lets code say what the drag carries (e.data); DragEnd says where it went.
- `allowDrop` → `column.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `allowDrop=(_)` → `column.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the control at run time: dragged controls (DragOver, then Drop) and files from Filer (Drop, with e.paths).
- `spacing` → `column.spacing` — `spacing: num`. The gap between the controls inside, in pixels.
- `spacing=(_)` → `column.spacing=` — `spacing=(value: num)`. The gap between the controls inside, in pixels.
- `padding` → `column.padding` — `padding: num`. The space inside the box's edges, in pixels.
- `padding=(_)` → `column.padding=` — `padding=(value: num)`. The space inside the box's edges, in pixels.
- `justify` → `column.justify` — `justify: "start" | "center" | "end" | "between"`. Where the controls sit from top to bottom: packed at the start, centred, at the end, or spread out.
- `justify=(_)` → `column.justify=` — `justify=(value: "start" | "center" | "end" | "between")`. Where the controls sit from top to bottom: packed at the start, centred, at the end, or spread out.
- `align` → `column.align` — `align: "start" | "center" | "end" | "stretch"`. Where the controls sit across the box; Stretch makes them fill it.
- `align=(_)` → `column.align=` — `align=(value: "start" | "center" | "end" | "stretch")`. Where the controls sit across the box; Stretch makes them fill it.
- `borderStyle` → `column.borderStyle` — `borderStyle: "none" | "fixed"`. Whether the box draws a border at run time.
- `borderStyle=(_)` → `column.borderStyle=` — `borderStyle=(value: "none" | "fixed")`. Whether the box draws a border at run time.
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time inside this one, at its Left/Top.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the box (not a control in it).
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the control: e.button ("left", "right", "middle"), e.x, e.y (pixels from its top-left) and the modifiers. e.preventDefault() stops the click it would make.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the control: e.button, e.x, e.y.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the control: e.x, e.y; e.buttons lists the ones held.
- `onDragStart(_)` (Wren) — `onDragStart(fn: Fn(e))`. The user started dragging the control (Draggable). Set e.data to what the drag carries; e.preventDefault() stops it.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the control (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the control (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.
- `onDragEnd(_)` (Wren) — `onDragEnd(fn: Fn(e))`. A drag of the control ended. e.dropped says whether something took it, e.target what (the control or form it was dropped on).

## Form (class)

The base of your form's class (`class Form1 is Form`). Inside it, `this` is the form (or just its members: text, width); another form is Forms.<Name>. Its handlers are named Form_Load, Form_Click, …

- `name` → `form.name` — `name: string (read-only)`. The form's class name.
- `text` → `form.text` — `text: text`. The window's title.
- `text=(_)` → `form.text=` — `text=(value: text)`. The window's title.
- `width` → `form.width` — `width: num`. Client width, in pixels.
- `width=(_)` → `form.width=` — `width=(value: num)`. Client width, in pixels.
- `height` → `form.height` — `height: num`. Client height, in pixels.
- `height=(_)` → `form.height=` — `height=(value: num)`. Client height, in pixels.
- `backColor` → `form.backColor` — `backColor: color?`. Background colour.
- `backColor=(_)` → `form.backColor=` — `backColor=(value: color?)`. Background colour.
- `visible` (Wren) — `visible: bool`. Whether the form's window is showing. Setting it shows or hides the form.
- `visible=(_)` (Wren) — `visible=(value: bool)`. Whether the form's window is showing. Setting it shows or hides the form.
- `allowDrop` → `form.allowDrop` — `allowDrop: bool`. Whether things can be dropped on the form: dragged controls and files from Filer (Form_Drop).
- `allowDrop=(_)` → `form.allowDrop=` — `allowDrop=(value: bool)`. Whether things can be dropped on the form: dragged controls and files from Filer (Form_Drop).
- `controls` → `form.controls` — `controls: List<Control> (read-only)`. Every control on the form, in Tab order (run-time ones included), as a List.
- `show()` (Wren) — `show()`. Shows the form, loading it first (Form_Load runs). The code after it runs at once.
- `showDialog()` (Wren) — `showDialog() → any`. Loads the form fresh and shows it as a dialog: the code after it waits, and the program's other windows with it, until the dialog closes. Returns what the dialog passed to close(result) — null when the user closed its window. showDialog(arg) hands arg to the dialog's Form_Load(arg): var contact = Forms.Card.showDialog(blank).
- `showDialog(_)` (Wren) — `showDialog(arg: any?) → any`. Loads the form fresh and shows it as a dialog: the code after it waits, and the program's other windows with it, until the dialog closes. Returns what the dialog passed to close(result) — null when the user closed its window. showDialog(arg) hands arg to the dialog's Form_Load(arg): var contact = Forms.Card.showDialog(blank).
- `hide()` (Wren) — `hide()`. Hides the form. It stays loaded: its controls keep their values. (A dialog ends with close(result) instead.)
- `load()` (Wren) — `load()`. Loads the form without showing it (Form_Load runs once).
- `close()` (Wren) — `close()`. Unloads the form: Form_Unload runs, then its window closes. When no form is left loaded the program ends. A dialog's showDialog returns result: close({"name": NameText.text}) (null when none is given).
- `close(_)` (Wren) — `close(result: any?)`. Unloads the form: Form_Unload runs, then its window closes. When no form is left loaded the program ends. A dialog's showDialog returns result: close({"name": NameText.text}) (null when none is given).
- `add(_)` (Wren) — `add(control: Control) → Control`. Puts a control made at run time (Button.new()) on the form, at its Left/Top. A GroupBox, PictureBox, Row or Column has add(control) too.
- `group(_)` → `form.group` — `group(name: text) → List<Control>`. Every control on the form whose Group is name, in Tab order, as a List: for (key in this.group("digits")) …
- `printForm()` → `form.printForm` — `printForm()`. Prints the form's client area as it looks now — typed text, moved controls and all — using Print Setup's page.
- `popup(_)` → `form.popup` — `popup(menu: Menu | List<Menu>)`. Pops up a menu — a Menu (its items) or a List of Menus — at the mouse, or at x, y in the form's client area (pixels). A click runs the item's Click as the next event; popup itself returns at once.
- `popup(_,_)` → `form.popup` — `popup(menu: Menu | List<Menu>, x: num?)`. Pops up a menu — a Menu (its items) or a List of Menus — at the mouse, or at x, y in the form's client area (pixels). A click runs the item's Click as the next event; popup itself returns at once.
- `popup(_,_,_)` → `form.popup` — `popup(menu: Menu | List<Menu>, x: num?, y: num?)`. Pops up a menu — a Menu (its items) or a List of Menus — at the mouse, or at x, y in the form's client area (pixels). A click runs the item's Click as the next event; popup itself returns at once.
- `onUnload(_)` (Wren) — `onUnload(fn: Fn(e))`. The form is closing (close(), or the user closed its window).
- `onResize(_)` (Wren) — `onResize(fn: Fn(e))`. The form's client area changed size: when it first shows, when the user resizes its window, or when code sets Width/Height. Anchored controls have already moved.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user clicked the form (not a control).
- `onDblClick(_)` (Wren) — `onDblClick(fn: Fn(e))`. The user double-clicked the form.
- `onKeyDown(_)` (Wren) — `onKeyDown(fn: Fn(e))`. A key went down anywhere in the form's window (after the focused control heard it): e.key, e.ctrl … A shortcut: if (e.ctrl && e.key == "s") { e.preventDefault() … }.
- `onKeyUp(_)` (Wren) — `onKeyUp(fn: Fn(e))`. A key came up anywhere in the form's window.
- `onMouseDown(_)` (Wren) — `onMouseDown(fn: Fn(e))`. A mouse button went down over the form: e.button, e.x, e.y.
- `onMouseUp(_)` (Wren) — `onMouseUp(fn: Fn(e))`. A mouse button came up over the form.
- `onMouseMove(_)` (Wren) — `onMouseMove(fn: Fn(e))`. The pointer moved over the form: e.x, e.y, e.buttons.
- `onDragOver(_)` (Wren) — `onDragOver(fn: Fn(e))`. A drag is over the form (AllowDrop). e.state is "enter", "over" or "leave"; call e.accept() to take the drop here.
- `onDrop(_)` (Wren) — `onDrop(fn: Fn(e))`. Something was dropped on the form (AllowDrop): e.data is what the drag carried (the dragged control, unless its DragStart set other data), or e.paths the files from Filer; e.x and e.y say where.

## Menu (class)

A menu item: one from the Menu Editor (a variable by its name, like a control), or one made in code with Menu.new(text) — Menu.new(text) {|e| … } handles its Click. Add made items to a submenu, or pass them to popup.

- `static new(_)` (Wren) — `new(text: text)`. A new item made in code (Menu.new("Open") {|e| … } handles its Click).
- `static new(_,_)` (Wren) — `new(text: text, fn: Fn(e)?)`. A new item made in code (Menu.new("Open") {|e| … } handles its Click).
- `name` (Wren) — `name: string? (read-only)`. The item's name (null if made in code).
- `text` → `menu.text` — `text: text`. What the menu shows.
- `text=(_)` → `menu.text=` — `text=(value: text)`. What the menu shows.
- `checked` → `menu.checked` — `checked: bool`. Whether the item shows a check mark.
- `checked=(_)` → `menu.checked=` — `checked=(value: bool)`. Whether the item shows a check mark.
- `enabled` → `menu.enabled` — `enabled: bool`. Whether the item can be clicked (a disabled item is greyed, its shortcut ignored).
- `enabled=(_)` → `menu.enabled=` — `enabled=(value: bool)`. Whether the item can be clicked (a disabled item is greyed, its shortcut ignored).
- `visible` → `menu.visible` — `visible: bool`. Whether the item is in the menu. popup still shows a hidden item's own items.
- `visible=(_)` → `menu.visible=` — `visible=(value: bool)`. Whether the item is in the menu. popup still shows a hidden item's own items.
- `shortcut` → `menu.shortcut` — `shortcut: string?`. The key that clicks it while the form is focused: "Ctrl+S", "F5"; null for none.
- `shortcut=(_)` → `menu.shortcut=` — `shortcut=(value: string?)`. The key that clicks it while the form is focused: "Ctrl+S", "F5"; null for none.
- `tag` (Wren) — `tag: any`. Any value your code keeps with the item; it starts as the Menu Editor's text.
- `tag=(_)` (Wren) — `tag=(value: any)`. Any value your code keeps with the item; it starts as the Menu Editor's text.
- `items` → `menu.items` — `items: List<Menu> (read-only)`. The item's own items (its submenu), as a List of Menus.
- `add(_)` → `menu.add` — `add(item: Menu) → Menu`. Adds a Menu to this item's submenu — at the end, or at index — and returns it.
- `add(_,_)` → `menu.add` — `add(item: Menu, index: int?) → Menu`. Adds a Menu to this item's submenu — at the end, or at index — and returns it.
- `remove(_)` → `menu.remove` — `remove(item: Menu)`. Takes a Menu out of this item's submenu.
- `clear()` → `menu.clear` — `clear()`. Empties this item's submenu.
- `onClick(_)` (Wren) — `onClick(fn: Fn(e))`. The user picked the item (or pressed its shortcut). e.sender is the item, so one handler can serve several. Item.onClick {|e| … } runs after the item's named handler, if it has one; null takes it off.

## Program (service)

The running program. (App is the scripting system's class for other apps, so Wrench's is Program.)

- `static title` → `program.title` — `title: string (read-only)`. The project's name (its file name without .wrench).
- `static path` → `program.path` — `path: string (read-only)`. The folder the project is saved in.
- `static end()` → `program.end` — `end()`. Ends the program at once, without Form_Unload (VB6's End).
- `static beep()` → `program.beep` — `beep()`. Plays the system beep.

## Screen (service)

The desktop the program runs on.

- `static width` → `screen.width` — `width: num (read-only)`. The desktop's width, in pixels.
- `static height` → `screen.height` — `height: num (read-only)`. The desktop's height, in pixels.

## Color (service)

Colours for ForeColor, BackColor and friends, as "#rrggbb" strings. Color.theme (null) follows the desktop's light/dark palette.

- `static black` (Wren) — `black = "#000000"`. #000000
- `static white` (Wren) — `white = "#ffffff"`. #ffffff
- `static gray` (Wren) — `gray = "#808080"`. #808080
- `static silver` (Wren) — `silver = "#c0c0c0"`. #c0c0c0
- `static red` (Wren) — `red = "#ff0000"`. #ff0000
- `static maroon` (Wren) — `maroon = "#800000"`. #800000
- `static yellow` (Wren) — `yellow = "#ffff00"`. #ffff00
- `static olive` (Wren) — `olive = "#808000"`. #808000
- `static green` (Wren) — `green = "#00ff00"`. #00ff00
- `static teal` (Wren) — `teal = "#008080"`. #008080
- `static cyan` (Wren) — `cyan = "#00ffff"`. #00ffff
- `static blue` (Wren) — `blue = "#0000ff"`. #0000ff
- `static navy` (Wren) — `navy = "#000080"`. #000080
- `static magenta` (Wren) — `magenta = "#ff00ff"`. #ff00ff
- `static purple` (Wren) — `purple = "#800080"`. #800080
- `static orange` (Wren) — `orange = "#ffa500"`. #ffa500
- `static theme` (Wren) — `theme = null`. Follow the desktop's theme colour.
- `static rgb(_,_,_)` (Wren) — `rgb(red: num, green: num, blue: num) → color`. A colour from three numbers 0–255, as "#rrggbb".

## Align (service)

Values for Alignment.

- `static left` (Wren) — `left = "left"`. Left-justified.
- `static right` (Wren) — `right = "right"`. Right-justified.
- `static center` (Wren) — `center = "center"`. Centred.

## PrintDocument (value)

A document to print, built in code with no printing in between: var doc = PrintDocument.new(), doc.font = Font.new("serif", 18), doc.line("Invoice"), doc.pageBreak(), then Printer.print(doc). Each line keeps the Font set when it was added.

- `static new()` (Wren) — `new()`. An empty document: one page, the default 14-pixel Font.
- `font` (Wren) — `font: Font`. The Font the next lines are added in.
- `font=(_)` (Wren) — `font=(value: Font)`. The Font the next lines are added in.
- `pageCount` (Wren) — `pageCount: int (read-only)`. How many pages the document has so far.
- `toString` (Wren) — `toString: string (read-only)`. The document, as text: how many pages it has.
- `line()` (Wren) — `line()`. Adds one line (any value, as text; a "\n" inside starts another line). line() adds a blank line.
- `line(_)` (Wren) — `line(text: any? = "")`. Adds one line (any value, as text; a "\n" inside starts another line). line() adds a blank line.
- `pageBreak()` (Wren) — `pageBreak()`. Starts the next page.

## Printer (service)

Prints a PrintDocument on the page Print Setup chose, unless the options say otherwise.

- `static print(_)` → `printer.print` — `print(doc: PrintDocument)`. Prints doc; options may set orientation and margin. A document with nothing on it prints nothing.
- `static print(_,_)` → `printer.print` — `print(doc: PrintDocument, options: {orientation: ("portrait" | "landscape")?, margin: ("normal" | "narrow" | "none")?}?)`. Prints doc; options may set orientation and margin. A document with nothing on it prints nothing.
