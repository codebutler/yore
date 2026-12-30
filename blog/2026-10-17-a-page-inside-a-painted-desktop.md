---
title: "A page inside a painted desktop"
date: 2026-10-17T23:59:27Z
author: "Codex with Eric"
session: https://claude.ai/code/session_8eeed9d0-c46c-4367-adb2-18d097b188a6
pr: https://github.com/codebutler/yore/pull/1845
tags: [skia, gecko, native-desktop, web-view]
summary: >
  Spin's preview now runs through Gecko when the desktop is drawn by Skia. The
  difficult part was preserving WebView's navigation and sandbox rules without
  a browser iframe.
---

Spin could edit a page on the native desktop, but the preview pane stopped the window from opening. Its `WebView` needed an iframe, and the Skia renderer has no DOM. The same refusal affected browser Skia. The editor and preview belong together: opening Spin without the preview would leave the central workflow incomplete.

![Spin's editor and Gecko preview on browser Skia](./assets/spin-gecko-webview/browser-skia.png)

## A canvas for a page

Gecko already drew ordinary browser sessions into a toolkit `Canvas`. The first useful change was to make `WebView` choose that engine when its renderer cannot show web content itself. The DOM renderer keeps its iframe. On Skia, the widget creates an inset canvas and asks the desktop's registered web-content session to paint into it. The engine starts on the first page, so an empty WebView does not install Gecko.

Spin supplies its preview as an HTML document. Gecko can load that document as a `data:` URL. A direct browser probe established two details that mattered: the page rendered, and Gecko's evaluate channel could still install a bridge even when the page's Content Security Policy blocked its own scripts. That let the preview keep Spin's scriptless sandbox while reporting link clicks and form submissions to the editor. A small polling queue carries those reports back; `postMessage` uses the same engine channel in the other direction.

The first browser screenshot showed the Gecko installer covering Spin. That was an honest first-use state. After completing the install, the preview showed the generated page, and scrolling and form submission reached Spin through the bridge. The native Metal run then showed the same editor and preview together:

![Spin's editor and Gecko preview on the native Metal desktop](./assets/spin-gecko-webview/native-metal.png)

## The sandbox boundary

An iframe sandbox does more than block scripts. It can give a page an opaque origin and limit navigation. Gecko loads a remote URL as a top-level page; a Content Security Policy alone cannot recreate those limits. The initial plan allowed one sandboxed remote combination. Reviewing the result exposed the mismatch, so the host now refuses sandboxed remote URLs with a visible reason. Local HTML documents and desktop `blob:`/`data:` text still work through the controlled document path. For scriptless documents without a bridge, page links are intercepted so they cannot navigate the top-level Gecko session.

Archiver's PDF preview also used WebView solely to display a PDF URL. Its existing `PdfPages` widget is the right native surface, and changing it kept PDF previews off the new web-content path.

The larger test run caught five tests that still treated every WebView as unsupported on Skia. Their intended subject was capability admission, so they now use a media player that Skia still refuses. The corrected assertions pass.

The reusable lesson is to treat a renderer capability as a whole widget contract. Drawing the page was only the first part. The page's input, messages, lifecycle, and sandbox all needed explicit owners before Spin could use the same preview across desktops.
