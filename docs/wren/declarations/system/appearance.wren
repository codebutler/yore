// import "system/appearance" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The desktop's look: its accent colour, window effects, snap-to-grid and
// desktop picture.
class Appearance {
  // The picture covering the desktop, or null when the desktop shows its
  // blueprint grid.
  static desktopPicture as DesktopPicture or Null // read-only

  // Covers the desktop with the picture file at `path`, fitted as `fit` (else
  // as the last picture was).
  static setDesktopPicture(path as String)

  // Covers the desktop with the picture file at `path`, fitted as `fit` (else
  // as the last picture was).
  static setDesktopPicture(path as String, fit as "fill" or "fit" or "stretch")

  // Shows the picture file at `path` on the desktop while the desktop is in
  // dark mode.
  static setDarkDesktopPicture(path as String)

  // The pictures that ship with the desktop, in the Appearance panel's order.
  static desktopPictures() as List(of DesktopPictureChoice)

  // The accent colours the desktop offers, in the Appearance panel's order.
  static accentSwatches() as List(of AccentSwatch)

  // The close effects a window can play (`fade` is the plain close).
  static closeEffects() as List(of "fade" or "burn" or "dust" or "wipe")

  // The effects a window can play as it opens.
  static openEffects() as List(of "fade" or "interlace")

  // Whether the window effects can play on this desktop (they need windows
  // drawn as textures).
  static effectsAvailable() as Bool

  // The colour a collaborator's cursor is drawn in, the same on every desktop
  // for one public key.
  static cursorColorForPubkey(pubkey as String) as String

  // Where the pointer is now, in desktop pixels.
  static cursorPosition() as CursorPosition

  // Which dissolve plays when a window closes; `fade` is the plain close.
  // Reads storage each time (a close is rare and the read is trivial) so the
  // panel and the console always agree. Migrates the old `yore.fx.burn`
  // boolean: a user who had it explicitly on keeps the fire, one who had
  // switched it off gets the plain fade. The old Cyber FX setting supplies
  // wipe as the initial choice until a close effect is selected.
  static closeEffect() as "fade" or "burn" or "dust" or "wipe"

  // Which effect plays as a window opens: a plain fade or interlaced bands.
  static openEffect() as "fade" or "interlace"

  // Stored `"1"`/`"0"` wins; otherwise an old Cyber FX sound choice or the
  // effect's default applies. Read from storage each time (like
  // `closeEffect`) so the panel and the console always agree — the reads
  // happen at gesture starts, not per frame.
  static fxEnabled(name as "wobbly" or "genie" or "uiSounds") as Bool

  // Chooses the effect a window plays as it closes (remembered); an unknown
  // one is `fade`.
  static setCloseEffect(style as "fade" or "burn" or "dust" or "wipe") as "fade" or "burn" or "dust" or "wipe"

  // Chooses the window opening effect (remembered); an unknown one becomes
  // fade.
  static setOpenEffect(style as "fade" or "interlace") as "fade" or "interlace"

  // Turns the effect `name` on or off (remembered); it answers the setting it
  // stored.
  static setFxEnabled(name as "wobbly" or "genie" or "uiSounds", on as Bool) as Bool

  // The desktop's accent colour, by id ("blue", "green"…).
  static accentId() as "blue" or "purple" or "pink" or "red" or "orange" or "yellow" or "green" or "gray" or "lagoon"

  // Changes the accent colour everywhere at once (remembered); an unknown id
  // is blue.
  static setAccent(id as String) as "blue" or "purple" or "pink" or "red" or "orange" or "yellow" or "green" or "gray" or "lagoon"

  // The insertion caret in text fields and editors. Defaults to a block.
  static textCaretStyle() as "block" or "bar" or "underline"

  // Change the insertion caret everywhere and remember the choice.
  static setTextCaretStyle(style as "block" or "bar" or "underline")

  // Automatic follows the host's light/dark preference.
  static colorSchemeChoice() as "automatic" or "light" or "dark"

  // Keep the requested mode for this user; automatic follows the host.
  static setColorSchemeChoice(choice as "automatic" or "light" or "dark")

  // Whether windows snap to the desktop's 10-pixel grid as they move and
  // resize.
  static snapEnabled() as Bool

  // Turns snapping windows to the grid on or off (remembered).
  static setSnapEnabled(on as Bool) as Bool

  // Shows the same desktop picture in dark mode as in light mode.
  static clearDarkDesktopPicture()

  // Takes the picture off the desktop (in both modes), back to the blueprint
  // grid.
  static clearDesktopPicture()

  // Changes how the desktop picture fits the screen (nothing when there is
  // none).
  static setDesktopPictureFit(fit as "fill" or "fit" or "stretch")

  // Fires each time desktopPicture changes, for as long as the program runs.
  static onDesktopPictureChange(fn as Fn(DesktopPictureChangeEvent))
}

// A picture that ships with the desktop, under `/System/Pictures`.
class DesktopPictureChoice {
  // Its path, what `setDesktopPicture` takes.
  path as String

  // Its name, as the Appearance panel shows it.
  label as String

  // Who made it, and when.
  credit as String
}

// One accent colour the desktop offers.
class AccentSwatch {
  // Its id, what `setAccent` takes.
  id as "blue" or "purple" or "pink" or "red" or "orange" or "yellow" or "green" or "gray" or "lagoon"

  // Its name, as the Appearance panel shows it.
  label as String

  // Its picker colour as `#rrggbb` (the live theme derives its own shades
  // from the id).
  color as String
}

// Where the pointer is on the desktop, in pixels from its top left.
class CursorPosition {
  // Across, in desktop pixels.
  x as Num

  // Down, in desktop pixels.
  y as Num
}

// A picture covering the desktop, with an optional other picture for dark
// mode.
class DesktopPicture {
  // The picture file's path (in light mode, and in dark mode when `dark` is
  // absent).
  path as String

  // The picture file shown in dark mode instead, when there is one.
  dark as String or Null

  // How it fits the screen.
  fit as "fill" or "fit" or "stretch"
}

// What a change of Appearance.desktopPicture carries.
class DesktopPictureChangeEvent {
  // The new value.
  value as DesktopPicture or Null

  // The value before the change.
  previous as DesktopPicture or Null
}
