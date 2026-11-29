#!/usr/bin/env bun
// Pass 2: Yore6, icons/yore, yorelink, C cb_*→yore_* string rewrite (files
// renamed separately via git mv / copy). Keeps fdcb: wire prefix bytes unchanged.
import { readFileSync, writeFileSync, readdirSync, statSync } from "fs";
import { join } from "path";

const ROOT = new URL("..", import.meta.url).pathname;
const SKIP = new Set(["node_modules", ".git", "blog", ".screenshots", "shots"]);

const EXT = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".md",
  ".json",
  ".sh",
  ".c",
  ".h",
  ".patch",
  ".yml",
  ".yaml",
  ".txt",
]);

/** @param {string} dir @returns {Generator<string,undefined,unknown>} */
function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) yield* walk(full);
    else if (st.isFile()) {
      const dot = name.lastIndexOf(".");
      const ext = dot >= 0 ? name.slice(dot) : "";
      if (EXT.has(ext) || name === "CLAUDE.md" || name === "AGENTS.md" || name === "CNAME")
        yield full;
    }
  }
}

/** @param {string} src */
function transform(src) {
  let out = src;

  // Icons path
  out = out.replaceAll("img/icons/yore/", "img/icons/yore/");
  out = out.replaceAll("`img/icons/yore/`", "`img/icons/yore/`");
  out = out.replaceAll("(`/img/icons/yore/`", "(`/img/icons/yore/`");
  out = out.replaceAll("go in `img/icons/yore/`", "go in `img/icons/yore/`");
  out = out.replaceAll(
    "Sprites we draw ourselves go in `img/icons/yore/`",
    "Sprites we draw ourselves go in `img/icons/yore/`",
  );
  out = out.replaceAll("drawn into `img/icons/yore/`", "drawn into `img/icons/yore/`");
  out = out.replaceAll("in `img/icons/yore/`", "in `img/icons/yore/`");
  out = out.replaceAll("img/icons/yore`", "img/icons/yore`");

  // Collab dir imports → yorelink
  out = out.replaceAll('from "../../yorelink/', 'from "../../yorelink/');
  out = out.replaceAll("from '../../yorelink/", "from '../../yorelink/");
  out = out.replaceAll('from "../yorelink/', 'from "../yorelink/');
  out = out.replaceAll("from '../yorelink/", "from '../yorelink/");
  out = out.replaceAll("sdk/net/yorelink/internal/", "sdk/net/yorelink/internal/");
  out = out.replaceAll("`sdk/net/yorelink/internal/`", "`sdk/net/yorelink/internal/`");
  out = out.replaceAll("yorelink/y-session", "yorelink/y-session");
  out = out.replaceAll("yorelink/invite", "yorelink/invite");
  out = out.replaceAll("yorelink/share-dialogs", "yorelink/share-dialogs");
  out = out.replaceAll("yorelink/yorelink-doc", "yorelink/yorelink-doc");
  out = out.replaceAll("yorelink/text-diff", "yorelink/text-diff");
  out = out.replaceAll("yorelink/model-diff", "yorelink/model-diff");
  out = out.replaceAll(".claude/rules/yorelink.md", ".claude/rules/yorelink.md");
  out = out.replaceAll("`yorelink.md`", "`yorelink.md`");

  // Doc collab API → YoreLink
  out = out.replaceAll("createYoreLink", "createYoreLink");
  out = out.replaceAll("YoreLinkStatus", "YoreLinkStatus");
  out = out.replaceAll("YoreLinkHooks", "YoreLinkHooks");
  out = out.replaceAll("YoreLinkEntryBase", "YoreLinkEntryBase");
  out = out.replaceAll("YoreLinkSession", "YoreLinkSession");
  out = out.replaceAll("yorelink-doc.ts", "yorelink-doc.ts");
  out = out.replaceAll("yorelink-doc.js", "yorelink-doc.js");

  // Yore6 (keep fdcb: literal — do NOT replace fdcb)
  out = out.replaceAll("tryHandleYore6Tcp", "tryHandleYore6Tcp");
  out = out.replaceAll("dispatchYore6Connection", "dispatchYore6Connection");
  out = out.replaceAll("yore6ActiveConnections", "yore6ActiveConnections");
  out = out.replaceAll("enableYore6Sink", "enableYore6Sink");
  out = out.replaceAll("isYore6Address", "isYore6Address");
  out = out.replaceAll("YORE6_PREFIX_BYTES", "YORE6_PREFIX_BYTES");
  out = out.replaceAll("YORE6_PREFIX", "YORE6_PREFIX");
  out = out.replaceAll("yore6-addr.ts", "yore6-addr.ts");
  out = out.replaceAll("yore6-addr.test.ts", "yore6-addr.test.ts");
  out = out.replaceAll("yore6-addr", "yore6-addr");
  out = out.replaceAll("yore6Debug", "yore6Debug");
  out = out.replaceAll("[vnet-yore6]", "[vnet-yore6]");
  out = out.replaceAll("vnet-yore6", "vnet-yore6");
  out = out.replaceAll("Yore6", "Yore6");
  // Remaining bare yore6 as a token (not inside fdcb / longer ids)
  out = out.replace(/(?<![a-zA-Z0-9_/])yore6(?![a-zA-Z0-9_])/g, "yore6");

  // ISO volume id
  out = out.replaceAll('FIXED_ID = "YORE"', 'FIXED_ID = "YORE"');

  // C filenames + symbols (wasm import_name strings stay spawn/sock_*)
  out = out.replaceAll("ash-yore-spawn.patch", "ash-yore-spawn.patch");
  out = out.replaceAll("yore_net.c", "yore_net.c");
  out = out.replaceAll("yore_net.o", "yore_net.o");
  out = out.replaceAll("yore_spawn.c", "yore_spawn.c");
  out = out.replaceAll("yore_spawn.o", "yore_spawn.o");
  out = out.replaceAll("YORE_NET_SRC", "YORE_NET_SRC");
  out = out.replaceAll("YORE_IMPORT", "YORE_IMPORT");
  out = out.replaceAll("YORE_REDIR_MAX", "YORE_REDIR_MAX");
  out = out.replaceAll("__yore_", "__yore_");
  out = out.replaceAll("yore_spawn_pipeline", "yore_spawn_pipeline");
  out = out.replaceAll("yore_spawn_redirect", "yore_spawn_redirect");
  out = out.replaceAll("yore_spawn_capture", "yore_spawn_capture");
  out = out.replaceAll("yore_spawn", "yore_spawn");
  out = out.replaceAll("yore_redir_spec", "yore_redir_spec");
  out = out.replaceAll("yore_redir", "yore_redir");
  out = out.replaceAll("yore_pack_cwd", "yore_pack_cwd");
  out = out.replaceAll("yore_sock_", "yore_sock_");
  out = out.replaceAll("yore_poll_", "yore_poll_");
  out = out.replaceAll("yore_get_winsize", "yore_get_winsize");
  out = out.replaceAll("yore_errno", "yore_errno");
  out = out.replaceAll("yore_sig", "yore_sig");
  out = out.replaceAll("yore_net", "yore_net");
  out = out.replaceAll("yoreImports", "yoreImports");
  out = out.replaceAll("yore host-bridge", "yore host-bridge");
  out = out.replaceAll("/* yore ", "/* yore ");
  out = out.replaceAll("// yore ", "// yore ");
  out = out.replaceAll("yore.fork_", "yore.fork_");
  out = out.replaceAll("yore.spawn", "yore.spawn");
  out = out.replaceAll("yore.poll_", "yore.poll_");
  out = out.replaceAll("yore.get_winsize", "yore.get_winsize");
  out = out.replaceAll("yore.sock_", "yore.sock_");
  out = out.replaceAll("`yore.", "`yore.");

  return out;
}

let n = 0;
for (const file of walk(ROOT)) {
  const before = readFileSync(file, "utf8");
  const after = transform(before);
  if (after !== before) {
    writeFileSync(file, after);
    n++;
  }
}
console.log(`yore-rename-pass2: updated ${String(n)} files`);
