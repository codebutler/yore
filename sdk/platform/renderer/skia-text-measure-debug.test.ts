import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

// The flag intentionally initializes once per host. Use separate processes so
// scene tests cannot initialize this module before the storage fixture does.
for (const mode of ["enabled", "disabled", "unbound"]) {
  test(`text-measure diagnostics with ${mode} host storage`, () => {
    const source = `
      import {strict as assert} from "node:assert";
      import {bindStorageHost} from ${JSON.stringify(new URL("../storage-host.ts", import.meta.url).pathname)};
      import {beginTextMeasureFrame,textMeasureLayout,textMeasureStats,textMeasureTrace} from ${JSON.stringify(new URL("./skia-text-measure-debug.ts", import.meta.url).pathname)};
      const mode=${JSON.stringify(mode)}, keys=[], logs=[];
      const storage={get(key){keys.push(key);return mode==="enabled"?"1":"0";},set(){},delete(){},clear(){},entries(){return [];}};
      const unbind=mode==="unbound"?()=>{}:bindStorageHost({local:storage,session:storage,onLocalChange(){return ()=>{};}});
      console.debug=(...args)=>{logs.push(args);};
      const failure=new Error("shape failed");let called=0;
      beginTextMeasureFrame();
      textMeasureLayout(()=>{called++;},3,100);
      assert.throws(()=>textMeasureLayout(()=>{throw failure;},3,100),(error)=>error===failure);
      assert.equal(called,1);
      const first=textMeasureStats();
      assert.equal(first.frame,mode==="enabled"?1:0);
      assert.equal(first.totalLayouts,mode==="enabled"?2:0);
      assert.equal(first.worstFrameLayouts,mode==="enabled"?2:0);
      beginTextMeasureFrame();
      assert.equal(textMeasureStats().frame,mode==="enabled"?2:0);
      textMeasureTrace("probe",{width:100});
      if(mode==="enabled") assert.deepEqual(logs.at(-1),["[skia-textMeasure]",{event:"probe",frame:2,width:100}]);
      else assert.deepEqual(logs,[]);
      assert.deepEqual(keys,mode==="unbound"?[]:["yore.skia.textMeasureDebug"]);
      unbind();console.log("ok");
    `;
    const result = spawnSync(process.execPath, ["--eval", source], {
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("ok\n");
    expect(result.stderr).toBe("");
  });
}
