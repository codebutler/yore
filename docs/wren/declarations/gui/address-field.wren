// import "gui/address-field" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record AddressFieldOptions {
  label as String or Null
  typeLabel as String or Null
  browseLabel as String or Null
}

// An address bar: an address as clickable breadcrumbs that turn into a text
// field to type another, with completions under it.
class AddressField is Widget {
  // An empty address field; the options name its parts for assistive
  // technology and tooltips.
  construct new()

  // An empty address field; the options name its parts for assistive
  // technology and tooltips.
  construct new(opts as AddressFieldOptions)

  // Shows another address (what is being typed stays).
  value as String

  // Shows another address (what is being typed stays).
  value=(value as String or Signal(of String) or Computed(of String) or (Fn() as String))

  // Sets the crumbs the address reads as, first to last. An empty list (or
  // null) goes back to the default, the parts of a slash path.
  crumbs as List(of AddressCrumb)

  // Sets the crumbs the address reads as, first to last. An empty list (or
  // null) goes back to the default, the parts of a slash path.
  crumbs=(value as List(of AddressCrumb) or Null or Signal(of List(of AddressCrumb) or Null) or Computed(of List(of AddressCrumb) or Null) or (Fn() as List(of AddressCrumb) or Null))

  // Names the field for a screen reader while an address is typed.
  fieldLabel as String

  // Names the field for a screen reader while an address is typed.
  fieldLabel=(value as String)

  // The tooltip of the button that starts typing.
  typeLabel as String

  // The tooltip of the button that starts typing.
  typeLabel=(value as String)

  // The tooltip of the button that goes back to the crumbs.
  browseLabel as String

  // The tooltip of the button that goes back to the crumbs.
  browseLabel=(value as String)

  // Sets the text typing starts from, when it is not the address itself (a
  // peer's key behind a friendly name). Empty goes back to the address.
  editText as String

  // Sets the text typing starts from, when it is not the address itself (a
  // peer's key behind a friendly name). Empty goes back to the address.
  editText=(value as String)

  // Sets the hint shown while there is no address.
  placeholder as String

  // Sets the hint shown while there is no address.
  placeholder=(value as String)

  // Sets the completions for what is typed, best first (an answer to
  // `onInput`). An empty list closes the list.
  completions as List(of AddressCompletion)

  // Sets the completions for what is typed, best first (an answer to
  // `onInput`). An empty list closes the list.
  completions=(value as List(of AddressCompletion))

  // Shows another address (what is being typed stays).
  value(address as String) as AddressField

  // The address shown.
  getValue() as String

  // Follows a signal of the address (see `value`).
  bindValue(signal as Signal(of String) or Computed(of String) or (Fn() as String)) as AddressField

  // Sets the crumbs the address reads as, first to last. An empty list (or
  // null) goes back to the default, the parts of a slash path.
  crumbs() as AddressField

  // Sets the crumbs the address reads as, first to last. An empty list (or
  // null) goes back to the default, the parts of a slash path.
  crumbs(list as List(of AddressCrumb)) as AddressField

  // The crumbs shown, first to last.
  getCrumbs() as List(of AddressCrumb)

  // Follows a signal of the crumbs (see `crumbs`).
  bindCrumbs(signal as Signal(of List(of AddressCrumb)) or Computed(of List(of AddressCrumb)) or (Fn() as List(of AddressCrumb))) as AddressField

  // Names the field for a screen reader while an address is typed.
  fieldLabel(text as String) as AddressField

  // The field's name while an address is typed (`fieldLabel`).
  getFieldLabel() as String

  // The tooltip of the button that starts typing.
  typeLabel(text as String) as AddressField

  // The tooltip of the button that starts typing (`typeLabel`).
  getTypeLabel() as String

  // The tooltip of the button that goes back to the crumbs.
  browseLabel(text as String) as AddressField

  // The tooltip of the button that goes back to the crumbs (`browseLabel`).
  getBrowseLabel() as String

  // Sets the text typing starts from, when it is not the address itself (a
  // peer's key behind a friendly name). Empty goes back to the address.
  editText(text as String) as AddressField

  // The text typing starts from ("" when it is the address itself).
  getEditText() as String

  // Sets the hint shown while there is no address.
  placeholder(text as String) as AddressField

  // The hint shown while there is no address.
  getPlaceholder() as String

  // Sets the completions for what is typed, best first (an answer to
  // `onInput`). An empty list closes the list.
  completions(list as List(of AddressCompletion)) as AddressField

  // The completions offered for what is typed, best first.
  getCompletions() as List(of AddressCompletion)

  // Whether the address is being typed.
  isEditing() as Bool

  // Starts typing, with `text` (the address, or its edit text, when not
  // given) selected. While typing, selects it all again.
  edit() as AddressField

  // Starts typing, with `text` (the address, or its edit text, when not
  // given) selected. While typing, selects it all again.
  edit(text as String) as AddressField

  // Stops typing and shows the crumbs again, dropping what was typed.
  browse() as AddressField

  // Submits what is typed, as Enter does. False when nothing is typed.
  submit() as Bool

  // A crumb was pressed: the address it goes to.
  onNavigate(fn as Fn(AddressFieldNavigateEvent))

  // An address was typed and entered, or a completion picked: the text.
  // Typing has ended; to refuse it, `edit(text)` again.
  onSubmit(fn as Fn(AddressFieldSubmitEvent))

  // What is typed changed: the text so far. Answer with `completions`.
  onInput(fn as Fn(AddressFieldInputEvent))
}

// One breadcrumb of an address.
class AddressCrumb {
  // What the crumb shows.
  label as String

  // The address a press goes to; none for one that is not a link. The last
  // crumb is where you are, never a link.
  address as String or Null

  // Drawn right after the crumb before it, with no separator (the first
  // folder after a "/" root).
  joined as Bool or Null

  // Kept in view however long the rest is (a web address's origin, so a long
  // path cannot hide whose page it is). Only leading crumbs may be pinned.
  pinned as Bool or Null
}

// One row of the completion list.
class AddressCompletion {
  // The address the row fills in and submits.
  address as String

  // What the row shows.
  label as String

  // Dim text after the label (a page's title, a full address).
  detail as String or Null

  // The row's glyph, a `px-` icon name.
  icon as String or Null
}

// What a AddressField's Navigate event carries.
class AddressFieldNavigateEvent(of T as AddressField) {
  // A crumb was pressed: the address it goes to.
  address as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a AddressField's Submit event carries.
class AddressFieldSubmitEvent(of T as AddressField) {
  // An address was typed and entered, or a completion picked: the text.
  // Typing has ended; to refuse it, `edit(text)` again.
  text as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a AddressField's Input event carries.
class AddressFieldInputEvent(of T as AddressField) {
  // What is typed changed: the text so far. Answer with `completions`.
  text as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
