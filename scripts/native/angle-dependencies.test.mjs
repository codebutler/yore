import { expect, test } from "bun:test";
import pin from "../../vendor/angle/manifest.json";
import {
  absoluteCache,
  digest,
  verifyAngleArtifacts,
  prepareAngleCheckout,
} from "./build-angle-dependencies.mjs";

async function fixture(run) {
  const result = Bun.spawnSync(["mktemp", "-d"]);
  if (!result.success) throw new Error(result.stderr.toString());
  const cache = result.stdout.toString().trim();
  const failures = [];
  try {
    const directory = `${cache}/angle/out/YoreMetal`;
    const libraries = {};
    for (const name of ["libEGL.dylib", "libGLESv2.dylib"]) {
      const bytes = `test artifact ${name}`;
      await Bun.write(`${directory}/${name}`, bytes);
      libraries[name] = digest(bytes);
    }
    const manifest = {
      schema: 1,
      sourceCommit: pin.commit,
      pinSha256: digest(JSON.stringify(pin)),
      argsSha256: pin.argsSha256,
      libraries,
    };
    const save = () => Bun.write(`${cache}/verified-manifest.json`, JSON.stringify(manifest));
    await save();
    await run({ cache, directory, manifest, save });
  } catch (error) {
    failures.push(error);
  }
  const remove = Bun.spawnSync(["rm", "-rf", cache]);
  if (!remove.success) failures.push(new Error(remove.stderr.toString()));
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "ANGLE artifact fixture cleanup failed");
}

test("ANGLE artifact verification is offline and rejects either changed library", async () => {
  await fixture(async ({ cache, directory }) => {
    expect(await verifyAngleArtifacts(cache)).toBe(directory);
    for (const name of ["libEGL.dylib", "libGLESv2.dylib"]) {
      const original = await Bun.file(`${directory}/${name}`).arrayBuffer();
      await Bun.write(`${directory}/${name}`, "corrupt");
      await expect(verifyAngleArtifacts(cache)).rejects.toThrow(`Changed ANGLE artifact: ${name}`);
      await Bun.write(`${directory}/${name}`, original);
    }
    expect(await verifyAngleArtifacts(cache)).toBe(directory);
  });
});

test("ANGLE refuses stale source, flags, dependency pins and incomplete publication", async () => {
  await fixture(async ({ cache, manifest, save }) => {
    for (const key of ["sourceCommit", "pinSha256", "argsSha256"]) {
      const original = manifest[key];
      manifest[key] = "0".repeat(original.length);
      await save();
      await expect(verifyAngleArtifacts(cache)).rejects.toThrow("provenance");
      manifest[key] = original;
    }
    delete manifest.libraries["libGLESv2.dylib"];
    await save();
    await expect(verifyAngleArtifacts(cache)).rejects.toThrow("Missing ANGLE artifact");
    await Bun.write(`${cache}/verified-manifest.json`, "null");
    await expect(verifyAngleArtifacts(cache)).rejects.toThrow("provenance");
  });
});

test("ANGLE build inputs reject repository caches and unpinned GN flags", async () => {
  for (const path of ["/", "///", "relative", "/tmp/../cache", "/tmp/./cache", "/tmp/a\0b"])
    expect(() => absoluteCache(path)).toThrow();
  const repository = decodeURIComponent(new URL("../../", import.meta.url).pathname);
  expect(() => absoluteCache(`${repository}native-cache`)).toThrow("outside the repository");
  expect(absoluteCache("/private/tmp/Yore Native/angle/")).toBe("/private/tmp/Yore Native/angle");
  expect(
    digest(await Bun.file(new URL("../../vendor/angle/native.gn", import.meta.url)).text()),
  ).toBe(pin.argsSha256);
});

test("ANGLE source acquisition stays offline unless requested and never resets changed sources", async () => {
  await fixture(async ({ cache }) => {
    const run = (...args) => {
      const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
      if (!result.success) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    const upstream = `${cache}/fixture-upstream`;
    run("git", "init", upstream);
    await Bun.write(`${upstream}/source`, "original");
    run("git", "-C", upstream, "add", "source");
    run(
      "git",
      "-C",
      upstream,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-m",
      "fixture",
    );
    const commit = run("git", "-C", upstream, "rev-parse", "HEAD");
    const checkout = `${cache}/checkout`;
    await expect(prepareAngleCheckout(checkout, upstream, commit, false)).rejects.toThrow(
      "Offline",
    );
    await prepareAngleCheckout(checkout, upstream, commit, true);
    // The source URL is deliberately invalid: offline verification must not fetch.
    await prepareAngleCheckout(checkout, "invalid://offline", commit, false);
    await expect(prepareAngleCheckout(checkout, upstream, "0".repeat(40), true)).rejects.toThrow(
      "clean",
    );
    expect(run("git", "-C", checkout, "rev-parse", "HEAD")).toBe(commit);
    await Bun.write(`${checkout}/source`, "user modification");
    await expect(prepareAngleCheckout(checkout, upstream, commit, true)).rejects.toThrow("clean");
    expect(await Bun.file(`${checkout}/source`).text()).toBe("user modification");
    const interrupted = `${cache}/interrupted`;
    await Bun.write(`${interrupted}/keep`, "user data");
    await expect(prepareAngleCheckout(interrupted, upstream, commit, true)).rejects.toThrow();
    expect(await Bun.file(`${interrupted}/keep`).text()).toBe("user data");
  });
});
