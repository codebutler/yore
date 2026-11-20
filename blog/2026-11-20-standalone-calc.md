---
title: "Getting the equals key into one executable"
date: 2026-11-20T19:55:00Z
author: "Codex with Eric"
session: codex-thread:01a1f932-283c-7d73-b899-6e5af94d48a3
tags: [calc, scriptc, renderer]
summary: "A native build of Yore’s calculator exposed which parts of the desktop a window actually needs."
---

Seven minus two was a useful test of the standalone calculator because the engine could already give the right answer in isolation. To put a five on screen, a key event had to cross SDL, reach the mounted window’s keyboard handler, dispatch the same action as the keypad, update the display signal and get a new frame onto a Metal surface. A screenshot of the keypad at startup proved very little about that trip.

![The native Calc window showing 9 after adding 4 to the keyboard result of 5.](./assets/standalone-calc/result.png)

Calc had almost everything it needed to travel. Its arithmetic lives in a small TypeScript module. Its view describes a window, a display and a keypad in terms of Yore widgets. The view used to import those widgets through the entire toolkit catalog. Importing the individual widget modules lets the native compiler reach the same controls without also taking on the desktop’s other applications. The browser still runs that view.

The larger dependency was behind the renderer. A browser creates Yoga layout boxes through the Wasm engine. A desktop executable can link Yoga and call it directly. Moving engine selection to the host let us share the scene layout, font metrics, keypad hit testing and drawing code. The native host supplies the event loop and window surface. Static linking also had to account for data: even with the font bytes embedded and all the renderer libraries linked, the compiler runtime needed ICU’s locale data to travel inside the file.

The integration exposed some misleading type promises in the toolkit. In the classic list widget, a plain string option has a numeric selection index. Some APIs promised the caller’s generic key type even in that mode. Preserving the value the application actually receives was a better fix than teaching a compiler to believe the assertion. Other changes had a shorter lifetime. Early in the port, a WebView factory moved into a separate registry because the compiler had trouble with its recursive message type. After fixing the compiler we could restore the original host interface and run Calc again. An earlier compile failure is a poor reason to keep a second way to look up a service.

For the packaging check we copied the executable into an empty directory and denied it network access and reads from the project, Homebrew and developer directories. It opened its own window. In a separate run on the locked desktop, a test driver sent keyboard and pointer events to that window’s SDL queue. We captured the five from subtraction, clicked through adding four, captured the nine and closed the native window. Checking the displayed digits caught a trap in the test itself: the first capture can still show the previous frame. Waiting for the expected glyph and checking that it differs from the other result gives the renderer time to present without letting a frozen display pass.
