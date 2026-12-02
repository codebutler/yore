# Vendored browser runtime

Built from https://github.com/codebutler/unkernel (SDK 0.3.0) and https://github.com/codebutler/wland (0.1.0) with the commits below. See README.md for rebuild instructions.

```text
UNKERNEL_REF=c4d7e4e770119aebb9375f2cde19ea2429aef210
WLAND_REF=002383796c74597894915157484431dd4afdf1f0
KERNEL_ABI=4
```

Linux is GPL-2.0-only. The unkernel drivers, emulator, base layer and renderer glue are GPL-2.0-or-later. The SDK and virglrenderer are MIT. The wland compositor is MPL-2.0 and its JavaScript library is MIT. See LICENSE, LICENSE-MIT, LICENSE-virglrenderer, wland/LICENSE and THIRD-PARTY.md for the component notices, including the guest Vulkan translator and BusyBox.

## Runtime and declaration files (SHA-256)

```text
c9cc231ed46a169b6a5dadf040dd5e19ecde25152bb0b09ad1ead1425c44075b  dist/_chunks/client.mjs
314d21be2a489b3c23a788b29446fa3fffb0e7980424d0f6bdf491cf4a92a94b  dist/_chunks/core.mjs
5391345a14d556e07713c863ba5707f8ab037d8052d6f4d2238a4b4a613245df  dist/_chunks/index.d.mts
31144191d1f426a40633952cde4cca66d71a5c77cc34a6741b12bc51e058561e  dist/_chunks/vk-host.mjs
10fa58e384c1786282a938145f8f36b36bc9b2e70d73c48134b0c0c018afb4e7  dist/_chunks/vk-shader.mjs
6276436361fea1fee216c3e74e646069e722dcb9819bab9f614ec802b7728ed3  dist/kwvk-naga.wasm
6db32f4d041b1377d0cdec95690a2b55b7d41fee1446e061147339f9dc3cfc32  dist/unkernel.wasm
ab244c6bbd34b22a36a3042b01acb92412d109ef7f6ca61c41abc1b2d8276115  dist/virgl.mjs
8d0fa5ff9ac7c9360f82fd3d88b530e2d9510076d0d6fef0a7ff2cb344d35979  dist/virgl.wasm
cdefb320d29cf77ba8729a49bded2b31e165c323d3da24e750d709c8cddccea0  dist/web.d.mts
f68d11d00f16f8a1c15ea8a0ad4049f0e09923dafb4ca9e3b0cf8d1049418ef3  dist/web.mjs
5e2bd2e97c627882b6acc7e180109b6302e656f4fd3643640c2d149bb52d169d  wland/engine.mjs
a5d130894f12e77e9a8fe3045b06319b153f4d305987bc51c6acf399a17c5a72  wland/link-stream.mjs
21b260f6719cfd76242f898bf6ea8d33babe00476fcad9f2ed177ba8bd866ac0  wland/wland.wasm
```
