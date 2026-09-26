# FolderAction

`FolderAction` runs your code when files arrive in, change in, or leave a
folder — a drop box that files itself, an inbox that makes a note of every new
download. It works everywhere the Desktop Library is loaded: Scribe,
droplets, and Wrench programs. A droplet is the natural home for one, because
it keeps running after its script finishes.

```wren
import "system/files" for Files
import "wren/stdlib/folder-action" for FolderAction

Files.mkdir("/Home/Inbox")
var watch = FolderAction.watch("/Home/Inbox", {
  "onAdd": Fn.new {|item| System.print("new: %(item["path"])") }
})
```

It is a shortcut for [Bus](help://ref:system/scripting/bus): it subscribes to the
`vfs.itemAdded`, `vfs.itemChanged` and `vfs.itemRemoved` topics and passes
on only the events inside your folder. Handlers run later, like every Bus
handler: after the code that is running now has finished.

### FolderAction.watch(path, handlers)

Starts watching the folder at `path`. `handlers` is a
[Map](help://wren:core:Map) from event name to a function that takes one
parameter:

- `"onAdd"` — a file or folder was created in the folder, or put back there
  from the Trash.
- `"onChange"` — a file in the folder was saved, changed, renamed, or moved
  in or out.
- `"onRemove"` — a file or folder in the folder was moved to the Trash or
  deleted. For a move to the Trash it runs with the item's old path.

Give only the ones you need. Each function receives the event's payload, a
map with the item's `path` and `id`. These are the `vfs.*` topics described
on the [Bus](help://ref:system/scripting/bus) page, with the same caveats.

The watch covers everything below the folder, subfolders included: a file
saved to `/Home/Inbox/2026/a.txt` counts for `/Home/Inbox`. The folder itself
does not count, and `/Home/Inbox2` is a different folder. A trailing `/` on
`path` makes no difference.

`watch` returns a handle with one method, `stop()`. Call it to stop watching;
none of the functions will be called again, and calling it twice does no
harm. [Bus.offAll()](help://ref:system/scripting/bus) stops every watch as well. If you
never stop it, the watch lasts as long as the script's VM.

Mistakes abort the fiber straight away, before anything is watched: an
unknown key such as `"onCreate"` aborts with
`Unknown FolderAction handler 'onCreate' (expected onAdd / onRemove / onChange)`,
and a function with the wrong number of parameters with
`Expected 'Fn' with 1 parameters argument for 'onAdd'`.

```wren
import "wren/stdlib/folder-action" for FolderAction

var watch = FolderAction.watch("/Home/Documents", {
  "onAdd": Fn.new {|item| System.print("added %(item["path"])") },
  "onRemove": Fn.new {|item| System.print("removed %(item["path"])") }
})
// … later, when you're done:
watch.stop()
```

```wren
import "wren/stdlib/folder-action" for FolderAction

var err = Fiber.new {
  FolderAction.watch("/Home/Documents", {"onAdd": Fn.new { System.print("no parameter") }})
}.try()
System.print(err) //> Expected 'Fn' with 1 parameters argument for 'onAdd'
```
