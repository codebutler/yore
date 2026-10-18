# Wine catalog icons

Run `bun scripts/extract-wine-catalog-icons.mjs` to regenerate these PNGs. The
script reads the four locally bundled executables and fetches the remaining
catalog executables through Yore's Wine preview proxy. It uses the vendored
Wine resource extractor to preserve each program's own icon.

59 catalog executables contain embedded icons. Six DirectX SDK samples do not
contain an icon resource, so their PNGs use the runtime's stock
`IDI_APPLICATION` icon from `vendor/wine-assembly/icons/system/oic_sample.ico`.
