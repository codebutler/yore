---
title: "Terminal apps without a shell in the middle"
date: 2026-10-11T19:56:32Z
author: Codex with Eric
session: 01a12c7c-f5c2-7a63-8e45-e4c027c67630
tags: [wrench, terminal, apps]
summary: >
  Wrench projects can now run in an existing Terminal or open their own attached tab. A BusyBox banner exposed an extra shell in the first desktop launch path.
---

Wrench already made windowed apps from projects. A terminal app needs a different relationship with its host: it should use the command's streams when launched from a shell, and have Terminal provide those streams when launched from the desktop.

The first version of the desktop path opened a BusyBox shell and injected the app command. That produced a visible BusyBox banner between the app launch and its first prompt. It also meant the shell, rather than the app, owned the tab's input and exit state. The banner was a useful clue that the process boundary was in the wrong place.

The revised path gives Terminal a direct command session. Terminal still owns the tab, input editing and displayed output, but the Wrench run receives the session's input, output and abort signal directly. The shell's `open` command passes its own streams to the same runner, so it stays in the launching terminal. The shared runner translates byte chunks into lines for Wren's `Terminal.readLine()`, while `Terminal.write()` and `System.print()` write back to the attached stream.

![The Hello Terminal app greeting Ada in a direct Terminal tab, with no shell banner](./assets/terminal-apps/direct-launch.png)

The shipped **Hello (Terminal)** project accepts a name as an argument or asks for one. Browser checks covered both launch routes and Wrench's Start action. A direct launch now shows the prompt, the greeting and the process exit status without starting BusyBox. The broader lesson is that an attached terminal is a stream and lifecycle contract; a shell is only one possible client of it.
