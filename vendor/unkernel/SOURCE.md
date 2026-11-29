# unkernel spike sources

The npm README names the package `unkernel`. This tree contains the unmodified published files from [unkernel 0.2.0-261128-df6d726](https://registry.npmjs.org/unkernel/-/unkernel-0.2.0-261128-df6d726.tgz). Tarball SHA-256 is `0ebeec77c56961336cf2714de33e24566aaf940d55ea3b19fa4b08f642c16dfd`. No fork was created. A `codebutler/` fork with pinned build recipes and corresponding source for the distributed binaries is required before shipping.

Use the web entry and wasm under `dist/` from the same origin. The embedded BusyBox initramfs suffices for every probe. The test VM downloads no distribution image. Run `bun vendor/unkernel/prepare-store.mjs` with xz and zstd installed to populate the ignored `store/` directory before starting Vite. The helper verifies the cache.nixos.org-1 Ed25519 signature, traverses signed references and checks the decompressed NAR hash and size. Each Nix output retains its own licenses. No NARs are committed.

## Licensing and GUI artifacts

The project default is GPL-2.0-or-later. The package expressly identifies the Linux 7.3.4 binary, arch patches and embedded BusyBox as GPL-2.0-only and declares the npm aggregate MIT AND GPL-2.0-only. The SDK is MIT. Virglrenderer and Emscripten are MIT with GPL-2.0-or-later integration glue. The Vulkan translator carries MIT/Apache-2.0 components and GPL glue. Keep LICENSE, LICENSE-MIT and THIRD-PARTY.md with the package.

The wland engine, stream transport, wasm compositor and static aarch64 relay are byte copies from [trynix's pinned GUI deployment](https://trynix.dev/gui.d0c8b8ba4ad7/engine.mjs), directory `gui.d0c8b8ba4ad7`. Fetch each by its local filename except `wlandr.bin`, published as `wlandr`. The extension lets Vite serve it as binary data. The JS is MIT and the Zig core and relay binaries are MPL-2.0. The directory includes the [wland license](https://github.com/pithings/wland/blob/main/LICENSE) and [DejaVu font notices](https://github.com/dejavu-fonts/dejavu-fonts/blob/master/LICENSE) for the font copied from the same deployment. trynix is MIT. Its resolver and relay setup informed this adapter. The committed store preparer and display adapter are new implementations.

## SHA-256 of published files

```text
231f7edcc7352d7734a96eef0b8030f77982678c516876fcb81e25b32d68564c  LICENSE
e2aa219a64c76b5bd06d177c4229a95edfff44a0276af9eb4b4b8e20c613e05e  LICENSE-MIT
6ebd507c3bebc211d9e828cf21c4b726f3dd6122920b33650418ba4cdc01f7b1  README.md
3aaf44e8680f98a5c37918f47397b3b68a5ba426b5ccce21a059b04f7cc1dab4  THIRD-PARTY.md
49e29d841707c29b405aa08974126abcf17f11c7d9f0893817f319b6ab1b034f  dist/_chunks/cli-imports.mjs
09bb0ae3503da2f85ccd1df7ea1a29ef27552cbaf4ea5762e4fcdbfd3a8dae3a  dist/_chunks/core.mjs
453ddff9c11456f980525200e49052051ad5838e4d72c4a7aa67e6a9bdd2509c  dist/_chunks/index.d.mts
b05b69a1b91be07ad253e925f25f0faeb579f22c79c70a44789345309539bef2  dist/_chunks/node.mjs
31144191d1f426a40633952cde4cca66d71a5c77cc34a6741b12bc51e058561e  dist/_chunks/vk-host.mjs
10fa58e384c1786282a938145f8f36b36bc9b2e70d73c48134b0c0c018afb4e7  dist/_chunks/vk-shader.mjs
f4c5cf9bb78e85f15dc27180260637cf24b2a24bc39e0788783a3accc4dde614  dist/cli.d.mts
786d1e1ae4bb5ccb58775b27efd904037f1633a9eb85871db589fe5187429816  dist/cli.mjs
03231fb0ca6ce2214b9152739e6589c7713c6c2dba1f1226d0fb974ca8731f63  dist/kwvk-naga.wasm
e794f8504124bcae31ccc745b3a2cced423aa300eb4d35ea79c2df965b042acf  dist/node.d.mts
c79fc45508153cbb0737112b785a90eaf5eb0e86db57b611986a8ac9052fdbf6  dist/node.mjs
820bc1d4e6d38f09b4e258de42278f5e02d3bb4ab694961163f8dffc9e4e9f12  dist/unkernel.wasm
ab244c6bbd34b22a36a3042b01acb92412d109ef7f6ca61c41abc1b2d8276115  dist/virgl.mjs
8d0fa5ff9ac7c9360f82fd3d88b530e2d9510076d0d6fef0a7ff2cb344d35979  dist/virgl.wasm
f12cab4351793a14d5eb1b371cdeb8150293983b9263c978c04260d79a53f9d1  dist/web.d.mts
83c973c3ffc832065825935c7c9f9fcae101f9d2449f412831d655d45fde9374  dist/web.mjs
dd5848dd4a795cf55d882942e703e0c98c05d6fc86ff0c2ef181131889d7f8e5  package.json
9d9bfebceb1c3f6f4ad383ded568a6926086208f43f7f92f92f7e93a1383fa38  wland/DejaVuSansMono.ttf
7a083b136e64d064794c3419751e5c7dd10d2f64c108fe5ba161eae5e5958a93  wland/FONT-LICENSE
ff51d9dc16119bbb953d237046ca1d814bafd4cb1911a13f50197d73beaa8869  wland/LICENSE
fd4fb9b05fd4f2ce84efbd85593ebc957ac2435270c95800b839e02b0016017f  wland/engine.mjs
f695ed1bed1b34d42f3bebe9eed57f32f1d4e3f4929391adb45376e2518e29dd  wland/link-stream.mjs
7d591edb5bd7a7315989f463fee248f2dced775dbd1af7b8c13c5ca9530d21bc  wland/link-ws.mjs
a2485e03295ee0ab8a186e337779aa427d64fdba44c57d6be0ba55949fc2419e  wland/remote-core.mjs
5ab02a3a2ae414a0b438f7c9d788dd78ab7391db09b6f496f2d9e65fae5fe541  wland/wland.wasm
8bc7776cc8062d16151bc0e6f1d7d35f3436b2fd6732efeac9eb0f0827442079  wland/wlandr.bin
```
