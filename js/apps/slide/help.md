# Slide

A HyperCard-style stack of cards. Each card is a page you can fill with text,
buttons, images, shapes, and freehand paint — then step through like a slide
show.

## Using it

- The toolbar tools place objects on the current card: pointer (select and
  move), text, button, image, shape, clip art, and paint.
- Use the background toggle to edit the shared background that sits behind
  every card.
- Add, duplicate, and delete cards from the toolbar; the new-background button
  starts a fresh background.
- The paint toolbar (pencil, brush, eraser, line, rectangle, ellipse, fill,
  color, size) draws directly onto the card.

## Stack size

- Every card in a stack shares one size (640 × 400 for a new stack). The card
  sits on a sunken, scrollable backdrop; a card bigger than the window
  scrolls.
- Move the pointer near the card's right edge, bottom edge or bottom-right
  corner to show its resize handles, then drag one to resize the whole stack.
  A dashed outline shows the new size, and the status bar reads it out while
  you drag. Sizes snap to 10 pixels, from 160 × 120 up to 1920 × 1200.
- A resize is one Undo step. Objects keep their positions: anything that ends
  up past the new edge is clipped, and comes back if the card grows again.
  Paint past the edge comes back too, until you next paint on that card —
  a stroke saves the paint at the card's current size.
- Play and Present use the new size. In a shared session only the host can
  resize.

## Playing

- **Play** runs the stack inside the window; **Present** runs it full screen.
- The status bar shows the current card number with previous and next arrows.

## Files

- Make a new stack from the desktop **New** menu, or by launching Slide from
  the Start menu.
- New stacks start as drafts and survive reloads. Rename a draft (or pick Save
  from the title menu) to file it in your Documents folder.

## Scripting

Slide exposes navigation verbs (`next`, `previous`, `first`, `last`, `goTo`,
`count`, `current`) that act on the frontmost stack — see the
[Scripting Reference](help://scripting-ref).
