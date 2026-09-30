// import "gui/widget-kernel" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The root of every widget: a node of the retained tree the renderer draws.
// Its own members are the renderer's; a script uses its subclasses'.
class WidgetNode {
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

  // Gives the widget the keyboard focus (it must be on screen).
  focus() as WidgetNode

  // Gives the widget the keyboard focus (it must be on screen).
  focus(preventScroll as Bool) as WidgetNode

  // Takes the keyboard focus away from the widget.
  blur() as WidgetNode

  // Presses an access key (the letter or digit of an `&x` caption) in the
  // widget's window, as Alt+that key does when nothing handles it — for a
  // host that held the key while its own handler decided. True when a control
  // answered it.
  pressAccessKey(key as String) as Bool

  // Where the widget is on the screen and how big, in pixels (it must be on
  // screen).
  measure() as Rect

  // Scrolls the widget's containers until it shows: "nearest" (the least
  // scrolling), "start", "center" or "end".
  scrollIntoView() as WidgetNode

  // Scrolls the widget's containers until it shows: "nearest" (the least
  // scrolling), "start", "center" or "end".
  scrollIntoView(block as "nearest" or "start" or "center" or "end") as WidgetNode

  // Print this widget and everything under it (roadmap I15).
  print() as WidgetNode

  // Print this widget and everything under it (roadmap I15).
  print(options as PrintOptions) as WidgetNode

  // Takes the widget off the screen for good and releases what it holds; a
  // disposed widget cannot come back.
  dispose()
}
