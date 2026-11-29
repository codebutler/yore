import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

// Each cache reads its diagnostic flags once. Isolate the host binding and
// exported debug object from renderer tests that share the process.
for (const mode of ["default", "atlas-off", "debug", "both", "unbound", "throws"]) {
  test(`mask cache preferences use ${mode} host storage`, () => {
    const source = `
      import {strict as assert} from "node:assert";
      import init from ${JSON.stringify(new URL("../../../vendor/canvaskit/canvaskit.cjs", import.meta.url).pathname)};
      import {SkiaMasks} from ${JSON.stringify(new URL("./skia-masks.ts", import.meta.url).pathname)};
      import {bindStorageHost} from ${JSON.stringify(new URL("../storage-host.ts", import.meta.url).pathname)};
      const kit=await init({locateFile:name=>${JSON.stringify(new URL("../../../vendor/canvaskit/", import.meta.url).pathname)}+name});
      const mode=${JSON.stringify(mode)}, reads=[];
      let browserReads=0;
      Object.defineProperty(globalThis,"localStorage",{configurable:true,get(){browserReads++;throw new Error("Browser storage unavailable");}});
      const local={get(key){reads.push(key);if(mode==="throws")throw new Error("Host read failed");
        if(key==="yore.skia.iconCacheAtlas")return mode==="atlas-off"||mode==="both"?"0":null;
        if(key==="yore.skia.iconCacheDebug")return mode==="debug"||mode==="both"?"1":null;
        return null;},set(){},delete(){},clear(){},entries(){return [];}};
      const unbind=mode==="unbound"?()=>{}:bindStorageHost({local,session:local,onLocalChange(){return ()=>{};}});
      const masks=new SkiaMasks(kit,async()=>new Uint8Array());
      try {
        assert.equal(masks.cache.atlasEnabled,mode!=="atlas-off"&&mode!=="both");
        const debug=mode==="debug"||mode==="both";
        assert.equal(typeof globalThis.yoreSkiaIconCache?.dump,debug?"function":"undefined");
        if(debug){masks.cache.stats.sourceReads=7;globalThis.yoreSkiaIconCache.reset();assert.equal(masks.cache.stats.sourceReads,0);}
        assert.equal(masks.cache,masks.cache);
        assert.deepEqual(reads,mode==="unbound"?[]:["yore.skia.iconCacheAtlas","yore.skia.iconCacheDebug"]);
        assert.equal(browserReads,0);
      } finally {masks.dispose();unbind();}
      console.log("ok");
    `;
    const result = spawnSync(process.execPath, ["--eval", source], {
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("ok\n");
    expect(result.stderr).toBe("");
  });
}
