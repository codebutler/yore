# Wine catalog icons

Run `bun scripts/extract-wine-catalog-icons.mjs` to regenerate these PNGs. The
script reads the four locally bundled executables and fetches the remaining
catalog executables through Yore's Wine preview proxy. It uses the vendored
Wine resource extractor to preserve each program's own icon.

Every catalog executable contains an embedded icon except six DirectX SDK
samples (DDraw Sample 1 and 2, Palette, Stretch, Wormhole, Donut). A program
without an icon of its own shows its group's fallback: the DirectX SDK
samples use the SDK's own sample icon, `sources/directx.ico` (see
`sources/README.md`). A program in any other group would fall back to the
runtime's stock `IDI_APPLICATION` icon,
`vendor/berrry-wine/icons/system/oic_sample.ico`.
