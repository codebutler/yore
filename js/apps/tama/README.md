# Tama — the bundled ROM

The Tama app boots the original Tamagotchi P1 program automatically. That
program is a ROM file the app loads at runtime (never compiled into the wasm —
see `vendor/tamalib/`), shipped here as a committed asset:

```
js/apps/tama/tama.b     12,288 bytes
    MD5   3fce172403c27274e59723bbb9f6d8e9
    SHA-1 4b4979cf92dc9d2fb6d7295a38f209f3da144f72
```

`store.ts` fetches `./tama.b` on boot (a user-swapped dump in
`/Home/Library/Tama/` wins if present). Verify a candidate file before
committing it:

```sh
[ "$(sha1sum tama.b | cut -d' ' -f1)" = 4b4979cf92dc9d2fb6d7295a38f209f3da144f72 ] \
  && echo OK || echo MISMATCH
```

If `tama.b` is absent the app shows a "ROM is missing from this build" state
instead of a pet — the rest of the app still type-checks and the emulator core
still works; only the program is missing.
