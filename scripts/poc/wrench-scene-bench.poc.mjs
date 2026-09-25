// Proof of concept for the Coverage track's drawing v2 (C3): what does one
// scene-per-frame host call cost, per encoding, from a worker VM?
//
// Outside every tsconfig and the `bun test` glob. Run: bun scripts/poc/wrench-scene-bench.poc.mjs
//
// Three encodings of the same N primitives, one host call per "frame":
//   maps   — a List of Maps (what `t.list(t.value(...))` emits today) through
//            Host.callJSON: pure-Wren JSON.stringify on the VM side.
//   flat   — a flat List of numbers and short strings through Host.callJSON
//            (still Wren-side JSON.stringify, but no per-primitive Map).
//   text   — a Wren string builder ("L 1 2 3 4 #fff 1\n…") through Host.call:
//            no JSON on either side; the host splits and parses numbers.
// The host side does what runtime.ts would: parse into primitive objects,
// nothing else. Times are per frame, median of the frame loop.

import { createVM } from "../../sdk/wren/index.ts";

const N = Number(process.argv[2] ?? 2000);
const FRAMES = 30;

const med = (xs) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)];

function parseText(s) {
  const out = [];
  for (const line of s.split("\n")) {
    if (!line) continue;
    const p = line.split(" ");
    out.push({
      type: "line",
      from: [+p[1], +p[2]],
      to: [+p[3], +p[4]],
      color: p[5],
      width: +p[6],
    });
  }
  return out;
}

function parseFlat(list) {
  const out = [];
  for (let i = 0; i < list.length; i += 7) {
    out.push({
      type: list[i],
      from: [list[i + 1], list[i + 2]],
      to: [list[i + 3], list[i + 4]],
      color: list[i + 5],
      width: list[i + 6],
    });
  }
  return out;
}

const scripts = {
  maps: `
    var scene = []
    for (i in 0...${N}) {
      scene.add({"type": "line", "from": [i, i], "to": [i + 10, i + 5], "color": "#ffffff", "width": 1})
    }
    Host.callJSON("scene", scene)`,
  flat: `
    var scene = []
    for (i in 0...${N}) {
      scene.add("line")
      scene.add(i)
      scene.add(i)
      scene.add(i + 10)
      scene.add(i + 5)
      scene.add("#ffffff")
      scene.add(1)
    }
    Host.callJSON("scene", scene)`,
  text: `
    var scene = ""
    for (i in 0...${N}) {
      scene = scene + "L %(i) %(i) %(i + 10) %(i + 5) #ffffff 1\\n"
    }
    Host.call("scene", scene)`,
  textList: `
    var parts = []
    for (i in 0...${N}) {
      parts.add("L %(i) %(i) %(i + 10) %(i + 5) #ffffff 1")
    }
    Host.call("scene", parts.join("\\n"))`,
};

for (const thread of ["worker"]) {
  for (const [name, body] of Object.entries(scripts)) {
    let hostMs = 0;
    let count = 0;
    const vm = await createVM({
      thread,
      stdlib: true,
      write: (s) => process.stdout.write(s),
      onError: (e) => console.error(e),
      methods: {
        scene: (payload) => {
          const t = performance.now();
          const prims =
            typeof payload === "string"
              ? payload.startsWith("[")
                ? parseFlat(JSON.parse(payload))
                : parseText(payload)
              : Array.isArray(payload) && typeof payload[0] === "object"
                ? payload
                : parseFlat(payload);
          count = prims.length;
          hostMs += performance.now() - t;
          return "null";
        },
      },
    });
    try {
      const frames = [];
      for (let f = 0; f < FRAMES; f++) {
        const t = performance.now();
        const rc = await vm.interpret(`Fn.new {${body}\n}.call()`);
        if (rc) throw new Error(`${name}: interpret failed (${rc})`);
        frames.push(performance.now() - t);
      }
      console.log(
        `${thread} ${name.padEnd(8)} N=${N} count=${count} frame(median)=${med(frames).toFixed(2)}ms host-parse(avg)=${(hostMs / FRAMES).toFixed(2)}ms`,
      );
    } finally {
      vm.dispose();
    }
  }
}
