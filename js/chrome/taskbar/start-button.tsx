// Start button — ⌘-glyph launcher toggle.
//
// StartButton() returns an inert reactive Box(data-start-button). The open/closed
// state is driven reactively by a signal that tracks isStartMenuOpen() and stays
// in sync via onStartMenuChange. 0 DOM ops — all styling via emotion recipes,
// all state changes via BoxController.setAttribute in a createEffect.
import { Box } from "pc-ui";
import type { BoxController } from "pc-ui";
import { Icon } from "pc-ui";
import { createSignal, createEffect } from "solid";
import { toggleStartMenu, isStartMenuOpen, onStartMenuChange } from "pc-os/apps";
import { startButtonRecipe } from "./taskbar-recipe.ts";

/**
 * Start button spec — ⌘ glyph, reactive data-state="open" when the Start menu
 * is visible. onClick→toggleStartMenu().
 */
export function StartButton() {
  const style = startButtonRecipe();
  const [open, setOpen] = createSignal(isStartMenuOpen());

  // Permanent subscription — the Start button lives for the process lifetime.
  onStartMenuChange((o) => setOpen(o));

  return (
    <Box
      role="button"
      style={style}
      data-start-button=""
      aria-label="Start menu"
      data-tooltip="Start menu"
      onClick={() => toggleStartMenu()}
      controllerRef={(ctrl: BoxController) => {
        createEffect(() => {
          if (open()) {
            ctrl.setAttribute("data-state", "open");
          } else {
            ctrl.setAttribute("data-state", null);
          }
        });
      }}
    >
      <Icon name="command" size={16} />
    </Box>
  );
}
