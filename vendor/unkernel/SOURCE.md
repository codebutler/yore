# Vendored browser runtime

Built from https://github.com/codebutler/unkernel (SDK 0.3.0-261215-c4ca580) and https://github.com/codebutler/wland (0.1.0) with the commits below. See README.md for rebuild instructions.

```text
UNKERNEL_REF=c4ca580d17a289cbd868bf844de814ef83b1107e
WLAND_REF=5c41d44c5a57235659bc678e18296ccf07d6d331
KERNEL_ABI=4
```

Linux is GPL-2.0-only. The unkernel drivers, emulator, base layer and renderer glue are GPL-2.0-or-later. The SDK and virglrenderer are MIT. The wland compositor is MPL-2.0 and its JavaScript library is MIT. See LICENSE, LICENSE-MIT, LICENSE-virglrenderer, wland/LICENSE and THIRD-PARTY.md for the component notices, including the guest Vulkan translator and BusyBox.

## Runtime and declaration files (SHA-256)

```text
c9cc231ed46a169b6a5dadf040dd5e19ecde25152bb0b09ad1ead1425c44075b  dist/_chunks/client.mjs
c2c4058e26676f7397e5f991459a4d7e507074817ac19b9fa3eff4660a383310  dist/_chunks/core.mjs
b0511a7f24e6f9c2e3fbc7d95f9efb03ec0a79cacce1a0426de428054567f071  dist/_chunks/index.d.mts
31144191d1f426a40633952cde4cca66d71a5c77cc34a6741b12bc51e058561e  dist/_chunks/vk-host.mjs
10fa58e384c1786282a938145f8f36b36bc9b2e70d73c48134b0c0c018afb4e7  dist/_chunks/vk-shader.mjs
62e1aaeb43fcff7eb0696137816f6f3de628294565f44d89e73e672c51c0efae  dist/kwvk-naga.wasm
5d4606909bbb9ef77448c87a5331879af477b28f8acbc7feb547eee215aac19f  dist/unkernel.wasm
ab244c6bbd34b22a36a3042b01acb92412d109ef7f6ca61c41abc1b2d8276115  dist/virgl.mjs
8d0fa5ff9ac7c9360f82fd3d88b530e2d9510076d0d6fef0a7ff2cb344d35979  dist/virgl.wasm
e78b2288a56221ee3a2abeaf4900858060f25e4a3ae818ffbfb60b150248b604  dist/web.d.mts
d1d965e13b100be165ddcaab0149cfdfbeabb1704962a35b8679a3b2fcb13180  dist/web.mjs
c88cb21bc196183eac3952e832fb1299a2b5d308b0a6fac3e959671b9dc13b8b  wland/engine.mjs
a5d130894f12e77e9a8fe3045b06319b153f4d305987bc51c6acf399a17c5a72  wland/link-stream.mjs
d5126620bd26f161ae97daf3660c45ba62e40369480eb97c9e37c0522a4b9421  wland/wland.wasm
```
