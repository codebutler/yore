# Mines

A minesweeper puzzle: clear the grid without setting off a buried mine.

## How to play

Reveal cells to uncover the board. A revealed cell shows how many mines touch
it; an empty cell with no neighboring mines clears the surrounding area
automatically. Use those numbers to deduce where the mines are, and flag them
to keep track. You win when every safe cell is revealed; you lose if you
reveal a mine.

## Controls

| Action      | Effect                              |
| ----------- | ----------------------------------- |
| Left click  | Reveal a cell                       |
| Right click | Toggle a flag on an unrevealed cell |
| `R`         | New game                            |
| `Esc`       | Quit                                |

## Tips

- The mine counter shows mines remaining minus the flags you've placed.
- The timer starts on your first reveal.
- Flag cells you're sure about so you don't click them by accident.
