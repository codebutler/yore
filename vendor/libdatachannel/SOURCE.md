# libdatachannel for the native host's WebRTC

The native desktop's `RTCPeerConnection` (`sdk/platform/native/rtc/`) is
[libdatachannel](https://github.com/paullouisageneau/libdatachannel) built
with [Mbed TLS](https://github.com/Mbed-TLS/mbedtls) for DTLS — no OpenSSL,
no media, no WebSocket — plus pc's own event-queue shim
(`sdk/platform/native/yore-native/src/rtc.rs`), linked into one
`libyore-rtc.dylib` that Bun FFI loads.

`rtc_shown.cpp` beside the shim adds one function to the C interface,
`yrtc_shown_certificate`: the certificate the other end really showed. It
includes libdatachannel's `src/capi.cpp`, and `rtc_shown.cmake` (given to CMake
as `CMAKE_PROJECT_libdatachannel_INCLUDE`) builds it in that file's place, so
the sources stay as pinned. When the pin moves, look at `capi.cpp` again:
`getPeerConnection`, `wrap` and `copyAndReturn` are what it uses. Every host
that builds the library needs the option; without the function
`peer-connection.ts` does not load the library.

`manifest.json` pins both sources by tag and exact commit, every submodule
by commit, the one Mbed TLS option enabled through a user config header
(`MBEDTLS_SSL_DTLS_SRTP`, which libdatachannel's DTLS transport needs even
without media) and the CMake options. Nothing is patched: if libdatachannel
needs a change, it goes to a `codebutler/libdatachannel` fork first and the
pin moves to the fork's commit. Never contact the upstream projects.

## Build

Requires macOS arm64, Xcode command-line tools, CMake, Ninja, Git and Bun.
Sources and builds live in an external cache, never this checkout:

```sh
# First time: fetches the pinned sources (build-time network only).
bun scripts/native/build-rtc.mjs --cache "$HOME/Library/Caches/Yore Native/rtc" --fetch
# Later: offline rebuild; the checkouts must still match the pins exactly.
bun scripts/native/build-rtc.mjs --cache "$HOME/Library/Caches/Yore Native/rtc"
```

It writes `<cache>/lib/libyore-rtc.dylib` (about 2.7 MB; it links only
libc++ and libSystem) and `provenance.json` (the library's sha256, the
manifest's and the shim's). The desktop (`scripts/native/rtc-library.ts`)
loads it from `YORE_RTC_LIBRARY` or that default path and refuses it, by
name, when the manifest or shim changed since it was built. Without it the
native desktop still runs; YoreNet reports itself unavailable.

## Licenses

libdatachannel is MPL-2.0; libjuice and usrsctp (its submodules) are
MPL-2.0 and BSD-3-Clause; Mbed TLS is Apache-2.0. Their license files stay
beside the sources in the cache; a distribution of the library must carry
them.
