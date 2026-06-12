# Close-destroys-by-default: dirty-draft confirm preserved

**Shows:** Clicking × on an *edited* draft still runs the "Delete this draft?"
confirm (`_closePrompt`) before the window is destroyed — Cancel keeps it,
Delete tears it down. Note the red close-button tint on the Draft window
behind the dialog (the dirty indicator). This is the one user-visible UI
touchpoint of issue #90's change; window close otherwise destroys silently.
**Area:** js/window-actions.js, js/document-window.js (close → destroy default)
**Used in:** issue #90 · branch claude/happy-shannon-1b9gr3
**Captured:** 2026-06-09

![Delete this draft? confirm dialog over a dirty Draft window](./close-destroy-draft-prompt.png)
