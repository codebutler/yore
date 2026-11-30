// A schematic Amsterdam disc for testing the regional loader. These coordinates
// are fixture inputs, independent of the commercial edition and its licensing.
import { buildRegionalDisc } from "./regional.ts";
const output = process.argv[2];
if (!output) throw new Error("Usage: bun scripts/atlas/build-regional-fixture.ts output.iso");
buildRegionalDisc(
  {
    region: "europe",
    year: 2005,
    supplier: "Atlas schematic Amsterdam fixture",
    volumeLabel: "Atlas EUR 2005",
  },
  [
    {
      district: "NL",
      names: ["Damrak"],
      draw: "A",
      points: [
        [4.8928, 52.3733],
        [4.8956, 52.3758],
        [4.8989, 52.3774],
      ],
    },
    {
      district: "NL",
      names: ["Prins Hendrikkade"],
      draw: "S",
      points: [
        [4.8967, 52.3782],
        [4.8989, 52.3774],
        [4.9016, 52.3764],
      ],
    },
    {
      district: "NL",
      names: ["Damstraat"],
      draw: "L",
      points: [
        [4.8928, 52.3733],
        [4.8965, 52.3721],
      ],
    },
  ],
  output,
);
