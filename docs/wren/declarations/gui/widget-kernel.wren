// import "gui/widget-kernel" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The root of every widget: a node of the retained tree the renderer draws.
// Its own members are the renderer's; a script uses its subclasses'.
class WidgetNode {
  // The widget's id: unique on the page, and what events name it by
  // (`targets`, `e.id`).
  id as Num // read-only

  // The widgets inside this one, in order.
  childNodes as List(of WidgetNode) // read-only

  // The widget this one is inside, or null.
  parent as WidgetNode or Null

  // The widget this one is inside, or null.
  parent=(value as WidgetNode or Null)

  // Where the widget is in its life: "detached" (not shown yet), "mounted"
  // (on screen) or "disposed".
  lifecycle as "detached" or "mounted" or "disposed" // read-only

  // Puts a widget inside this one, after its other children.
  append(child as WidgetNode) as WidgetNode

  // Puts a widget inside this one at an index (0: first).
  insert(child as WidgetNode, index as Num) as WidgetNode

  // Makes a list of widgets this one's children, in order; the others leave
  // (they are not disposed).
  replaceChildren(children as List(of WidgetNode)) as WidgetNode

  // Takes a child out of this widget; true when it was one.
  remove(child as WidgetNode) as Bool

  // Takes every child out of this widget.
  clearChildren() as WidgetNode

  // Whether a widget is this one or inside it.
  contains(candidate as WidgetNode) as Bool

  // Runs `dispose` when the widget is disposed: a cleanup that lives as long
  // as the widget.
  own(dispose as Fn()) as WidgetNode

  // Applies pending changes to the screen now instead of at the next frame.
  flush()

  // Gives the widget the keyboard focus. A widget not mounted yet, or whose
  // window is not on screen yet (a dialog's field focused in the dialog's
  // Load), takes it once its window shows; one disposed first never does.
  focus() as WidgetNode

  // Gives the widget the keyboard focus. A widget not mounted yet, or whose
  // window is not on screen yet (a dialog's field focused in the dialog's
  // Load), takes it once its window shows; one disposed first never does.
  focus(preventScroll as Bool) as WidgetNode

  // Takes the keyboard focus away from the widget.
  blur() as WidgetNode

  // Makes the widget the active one in its window (a window: brings it to the
  // front).
  activate() as WidgetNode

  // Presses an access key (the letter or digit of an `&x` caption) in the
  // widget's window, as Alt+that key does when nothing handles it — for a
  // host that held the key while its own handler decided. True when a control
  // answered it.
  pressAccessKey(key as String) as Bool

  // Presses the widget's window's default button ("default", Enter's) or
  // cancel button ("cancel", Escape's), as the key does when nothing else
  // takes it — for a host that held the key while its own handler decided.
  // True when there was one to press.
  pressWindowAction(action as "default" or "cancel") as Bool

  // Where the widget is on the screen and how big, in pixels (it must be on
  // screen).
  measure() as Rect

  // Where layout put the widget and how big, in pixels, before any visual
  // transform.
  measureLayout() as Rect

  // Scrolls the widget's containers until it shows: "nearest" (the least
  // scrolling), "start", "center" or "end".
  scrollIntoView() as WidgetNode

  // Scrolls the widget's containers until it shows: "nearest" (the least
  // scrolling), "start", "center" or "end".
  scrollIntoView(block as "nearest" or "start" or "center" or "end") as WidgetNode

  // Scrolls the widget's content to left, top, in pixels.
  scrollTo(left as Num, top as Num) as WidgetNode

  // Scrolls the widget's content to its end (the bottom of a log).
  scrollToEnd() as WidgetNode

  // The selected characters of the widget's text, or null when it has no
  // focus.
  textSelection() as TextSelection or Null

  // Selects the characters from start up to end of the widget's text.
  setTextSelection(selection as TextSelection) as WidgetNode

  // Sends a pointer's events to this widget until it is released, wherever
  // the pointer goes.
  capturePointer(pointerId as Num) as WidgetNode

  // Stops sending a captured pointer's events to this widget.
  releasePointer(pointerId as Num) as WidgetNode

  // Puts text on the clipboard.
  writeClipboard(text as String) as WidgetNode

  // Print this widget and everything under it (roadmap I15).
  print() as WidgetNode

  // Print this widget and everything under it (roadmap I15).
  print(options as PrintOptions) as WidgetNode

  // Takes the widget off the screen for good and releases what it holds; a
  // disposed widget cannot come back.
  dispose()
}
