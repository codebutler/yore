# Internals

A system console for inspecting what's running and what's going on under
the hood. It has three tabs.

## Processes

A live list of every running app and background service.

- **Quit** asks a process to shut down cooperatively, the same as closing
  its window.
- **Kill** forces a process to stop immediately. Use this only when a
  process won't quit on its own.

Where Yore runs the computer itself (Yore on Linux) the list is of every
program on it, Yore's and others', with the processor time and memory each
uses. Quit and Kill work on your own programs.

## Bus

A live monitor for the desktop's internal event bus.

- Watch events stream by as apps talk to each other.
- Browse the properties carried by each event to see what was sent.

## Registry

A browser and editor for the values the desktop keeps in local storage.

- Inspect saved settings and state.
- Edit or remove entries directly.

Changing or deleting registry entries can affect how apps behave, so edit
with care.
