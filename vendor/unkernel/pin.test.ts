import { expect, test } from "bun:test";

function read(name: string) {
  return Bun.file(new URL(name, import.meta.url)).text();
}

test("SOURCE.md pins both forks", async () => {
  const source = await read("SOURCE.md");
  expect(source).toMatch(/^UNKERNEL_REF=[0-9a-f]{40}$/m);
  expect(source).toMatch(/^WLAND_REF=[0-9a-f]{40}$/m);
});

test("build.sh uses the pinned refs", async () => {
  const [build, source] = await Promise.all([read("build.sh"), read("SOURCE.md")]);
  for (const pin of ["UNKERNEL_REF", "WLAND_REF"]) {
    const assignment = source.match(new RegExp(`^${pin}=[0-9a-f]{40}$`, "m"));
    expect(assignment).not.toBeNull();
    expect(build.split("\n")).toContain(assignment![0]);
    expect(build).toContain("${" + pin + "}");
  }
  expect(build).not.toContain("pithings/");
});

test("kernel ABI is recorded", async () => {
  expect(await read("SOURCE.md")).toMatch(/^KERNEL_ABI=[0-9]+$/m);
});
