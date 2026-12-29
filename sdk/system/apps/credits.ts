// Shared catalog of open-source component credits referenced by app manifests.
// Each entry reproduces the attribution, copyright, source links and license
// text paths required by its upstream license. Verbatim license files are read
// on demand from the repository's vendored assets when the user expands a
// component's license in an app's About dialog.

import type { AppCredit } from "../apps.ts";

/** Pure verbatim GNU GPL v2 text checked into the repository. */
const GPL_2_FILE = "vendor/dosbox/LICENSE";

/** Pure verbatim GNU AGPL v3 text checked into the repository. */
const AGPL_3_FILE = "vendor/gecko/LICENSE.wisp-js";

const WASM4_ISC_LICENSE = `ISC License

Copyright (c) 2021 Bruno Garcia

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`;

const MUSASHI_MIT_LICENSE = `MIT License

Copyright (c) 1998-2001 Karl Stenerud

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const WEBAUDIO_TINYSYNTH_APACHE_NOTE = `Copyright (c) g200kg

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    https://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

Local modification: honors internalcontext / internalContext constructor options.`;

const GENERALUSER_GS_LICENSE = `GeneralUser GS SoundFont by S. Christian Collins
https://schristiancollins.com/generaluser.php

Freely redistributable General MIDI SoundFont bank (converted to SF3 with
Ogg/Vorbis-compressed samples for compact distribution).`;

const PUBLIC_DOMAIN_ATLAS_DATA = `Built-in and optional map datasets draw from public-domain sources:
- Natural Earth (https://www.naturalearthdata.com/) — Public Domain
- U.S. Census Bureau TIGER/Line & GBF/DIME — Public Domain (U.S. Government work)
- USGS Geographic Names Information System (GNIS) & NOAA ETOPO1 — Public Domain`;

const PUBLIC_DOMAIN_OMNIA_DATA = `Offline reference texts are sourced from public-domain editions:
- Encyclopædia Britannica, 11th Edition (1911) — Public Domain
- Webster's Revised Unabridged Dictionary (1913) — Public Domain`;

export const CREDITS = {
  // ── Audio & Music ────────────────────────────────────────────────────
  fluidSynth: {
    name: "FluidSynth",
    version: "2.4.6",
    description: "SoundFont General MIDI synthesizer (libfluidsynth).",
    license: "LGPL-2.1-or-later",
    copyright: "Copyright (C) FluidSynth contributors",
    url: "https://www.fluidsynth.org/",
    note: "Distributed under the GNU Lesser General Public License v2.1 with no warranty.",
    licenseFiles: ["vendor/js-synthesizer/LICENSE.fluidsynth.txt"],
  },
  jsSynthesizer: {
    name: "js-synthesizer",
    version: "1.13.0",
    description: "WebAssembly and AudioWorklet wrapper for FluidSynth.",
    license: "BSD-3-Clause",
    copyright: "Copyright (C) 2018 jet",
    url: "https://github.com/jet2jet/js-synthesizer",
    licenseFiles: ["vendor/js-synthesizer/LICENSE"],
  },
  soundfontPlayer: {
    name: "soundfont-player",
    version: "0.12.0",
    description: "Sampled-instrument SoundFont MIDI playback.",
    license: "MIT",
    copyright: "Copyright (c) 2015 Daniel Gómez Blasco",
    url: "https://github.com/danigb/soundfont-player",
    licenseFiles: ["vendor/soundfont-player/LICENSE"],
  },
  tonejsMidi: {
    name: "@tonejs/midi",
    version: "2.0.28",
    description: "Standard MIDI file parser.",
    license: "MIT",
    copyright: "Copyright (c) 2018 Yotam Mann",
    url: "https://github.com/Tonejs/Midi",
    licenseFiles: ["vendor/tonejs-midi/LICENSE"],
  },
  generalUserGs: {
    name: "GeneralUser GS",
    description: "General MIDI SoundFont instrument bank by S. Christian Collins.",
    license: "GeneralUser GS License",
    copyright: "Copyright S. Christian Collins",
    url: "https://schristiancollins.com/generaluser.php",
    licenseText: GENERALUSER_GS_LICENSE,
  },
  projectM: {
    name: "projectM & Cream of the Crop Presets",
    description: "Open-source MilkDrop audio visualizer (WebGL2 WebAssembly) and preset pack.",
    license: "LGPL-2.1-or-later",
    copyright: "Copyright (C) 2003–2009 projectM Team",
    url: "https://github.com/projectM-visualizer/projectm",
    note: "Distributed under the GNU Lesser General Public License v2.1 with no warranty.",
    licenseFiles: ["vendor/projectm/COPYING", "vendor/projectm/PRESETS-LICENSE.md"],
  },

  // ── Archives & Files ─────────────────────────────────────────────────
  libarchive: {
    name: "libarchive & libarchive.js",
    description: "Multi-format archive reader (ZIP, TAR, 7z, RAR, GZ, BZ2, XZ, ISO, CAB).",
    license: "MIT / BSD-2-Clause",
    copyright: "Copyright (c) 2018 Nika Begiashvili; libarchive contributors",
    url: "https://github.com/nika-begiashvili/libarchivejs",
    licenseFiles: ["vendor/libarchive/LICENSE"],
  },
  stuffit: {
    name: "stuffit-rs",
    description: "Classic Macintosh StuffIt (.sit) archive decoder.",
    license: "MIT / Apache-2.0",
    copyright: "Copyright (c) 2025 Ben Letchford",
    url: "https://github.com/benletchford/stuffit-rs",
    licenseFiles: ["vendor/stuffit/LICENSE-MIT", "vendor/stuffit/LICENSE-APACHE"],
  },
  fileLibmagic: {
    name: "file / libmagic",
    version: "5.45",
    description: "File type identification utility and magic database.",
    license: "BSD-2-Clause",
    copyright: "Copyright (c) Ian F. Darwin 1986–1995; Christos Zoulas and contributors",
    url: "https://www.darwinsys.com/file/",
    licenseFiles: ["vendor/file/LICENSE"],
  },

  // ── Maps & Reference ─────────────────────────────────────────────────
  atlasTiles: {
    name: "PMTiles, @mapbox/vector-tile & pbf",
    version: "3.2.1 / 2.0.3 / 4.0.1",
    description: "PMTiles archive reader and Mapbox Vector Tile decoder.",
    license: "BSD-3-Clause",
    copyright: "Copyright (c) Protomaps; Copyright (c) 2024 Mapbox",
    url: "https://github.com/protomaps/PMTiles",
    licenseFiles: ["vendor/atlas-tiles/LICENSE"],
  },
  atlasData: {
    name: "Natural Earth, U.S. Census TIGER/Line & USGS GNIS",
    description: "Public-domain cartographic, road, place-name and elevation datasets.",
    license: "Public Domain",
    url: "https://www.naturalearthdata.com/",
    licenseText: PUBLIC_DOMAIN_ATLAS_DATA,
  },
  omniaData: {
    name: "1911 Encyclopædia Britannica & Webster's 1913 Dictionary",
    description: "Public-domain offline encyclopedia and dictionary reference corpus.",
    license: "Public Domain",
    licenseText: PUBLIC_DOMAIN_OMNIA_DATA,
  },

  // ── Documents, Editing, Graphics & PDF ───────────────────────────────
  codemirror: {
    name: "CodeMirror & Lezer",
    version: "6.x",
    description: "Text editor engine, syntax parsers, bidirectional text and indentation.",
    license: "MIT",
    copyright: "Copyright (C) 2018–2021 Marijn Haverbeke and contributors",
    url: "https://codemirror.net/",
    licenseFiles: [
      "vendor/codemirror/LICENSE",
      "vendor/editor-language/LICENSE",
      "vendor/editor-bidi/LICENSE",
    ],
  },
  codemirrorState: {
    name: "CodeMirror State & Bidi",
    version: "6.6.0",
    description: "Text state, Unicode grapheme breaking and bidirectional layout.",
    license: "MIT",
    copyright: "Copyright (C) 2018–2021 Marijn Haverbeke and contributors",
    url: "https://codemirror.net/",
    licenseFiles: ["vendor/editor-state/LICENSE", "vendor/editor-bidi/LICENSE"],
  },
  react: {
    name: "React & react-reconciler",
    version: "19.3.1",
    description: "Components and hooks for views written in React (sdk/gui/react.ts).",
    license: "MIT",
    copyright: "Copyright (c) Meta Platforms, Inc. and affiliates.",
    url: "https://react.dev/",
    licenseFiles: ["vendor/react/LICENSE"],
  },
  yjs: {
    name: "Yjs & y-protocols",
    version: "13.6.30",
    description: "Conflict-free replicated data types for YoreLink live collaboration.",
    license: "MIT",
    copyright: "Copyright (c) 2023 Kevin Jahns",
    url: "https://github.com/yjs/yjs",
    licenseFiles: ["vendor/yjs/LICENSE"],
  },
  yCodemirror: {
    name: "y-codemirror.next",
    version: "0.3.5",
    description: "Yjs collaborative editing binding for CodeMirror.",
    license: "MIT",
    copyright: "Copyright (c) 2024 Kevin Jahns",
    url: "https://github.com/yjs/y-codemirror.next",
    licenseFiles: ["vendor/y-codemirror/LICENSE"],
  },
  marked: {
    name: "marked",
    version: "18.0.4",
    description: "Markdown parser and compiler.",
    license: "MIT",
    copyright: "Copyright (c) 2018+ MarkedJS; Copyright (c) 2011–2018 Christopher Jeffrey",
    url: "https://github.com/markedjs/marked",
    licenseFiles: ["vendor/marked/LICENSE"],
  },
  jsPdf: {
    name: "jsPDF & html2canvas",
    version: "2.5.2 / 1.4.1",
    description: "Client-side PDF document export.",
    license: "MIT",
    copyright:
      "Copyright (c) 2010–2021 James Hall; Copyright (c) 2015–2021 yWorks GmbH; Niklas von Hertzen",
    url: "https://github.com/parallax/jsPDF",
    licenseFiles: ["vendor/pdf/LICENSE"],
  },
  pdfium: {
    name: "PDFium (pdfium-binaries)",
    version: "chromium/8218",
    description: "PDF document parser, text extractor and page renderer, as WebAssembly.",
    license: "BSD-3-Clause (PDFium); MIT (the WebAssembly build)",
    copyright: "Copyright 2014 The PDFium Authors; Copyright 2014-2025 Benoit Blanchon",
    url: "https://pdfium.googlesource.com/pdfium/",
    licenseFiles: [
      "vendor/pdfium/LICENSE",
      "vendor/pdfium/licenses/abseil.txt",
      "vendor/pdfium/licenses/agg23.txt",
      "vendor/pdfium/licenses/brotli.txt",
      "vendor/pdfium/licenses/dragonbox-Apache2-LLVM.txt",
      "vendor/pdfium/licenses/dragonbox-Boost.txt",
      "vendor/pdfium/licenses/fast_float.txt",
      "vendor/pdfium/licenses/freetype.txt",
      "vendor/pdfium/licenses/harfbuzz.txt",
      "vendor/pdfium/licenses/highway.txt",
      "vendor/pdfium/licenses/icu.txt",
      "vendor/pdfium/licenses/lcms.txt",
      "vendor/pdfium/licenses/libjpeg_turbo.ijg",
      "vendor/pdfium/licenses/libjpeg_turbo.md",
      "vendor/pdfium/licenses/libopenjpeg.txt",
      "vendor/pdfium/licenses/pdfium.txt",
      "vendor/pdfium/licenses/rust-library.html",
      "vendor/pdfium/licenses/simdutf.txt",
      "vendor/pdfium/licenses/zlib.txt",
    ],
  },
  polygonClipping: {
    name: "polygon-clipping",
    version: "0.15.7",
    description: "Boolean polygon union, intersection, difference and XOR operations.",
    license: "MIT",
    copyright: "Copyright (c) 2018 Mike Fogel; Copyright (c) 2016 Alexander Milevski",
    url: "https://github.com/mfogel/polygon-clipping",
    licenseFiles: ["vendor/polygon-clipping/LICENSE"],
  },
  yaml: {
    name: "yaml",
    version: "2.9.1",
    description: "YAML parser and serializer for Wrench projects.",
    license: "ISC",
    copyright: "Copyright Eemeli Aro",
    url: "https://github.com/eemeli/yaml",
    licenseFiles: ["vendor/yaml/LICENSE"],
  },
  wren: {
    name: "Wren",
    description: "Small, fast, class-based scripting language compiled to WebAssembly.",
    license: "MIT",
    copyright: "Copyright (c) 2013–2021 Robert Nystrom and Wren Contributors",
    url: "https://wren.io/",
    sourceUrl: "https://github.com/codebutler/wren",
    licenseFiles: ["vendor/wren/LICENSE"],
  },
  wrenDocs: {
    name: "Wren Documentation",
    description: "Wren language guide and core library documentation.",
    license: "MIT",
    copyright: "Copyright (c) 2013–2021 Robert Nystrom and Wren Contributors",
    url: "https://wren.io/",
    sourceUrl: "https://github.com/codebutler/wren",
    licenseFiles: ["vendor/wren-docs/LICENSE"],
  },
  matterJs: {
    name: "Matter.js",
    version: "0.20.0",
    description: "2D rigid-body physics engine.",
    license: "MIT",
    copyright: "Copyright (c) Liam Brummitt and contributors",
    url: "https://brm.io/matter-js/",
    licenseFiles: ["vendor/matter/LICENSE"],
  },

  // ── AI, Vision & Speech ──────────────────────────────────────────────
  webLlm: {
    name: "WebLLM (@mlc-ai/web-llm)",
    version: "0.2.83",
    description: "In-browser WebGPU language model inference runtime.",
    license: "Apache-2.0",
    copyright: "Copyright MLC AI Contributors",
    url: "https://github.com/mlc-ai/web-llm",
    licenseFiles: ["vendor/web-llm/LICENSE"],
  },
  llamaCpp: {
    name: "llama.cpp",
    version: "1.2.0",
    description: "Runs language models on the processor (on Linux).",
    license: "MIT",
    copyright: "Copyright (c) 2023-2026 The ggml authors",
    url: "https://github.com/ggml-org/llama.cpp",
    licenseFiles: ["vendor/llama/LICENSE", "vendor/llama/LICENSE.others"],
  },
  vercelAiSdk: {
    name: "Vercel AI SDK & Zod",
    version: "6.0.0 / 4.0.5",
    description: "Tool-calling abstraction and schema validation.",
    license: "Apache-2.0 / MIT",
    copyright: "Copyright 2023 Vercel, Inc.; Copyright (c) 2025 Colin McDonnell",
    url: "https://github.com/vercel/ai",
    licenseFiles: ["vendor/ai/LICENSE"],
  },
  mediapipeSelfie: {
    name: "MediaPipe Selfie Segmentation",
    version: "0.1.1675465747",
    description: "Real-time foreground/background camera segmentation model.",
    license: "Apache-2.0",
    copyright: "Copyright 2021 The MediaPipe Authors",
    url: "https://github.com/google-ai-edge/mediapipe",
    licenseFiles: ["vendor/mediapipe-selfie/LICENSE"],
  },
  flite: {
    name: "Flite (Festival Lite)",
    description: "Compact run-time speech synthesis engine compiled to WASI.",
    license: "BSD-like (CMU)",
    copyright: "Copyright Language Technologies Institute, Carnegie Mellon University",
    url: "https://github.com/festvox/flite",
    licenseFiles: ["vendor/flite/LICENSE"],
  },
  svoxPico: {
    name: "SVOX Pico (@echogarden/svoxpico-wasm)",
    version: "0.2.0",
    description: "SVOX Pico speech synthesizer and language resources.",
    license: "Apache-2.0",
    copyright: "Copyright SVOX AG / Android Open Source Project",
    url: "https://github.com/naggety/picotts",
    licenseFiles: ["vendor/pico/LICENSE", "vendor/pico/NOTICE"],
  },
  meSpeak: {
    name: "meSpeak.js / eSpeak",
    version: "2.0.2",
    description: "Modular eSpeak formant speech synthesizer.",
    license: "GPL-3.0-or-later",
    copyright: "Copyright Jonathan Duddington (eSpeak); N. Landsteiner (meSpeak.js)",
    url: "https://www.masswerk.at/mespeak/",
    note: "Distributed under the GNU General Public License with no warranty.",
    licenseFiles: ["vendor/mespeak/LICENSE"],
  },
  musashi: {
    name: "Musashi (MacinTalk 3 Harness)",
    description: "Motorola 68000 CPU emulator powering the MacinTalk 3 voice harness.",
    license: "MIT",
    copyright: "Copyright (c) 1998–2001 Karl Stenerud",
    url: "https://github.com/kstenerud/Musashi",
    licenseText: MUSASHI_MIT_LICENSE,
  },
  dectalk: {
    name: "DECtalk (@dectalk/dectalk)",
    version: "1.0.4",
    description: "Klatt-formant speech synthesizer compiled to WebAssembly.",
    license: "See Notice",
    url: "https://github.com/dectalk/dectalk",
    licenseFiles: ["vendor/dectalk/NOTICE"],
  },
  samJs: {
    name: "SAM (sam-js)",
    version: "0.3.1",
    description: "Reverse-engineered port of Software Automatic Mouth.",
    license: "See Notice",
    url: "https://github.com/discordier/sam",
    licenseFiles: ["vendor/sam/LICENSE"],
  },

  // ── Networking, P2P & Nostr ──────────────────────────────────────────
  trystero: {
    name: "Trystero",
    version: "0.26.0",
    description: "Peer-to-peer WebRTC rooms and signaling over Nostr relays.",
    license: "MIT",
    copyright: "Copyright (c) 2021 Dan Motzenbecker",
    url: "https://github.com/dmotz/trystero",
    licenseFiles: ["vendor/trystero/LICENSE"],
  },
  ndk: {
    name: "NDK (@nostr-dev-kit/ndk)",
    version: "3.0.3",
    description: "Nostr Development Kit client, messaging and Dexie cache.",
    license: "MIT",
    copyright: "Copyright (c) 2023 Pablo Fernandez",
    url: "https://github.com/nostr-dev-kit/ndk",
    licenseFiles: ["vendor/ndk/LICENSE"],
  },
  nostrTools: {
    name: "nostr-tools",
    version: "2.17.2",
    description: "Nostr protocol encoding, relays and event helpers.",
    license: "Unlicense",
    url: "https://github.com/nbd-wtf/nostr-tools",
    licenseFiles: ["vendor/nostr-tools/LICENSE"],
  },
  nobleSecp: {
    name: "@noble/secp256k1",
    version: "3.1.0",
    description: "Audited secp256k1 and BIP-340 Schnorr cryptography.",
    license: "MIT",
    copyright: "Copyright (c) 2019 Paul Miller",
    url: "https://github.com/paulmillr/noble-secp256k1",
    licenseFiles: ["vendor/noble-secp/LICENSE"],
  },
  nobleHashes: {
    name: "@noble/hashes",
    version: "2.5.0",
    description: "Audited cryptographic hash functions and HMAC (MD5 / HMAC-MD5 for NTLMv2).",
    license: "MIT",
    copyright: "Copyright (c) 2022 Paul Miller",
    url: "https://github.com/paulmillr/noble-hashes",
    licenseFiles: ["vendor/noble-hashes/LICENSE"],
  },
  tcpip: {
    name: "tcpip.js & lwIP",
    version: "0.4.0",
    description: "User-space TCP/IP, DHCP and DNS stack compiled to WebAssembly.",
    license: "MIT / BSD-3-Clause",
    copyright: "Copyright (c) 2023 tcpip.js contributors; Swedish Institute of Computer Science",
    url: "https://github.com/codebutler/tcpip.js",
    licenseFiles: ["vendor/tcpip/LICENSE"],
  },
  sshClient: {
    name: "Go x/crypto/ssh (SSH Client)",
    description: "OpenSSH-compatible SSH client compiled to WebAssembly.",
    license: "BSD-3-Clause",
    copyright: "Copyright 2009 The Go Authors",
    url: "https://pkg.go.dev/golang.org/x/crypto/ssh",
    licenseFiles: ["vendor/ssh-client/LICENSE"],
  },
  sshServer: {
    name: "Go x/crypto/ssh (SSH Server)",
    description: "OpenSSH-compatible SSH server compiled to WebAssembly.",
    license: "BSD-3-Clause",
    copyright: "Copyright 2009 The Go Authors",
    url: "https://pkg.go.dev/golang.org/x/crypto/ssh",
    licenseFiles: ["vendor/ssh-server/LICENSE"],
  },

  // ── Browser (Surf) ───────────────────────────────────────────────────
  gecko: {
    name: "Gecko / Firefox WASM",
    description: "Embedded Gecko web rendering engine compiled to WebAssembly.",
    license: "MPL-2.0",
    copyright: "Copyright Mozilla Contributors",
    url: "https://www.mozilla.org/",
    sourceUrl: "https://github.com/codebutler/firefox-wasm",
    note: "Source code for this Mozilla Public License 2.0 component and its WebAssembly embedding modifications is available at the source repository.",
    licenseFiles: ["vendor/gecko/LICENSE"],
  },
  webkit: {
    name: "WPE WebKit",
    description: "Web engine, used as the system's own shared library.",
    license: "LGPL-2.1-or-later",
    copyright: "Copyright Apple Inc., Igalia S.L. and the other WebKit contributors",
    url: "https://wpewebkit.org/",
    sourceUrl: "https://wpewebkit.org/release/",
    note: "Not part of Yore: the system's own package. Parts of it are under BSD licenses.",
    licenseFiles: ["vendor/berrry-wine/fonts/Wine-LGPL-2.1.txt"],
  },
  wispJs: {
    name: "wisp-js",
    description: "Wisp multiplexed network proxy transport client.",
    license: "AGPL-3.0-or-later",
    copyright: "Copyright Mercury Workshop contributors",
    url: "https://github.com/MercuryWorkshop/wisp-js",
    sourceUrl: "https://github.com/codebutler/firefox-wasm",
    note: "Distributed under the GNU Affero General Public License v3.0 with no warranty. Corresponding source code is available at the source repository.",
    licenseFiles: ["vendor/gecko/LICENSE.wisp-js"],
  },
  zstddec: {
    name: "zstddec",
    description: "WebAssembly Zstandard decompression.",
    license: "MIT",
    copyright: "Copyright (c) 2020 Don McCurdy",
    url: "https://github.com/donmccurdy/zstddec",
    licenseFiles: ["vendor/gecko/LICENSE.zstddec"],
  },
  fzstd: {
    name: "fzstd",
    version: "0.1.1",
    description: "Pure JavaScript Zstandard decompression for lazy Nix store NAR materialization.",
    license: "MIT",
    copyright: "Copyright (c) 2021 Arjun Barrett",
    url: "https://github.com/101arrowz/fzstd",
    licenseFiles: ["vendor/fzstd/LICENSE"],
  },

  // ── Terminal & Shell Tools ───────────────────────────────────────────
  ghostty: {
    name: "Ghostty (libghostty-vt)",
    description: "Terminal emulator VT parser and state engine compiled to WebAssembly.",
    license: "MIT",
    copyright: "Copyright (c) Mitchell Hashimoto and Ghostty contributors; Coder (ghostty-web)",
    url: "https://github.com/ghostty-org/ghostty",
    sourceUrl: "https://github.com/codebutler/ghostty",
    licenseFiles: ["vendor/ghostty/LICENSE"],
  },
  xterm: {
    name: "xterm.js",
    version: "6.0.0",
    description: "Terminal emulator library and fit addon.",
    license: "MIT",
    copyright: "Copyright (c) 2017–2019 The xterm.js authors; SourceLair; Christopher Jeffrey",
    url: "https://github.com/xtermjs/xterm.js",
    licenseFiles: ["vendor/xterm/LICENSE"],
  },
  busybox: {
    name: "BusyBox",
    version: "1.36.1",
    description: "POSIX ash shell and Unix applets compiled to WASI.",
    license: "GPL-2.0-only",
    copyright: "Copyright (C) BusyBox contributors",
    url: "https://github.com/mirror/busybox",
    note: "Distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: ["vendor/busybox/LICENSE"],
  },
  uutilsCoreutils: {
    name: "uutils coreutils",
    description: "Rust reimplementation of GNU coreutils compiled to WASI.",
    license: "MIT",
    copyright: "Copyright (c) uutils developers",
    url: "https://github.com/uutils/coreutils",
    licenseFiles: ["vendor/coreutils/LICENSE"],
  },
  vim: {
    name: "Vim",
    version: "9.2",
    description: "Text editor compiled to WASI.",
    license: "Vim License",
    copyright: "Copyright Bram Moolenaar and Vim contributors",
    url: "https://www.vim.org/",
    licenseFiles: ["vendor/vim/LICENSE"],
  },
  curlWasi: {
    name: "curl & Mbed TLS",
    version: "8.11.1 / 3.6.6",
    description: "Command-line HTTP/TLS transfer tool compiled to WASI.",
    license: "curl / Apache-2.0",
    copyright: "Copyright (c) 1996–2024 Daniel Stenberg and contributors; Mbed TLS contributors",
    url: "https://curl.se/",
    licenseFiles: ["vendor/curl-wasi/LICENSE"],
  },
  viu: {
    name: "viu",
    version: "1.6.1",
    description: "Terminal image viewer compiled to WASI.",
    license: "MIT",
    copyright: "Copyright (c) 2019 Atanas Yankov",
    url: "https://github.com/atanunq/viu",
    sourceUrl: "https://github.com/codebutler/viu",
    licenseFiles: ["vendor/viu/LICENSE", "vendor/viu/THIRD-PARTY-LICENSES.txt"],
  },
  browserWasiShim: {
    name: "@bjorn3/browser_wasi_shim",
    version: "0.4.2",
    description: "WASI preview-1 runtime shim for the browser.",
    license: "MIT / Apache-2.0",
    copyright: "Copyright (c) bjorn3 and contributors",
    url: "https://github.com/bjorn3/browser_wasi_shim",
    licenseFiles: ["vendor/wasi/LICENSE"],
  },

  // ── Linux Guest & Wayland ────────────────────────────────────────────
  linuxWasm: {
    name: "Linux Kernel (wasm32 / nix-wasm)",
    description: "Linux kernel, BusyBox and musl libc userspace compiled to WebAssembly.",
    license: "GPL-2.0-only",
    copyright: "Copyright Linus Torvalds and Linux kernel contributors",
    url: "https://github.com/joelseverin/linux",
    sourceUrl: "https://github.com/codebutler/yorenix",
    note: "Distributed under the GNU General Public License v2.0 with no warranty. Build derivations and kernel patches are available at the source repository.",
    licenseFiles: ["vendor/linux-wasm/LICENSE", GPL_2_FILE],
  },
  unkernel: {
    name: "Unkernel",
    version: "0.3.0",
    description: "Browser Linux kernel runtime and virtio host.",
    license: "GPL-2.0-or-later / MIT",
    copyright: "Copyright (C) 2026 Pooya Parsa",
    url: "https://github.com/pithings/unkernel",
    sourceUrl: "https://github.com/codebutler/unkernel",
    note: "Kernel bundle distributed under GNU GPL v2 (or later) with no warranty; host SDK under MIT.",
    licenseFiles: [
      "vendor/unkernel/LICENSE",
      "vendor/unkernel/LICENSE-MIT",
      "vendor/unkernel/THIRD-PARTY.md",
    ],
  },
  wland: {
    name: "wland",
    version: "0.1.0",
    description: "Wayland compositor bridge for Unkernel.",
    license: "MPL-2.0 / MIT",
    copyright: "Copyright (c) 2026 Pooya Parsa",
    url: "https://github.com/codebutler/wland",
    note: "Zig sources and binaries are licensed under MPL-2.0; supporting files under MIT.",
    licenseFiles: ["vendor/unkernel/wland/LICENSE"],
  },
  virglrenderer: {
    name: "virglrenderer",
    description: "Virtual 3D GPU command renderer.",
    license: "MIT",
    copyright: "Copyright virglrenderer contributors",
    url: "https://gitlab.freedesktop.org/virgl/virglrenderer",
    licenseFiles: ["vendor/unkernel/LICENSE-virglrenderer"],
  },
  greenfield: {
    name: "Greenfield",
    description: "In-browser HTML5 Wayland compositor.",
    license: "AGPL-3.0-or-later",
    copyright: "Copyright Greenfield contributors",
    url: "https://github.com/udevbe/greenfield",
    sourceUrl: "https://github.com/codebutler/greenfield",
    note: "Distributed under the GNU Affero General Public License v3.0 with no warranty. Modified source code is available at the source repository.",
    licenseFiles: [AGPL_3_FILE],
  },

  // ── Emulators, Compatibility Layers & Games ──────────────────────────
  chocolateDoom: {
    name: "Chocolate Doom (doom-wasm)",
    description: "DOOM engine compiled to WebAssembly.",
    license: "GPL-2.0-or-later",
    copyright: "Copyright (C) 1993–1996 id Software, Inc.; Copyright (C) 2005–2024 Simon Howard",
    url: "https://github.com/chocolate-doom/chocolate-doom",
    sourceUrl: "https://github.com/cloudflare/doom-wasm",
    note: "Distributed under the GNU General Public License v2.0 with no warranty. Off-thread WebAssembly patches are documented in vendor/doom/SOURCE.md.",
    licenseFiles: [GPL_2_FILE],
  },
  /** The system's own package; the text is that of its licence. */
  dosboxProgram: {
    name: "DOSBox",
    version: "0.74-3",
    description: "x86 DOS emulator, from this system's software repositories.",
    license: "GPL-2.0-or-later",
    copyright: "Copyright (C) The DOSBox Team",
    url: "https://www.dosbox.com/",
    note: "Not part of Yore: the system's own package. Its source code comes from the distribution.",
    licenseFiles: ["vendor/dosbox/LICENSE"],
  },
  /** The system's own package; the text is that of its licence. */
  wineProgram: {
    name: "Wine",
    description: "Windows' programming interface on Linux, from the software repositories.",
    license: "LGPL-2.1-or-later",
    copyright: "Copyright (C) the Wine project authors",
    url: "https://www.winehq.org/",
    note: "Not part of Yore: the system's own package. Its source code comes from the distribution.",
    licenseFiles: ["vendor/berrry-wine/fonts/Wine-LGPL-2.1.txt"],
  },
  dosbox: {
    name: "DOSBox & js-dos",
    version: "6.22",
    description: "x86 DOS emulator compiled to WebAssembly.",
    license: "GPL-2.0-or-later",
    copyright: "Copyright (C) The DOSBox Team; Alexander Guryanov (js-dos)",
    url: "https://github.com/caiiiycuk/js-dos",
    note: "Distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: ["vendor/dosbox/LICENSE"],
  },
  berrryWine: {
    name: "berrry-wine",
    description: "WebAssembly x86 interpreter and Win32/Win16 API compatibility layer.",
    license: "MIT",
    copyright: "Copyright (c) 2026 Vladimir Grichina",
    url: "https://github.com/codebutler/berrry-wine",
    licenseFiles: ["vendor/berrry-wine/LICENSE"],
  },
  wineFonts: {
    name: "Wine Bitmap Fonts, Liberation, Comic Relief & ANAKRON",
    description: "Open-source Win9x stock and metric-compatible replacement fonts.",
    license: "LGPL-2.1-or-later / SIL OFL 1.1",
    copyright: "Copyright Wine Project; Red Hat / Liberation Fonts; Comic Relief; ANAKRON",
    url: "https://www.winehq.org/",
    licenseFiles: [
      "vendor/berrry-wine/fonts/Wine-LGPL-2.1.txt",
      "vendor/berrry-wine/fonts/liberation/LICENSE",
      "vendor/berrry-wine/fonts/comic-relief/OFL.txt",
      "vendor/berrry-wine/fonts/ANAKRON-OFL.txt",
    ],
  },
  webaudioTinysynth: {
    name: "webaudio-tinysynth",
    description: "Web Audio General MIDI synthesizer for Win32 MIDI playback.",
    license: "Apache-2.0",
    copyright: "Copyright (c) g200kg",
    url: "https://github.com/g200kg/webaudio-tinysynth",
    licenseText: WEBAUDIO_TINYSYNTH_APACHE_NOTE,
  },
  champagne: {
    name: "Champagne",
    description: "Classic macOS application compatibility layer compiled to WebAssembly.",
    license: "LGPL-2.1-or-later / GPL-2.0",
    copyright: "Copyright Champagne contributors",
    url: "https://github.com/codebutler/Champagne",
    note: "Champagne's own sources are LGPL-2.1-or-later; the combined WebAssembly binary links Unicorn and QEMU statically and is distributed under GNU GPL v2.0 with no warranty.",
    licenseFiles: ["vendor/champagne/LICENSE", "vendor/champagne/COPYING.qemu"],
  },
  champagneUnicornQemu: {
    name: "Unicorn Engine, unicorn.js & QEMU (TCG/TCI)",
    description: "CPU emulation core linked into Champagne.",
    license: "GPL-2.0-only",
    copyright: "Copyright Unicorn Engine contributors; Fabrice Bellard and QEMU contributors",
    url: "https://www.unicorn-engine.org/",
    sourceUrl: "https://github.com/codebutler/Champagne",
    note: "Distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: [
      "vendor/champagne/COPYING.unicorn",
      "vendor/champagne/LICENSE.unicorn-js",
      "vendor/champagne/LICENSE.qemu",
    ],
  },
  champagneTinf: {
    name: "tinf",
    description: "Tiny inflate decompression library.",
    license: "zlib",
    copyright: "Copyright (c) 2003–2019 Joergen Ibsen",
    url: "https://github.com/jibsen/tinf",
    licenseFiles: ["vendor/champagne/LICENSE.tinf"],
  },
  executor: {
    name: "Executor 2000",
    description: "Clean-room classic 68k Macintosh API reimplementation compiled to WebAssembly.",
    license: "MIT",
    copyright:
      "Copyright 1986–2004 Abacus Research & Development, Inc.; Copyright 2018–2019 Wolfgang Thaller",
    url: "https://github.com/autc04/executor",
    sourceUrl: "https://github.com/codebutler/executor",
    licenseFiles: ["vendor/executor/LICENSE"],
  },
  executorApps: {
    name: "Bundled Classic Apps (Flynn, Geomys, Wallops, MacPaint 1.3)",
    description: "Bundled classic Macintosh applications.",
    license: "ISC / Non-Commercial (MacPaint 1.3)",
    copyright: "Copyright Flynn contributors; Micheal Waltz; joshua stein; Apple Inc. (CHM)",
    licenseFiles: [
      "vendor/executor/apps/Flynn.LICENSE",
      "vendor/executor/apps/Geomys.LICENSE",
      "vendor/executor/apps/Wallops.LICENSE",
      "vendor/executor/apps/MacPaint.LICENSE",
    ],
  },
  ruffle: {
    name: "Ruffle",
    description: "Flash Player emulator (AVM1 & AVM2) compiled to WebAssembly.",
    license: "MIT / Apache-2.0",
    copyright: "Copyright (c) 2018 Ruffle LLC and Ruffle contributors",
    url: "https://github.com/ruffle-rs/ruffle",
    licenseFiles: ["vendor/ruffle/LICENSE_MIT", "vendor/ruffle/LICENSE_APACHE"],
  },
  /** The system's own package; the text is that of its licence. */
  scummvmProgram: {
    name: "ScummVM",
    description: "Classic adventure game engine, from this system's software repositories.",
    license: "GPL-3.0-or-later",
    copyright: "Copyright (C) The ScummVM Team",
    url: "https://www.scummvm.org/",
    note: "Not part of Yore: the system's own package. Its source code comes from the distribution.",
    licenseFiles: ["vendor/scummvm/LICENSE"],
  },
  scummvm: {
    name: "ScummVM",
    version: "2.9.1",
    description: "Classic point-and-click adventure game interpreter compiled to WebAssembly.",
    license: "GPL-3.0-or-later",
    copyright: "Copyright (C) ScummVM Team",
    url: "https://github.com/scummvm/scummvm",
    note: "Distributed under the GNU General Public License v3.0 with no warranty.",
    licenseFiles: ["vendor/scummvm/LICENSE"],
  },
  pumpkinOs: {
    name: "PumpkinOS",
    description: "Clean-room Palm OS reimplementation compiled to WebAssembly.",
    license: "GPL-3.0-or-later",
    copyright: "Copyright (C) PumpkinOS contributors",
    url: "https://github.com/migueletto/PumpkinOS",
    note: "Distributed under the GNU General Public License v3.0 with no warranty.",
    licenseFiles: ["vendor/pumpkin/LICENSE"],
  },
  classicube: {
    name: "ClassiCube",
    description: "Open-source Minecraft Classic client compiled to WebAssembly.",
    license: "BSD-3-Clause",
    copyright: "Copyright (c) 2014–2024 UnknownShadow200 and contributors",
    url: "https://github.com/UnknownShadow200/ClassiCube",
    licenseFiles: ["vendor/classicube/LICENSE"],
  },
  tic80: {
    name: "TIC-80",
    version: "1.1.2837",
    description: "Fantasy computer runtime compiled to WebAssembly.",
    license: "MIT",
    copyright: "Copyright (c) 2017 Vadim Grigoruk",
    url: "https://github.com/nesbox/TIC-80",
    licenseFiles: ["vendor/tic80/LICENSE"],
  },
  wasm4: {
    name: "WASM-4",
    version: "2.7.1",
    description: "WebAssembly fantasy game console runtime.",
    license: "ISC",
    copyright: "Copyright (c) 2021 Bruno Garcia",
    url: "https://github.com/aduros/wasm4",
    licenseText: WASM4_ISC_LICENSE,
  },
  tuxRacer: {
    name: "Extreme Tux Racer & TuxRacer.js",
    description: "Downhill racing game and TypeScript/WebGL2 browser port.",
    license: "GPL-2.0-or-later",
    copyright:
      "Copyright (C) Sunspire Studios, Extreme Tux Racer Team, and TuxRacer.js contributors",
    url: "https://github.com/ebbejan/tux-racer-js",
    note: "Engine and assets distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: [GPL_2_FILE],
  },

  // ── Retro (EmulatorJS + Cores + Homebrew) ────────────────────────────
  emulatorJs: {
    name: "EmulatorJS",
    description: "Multi-system libretro WebAssembly frontend.",
    license: "GPL-3.0-or-later",
    copyright: "Copyright (C) EmulatorJS contributors",
    url: "https://github.com/EmulatorJS/EmulatorJS",
    note: "Distributed under the GNU General Public License v3.0 with no warranty.",
    licenseFiles: ["vendor/emulatorjs/LICENSE"],
  },
  coreFceumm: {
    name: "FCEUmm (libretro)",
    description: "Nintendo Entertainment System (NES) emulator core.",
    license: "GPL-2.0-only",
    copyright: "Copyright (C) FCEUX / FCEUmm contributors",
    url: "https://github.com/libretro/libretro-fceumm",
    note: "Distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: ["vendor/emulatorjs/cores/fceumm/license.txt"],
  },
  coreNestopia: {
    name: "Nestopia UE (libretro)",
    description: "Nintendo Entertainment System (NES) emulator core, used on Linux.",
    license: "GPL-2.0-or-later",
    copyright:
      "Copyright (C) Martin Freij, R. Belmont, R. Danbrook and the Nestopia UE contributors",
    url: "https://github.com/libretro/nestopia",
    note: "Not part of Yore: the system's own package.",
    licenseFiles: ["vendor/emulatorjs/cores/fceumm/license.txt"],
  },
  coreSnes9x: {
    name: "Snes9x (libretro)",
    description: "Super Nintendo Entertainment System (SNES) emulator core.",
    license: "Snes9x Non-Commercial License",
    copyright: "Copyright (c) 1996–2006 Gary Henderson, Jerremy Koot and Snes9x contributors",
    url: "https://github.com/snes9xgit/snes9x",
    licenseFiles: ["vendor/emulatorjs/cores/snes9x/license.txt"],
  },
  coreGambatte: {
    name: "Gambatte (libretro)",
    description: "Game Boy / Game Boy Color emulator core.",
    license: "GPL-2.0-only",
    copyright: "Copyright (C) Sinamas and Gambatte contributors",
    url: "https://github.com/libretro/gambatte-libretro",
    note: "Distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: ["vendor/emulatorjs/cores/gambatte/license.txt"],
  },
  coreMgba: {
    name: "mGBA (libretro)",
    description: "Game Boy Advance emulator core.",
    license: "MPL-2.0",
    copyright: "Copyright (c) Vicki Pfau and mGBA contributors",
    url: "https://github.com/mgba-emu/mgba",
    note: "Source code is available under the Mozilla Public License 2.0.",
    licenseFiles: ["vendor/emulatorjs/cores/mgba/license.txt"],
  },
  coreGenesisPlusGx: {
    name: "Genesis Plus GX (libretro)",
    description: "Sega Genesis / Mega Drive, Master System and Game Gear core.",
    license: "Genesis Plus GX Non-Commercial License",
    copyright: "Copyright (c) 1998–2003 Charles MacDonald; Copyright (c) 2007–2023 Eke-Eke",
    url: "https://github.com/ekeeke/Genesis-Plus-GX",
    licenseFiles: ["vendor/emulatorjs/cores/genesis_plus_gx/license.txt"],
  },
  retroHomebrewRoms: {
    name: "Bundled Homebrew ROMs (Driar, Tobu Tobu Girl, Anguna)",
    description: "Freely-redistributable homebrew starter games.",
    license: "MIT / CC BY-SA 4.0 / CC BY-NC 3.0",
    copyright:
      "Driar (Adolfsson & Eriksson); Tobu Tobu Girl (Tangram Games); Anguna (Nathan Tolbert & Chris Hildenbrand)",
    url: "https://github.com/SimonLarsen/tobutobugirl",
    licenseFiles: ["roms/tobu-LICENSE.txt", "roms/anguna.txt", "roms/driar.txt"],
  },

  // ── Machines (VM Emulators) ──────────────────────────────────────────
  v86: {
    name: "v86",
    description: "x86 PC emulator in WebAssembly and JavaScript.",
    license: "BSD-2-Clause",
    copyright: "Copyright (c) 2012 The v86 contributors",
    url: "https://github.com/copy/v86",
    licenseFiles: ["vendor/v86/LICENSE"],
  },
  qemu: {
    name: "QEMU (qemu-wasm)",
    version: "8.2.0",
    description: "Multi-architecture system emulator (x86_64, aarch64, riscv64) in WebAssembly.",
    license: "GPL-2.0-only",
    copyright: "Copyright (C) 2003–2024 Fabrice Bellard and QEMU contributors",
    url: "https://www.qemu.org/",
    sourceUrl: "https://github.com/ktock/qemu-wasm",
    note: "Distributed under the GNU General Public License v2.0 with no warranty. Display and audio patches live in vendor/qemu/.",
    licenseFiles: [GPL_2_FILE],
  },
  basiliskIi: {
    name: "Basilisk II",
    description: "68k Macintosh II / Quadra emulator compiled to WebAssembly.",
    license: "GPL-2.0-or-later",
    copyright: "Copyright (C) 1997–2008 Christian Bauer and Basilisk II contributors",
    url: "https://github.com/kanjitalk755/macemu",
    sourceUrl: "https://github.com/mihaip/macemu",
    note: "Distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: [GPL_2_FILE],
  },
  miniVmac: {
    name: "Mini vMac",
    description: "68k Macintosh Plus emulator compiled to WebAssembly.",
    license: "GPL-2.0-only",
    copyright: "Copyright (C) 1996–2018 Paul C. Pratt and contributors",
    url: "https://www.gryphel.com/c/minivmac/",
    sourceUrl: "https://github.com/mihaip/minivmac",
    note: "Distributed under the GNU General Public License v2.0 with no warranty.",
    licenseFiles: [GPL_2_FILE],
  },
  tinyEmu: {
    name: "TinyEMU",
    description: "RISC-V and x86 system emulator compiled to WebAssembly.",
    license: "MIT",
    copyright: "Copyright (c) 2016–2017 Fabrice Bellard",
    url: "https://bellard.org/tinyemu/",
    licenseFiles: ["vendor/tinyemu/LICENSE"],
  },

  // ── Icons (Glyphs) ───────────────────────────────────────────────────
  pixelarticons: {
    name: "Pixelarticons",
    description: "Open-source pixel art icon set and SVG cursors.",
    license: "MIT",
    copyright: "Copyright (c) 2019 Gerrit Halfmann",
    url: "https://pixelarticons.com/",
    licenseFiles: ["img/icons/pixelarticons/LICENSE"],
  },
  hackerNoonIcons: {
    name: "HackerNoon Pixel Icon Library",
    description: "Pixel icon library.",
    license: "MIT",
    copyright: "Copyright (c) 2023 HackerNoon",
    url: "https://github.com/hackernoon/pixel-icon-library",
    licenseFiles: ["img/icons/hackernoon/LICENSE"],
  },
  dotto: {
    name: "Dotto",
    description: "Pixel-art emoji icon set.",
    license: "CC BY-SA 4.0",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
    licenseFiles: ["img/icons/dotto/LICENSE"],
  },
} as const satisfies Record<string, AppCredit>;

/** Shared speech synthesis credits used by apps exposing Yore's TTS voices. */
export const SPEECH_CREDITS: readonly AppCredit[] = [
  CREDITS.flite,
  CREDITS.svoxPico,
  CREDITS.meSpeak,
  CREDITS.musashi,
  CREDITS.dectalk,
  CREDITS.samJs,
];
