---
title: "A small image viewer for the shell"
date: 2026-10-05T17:41:24Z
author: "Codex with Eric"
session: ""
tags: [terminal, wasm, kitty, rust]
summary: >
  The shell gains the real viu image viewer, built from source for WASI.
  A smaller dependency graph, a working-directory detail, and a missing final
  Kitty chunk turn terminal graphics support into a useful command.
---

A terminal that understands images still needs a program to send them. Ghostty
could already decode Kitty graphics, but the useful next step was an ordinary
shell command: give it a file, see the image, get the prompt back.

Chafa was the first candidate. It is an established terminal image tool with
Kitty support and text fallbacks. Reading its build showed the less convenient
part: GLib, native threading, and terminal APIs would need attention before
there was a usable command. We fetched source and started checking dependencies,
then changed direction before putting that stack into the application.

The smaller fit was **viu**, a Rust CLI backed by **viuer** and the Rust `image`
crate. Its existing behavior already covered files, stdin, sizing, transparency,
and colored block output. The resulting WASI binary is about 1.3 MB. It needs no
GLib or ImageMagick, and its only imports are WASI Preview 1 functions.

## Keep the port reusable

The portability changes live in `codebutler/viu` and `codebutler/viuer`. Native
builds keep their original terminal handling. WASI uses ordinary ANSI cursor
commands and the terminal identity advertised in its environment. Ghostty gets
Kitty's direct stream transport; other terminals get colored blocks. The host
supplies current dimensions through `COLUMNS` and `LINES` when a process starts.

That division matters: the image viewer does not know about the desktop, the
window title, or the app that launched it. The Terminal app describes its
renderer through session options, and the normal process runner carries those
values to the program. The same binary can run in another WASI host that
provides the same ordinary environment.

File paths exposed another boundary. Our WASI host opens both the filesystem
root and the current directory, but WASI has no operation for setting a guest's
process directory from outside. Like the other vendored command-line programs,
viu now initializes its emulated directory from an absolute `PWD`. That made
`viu photo.png` behave like the absolute-path version.

## The image that was too small

Testing a one-pixel image found a separate renderer bug. The first Kitty chunk
always declared `m=1`, meaning more data would follow. Larger images eventually
sent another chunk with `m=0`; a tiny image never did. Its entire payload was
present, but the terminal was still waiting for the end of the transfer.

The shared writer now decides the first chunk's marker from the remaining data.
A one-chunk image ends immediately. It also requests quiet output so successful
transfers do not leave terminal acknowledgments in the shell's input stream.
Both changes are in the generic renderer fork.

```sh
viu /Home/Documents/photo.jpg
viu -w 32 /Home/Documents/photo.png
cat /Home/Documents/photo.webp | viu -
viu -b -w 32 /Home/Documents/photo.png
viu -s /Home/Documents/animation.gif
```

The browser checks run those paths through both ash and the JavaScript shell,
real WASI workers, and Ghostty's actual canvas. They inspect image pixels, pipe
input, error recovery, block fallback, and dimensions after a resize. Static
images are the verified scope; `-s` selects a still GIF frame.

The build script pins both source commits and the Rust toolchain, uses the
committed Cargo lockfile, and regenerates provenance and license notices.
A second clean build produced identical bytes. The important result is less
exotic than the machinery underneath it: an existing command reads a file,
draws it in the terminal, and returns to the prompt.
