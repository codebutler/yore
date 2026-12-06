import { createWriteStream } from "node:fs";
import { lstat, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

interface DistroImage {
  file: string;
  size: number;
  sha256: string;
}

interface NamedDistroImage extends DistroImage {
  name: string;
}

interface DistroIndex {
  abi: number | null;
  distros: NamedDistroImage[];
}

export interface LatestPointer {
  version: string;
  abi: number;
  image: { url: string; bytes: number; sha256: string };
  packages: string;
}

export function pickDistro(index: DistroIndex, name: string, abi: number): DistroImage {
  if (index.abi !== abi) {
    throw new Error(
      `Release ABI ${String(index.abi)} does not match vendored kernel ABI ${String(abi)}`,
    );
  }
  const distro = index.distros.find((entry) => entry.name === name);
  if (!distro) throw new Error(`Release is missing the ${name} distro`);
  const { file, size, sha256 } = distro;
  return { file, size, sha256 };
}

/**
 * The GitHub repositories whose releases may carry the image: upstream
 * unkernel's, and our fork's, which builds the sid image upstream does not
 * publish (KW_DEBIAN_SUITE=sid in guest/distro/debian/pins.sh).
 */
export const RELEASE_REPOS = ["pithings/unkernel", "codebutler/unkernel"] as const;
export type ReleaseRepo = (typeof RELEASE_REPOS)[number];

export function isReleaseRepo(value: string): value is ReleaseRepo {
  return (RELEASE_REPOS as readonly string[]).includes(value);
}

export function releaseUrl(repo: ReleaseRepo, tag: string): string {
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;
}

export function pointerFor(entry: DistroImage & { abi: number }, base: string): LatestPointer {
  const version = entry.sha256.slice(0, 16);
  const directory = `${base.replace(/\/$/, "")}/${version}`;
  return {
    version,
    abi: entry.abi,
    image: { url: `${directory}/${entry.file}`, bytes: entry.size, sha256: entry.sha256 },
    packages: `${directory}/packages.txt`,
  };
}

async function download(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} returned HTTP ${String(response.status)}`);
  return response;
}

function isNamedDistroImage(value: unknown): value is NamedDistroImage {
  return (
    value !== null &&
    typeof value === "object" &&
    "name" in value &&
    typeof value.name === "string" &&
    "file" in value &&
    typeof value.file === "string" &&
    "size" in value &&
    typeof value.size === "number" &&
    "sha256" in value &&
    typeof value.sha256 === "string"
  );
}

function parseIndex(value: unknown): DistroIndex {
  if (
    value === null ||
    typeof value !== "object" ||
    !("abi" in value) ||
    (value.abi !== null && typeof value.abi !== "number") ||
    !("distros" in value) ||
    !Array.isArray(value.distros) ||
    !value.distros.every(isNamedDistroImage)
  ) {
    throw new Error("Invalid distro index in distros.json");
  }
  return { abi: value.abi, distros: value.distros };
}

async function installedPackages(image: string, statusPath: string): Promise<string> {
  // KWDISTRO uses EROFS's reserved first 1024 bytes for read-ahead hints.
  // The filesystem starts at byte 0, with its superblock at byte 1024.
  const command = [
    "fsck.erofs",
    `--extract=${statusPath}`,
    "--path=/var/lib/dpkg/status",
    "--no-preserve",
    image,
  ];
  const child = Bun.spawn(command, { stdout: "inherit", stderr: "inherit" });
  const exitCode = await child.exited;
  if (exitCode !== 0) throw new Error(`fsck.erofs exited with status ${String(exitCode)}`);
  if (!(await lstat(statusPath)).isFile())
    throw new Error("The extracted dpkg status is not a regular file");
  const status = await Bun.file(statusPath).text();

  const packages: string[] = [];
  for (const record of status.split(/\r?\n\r?\n/)) {
    if (!/^Status: \S+ \S+ installed$/m.test(record)) continue;
    const name = /^Package: (\S+)$/m.exec(record)?.[1];
    const version = /^Version: (\S+)$/m.exec(record)?.[1];
    if (!name || !version) throw new Error("Installed dpkg record is missing Package or Version");
    packages.push(`${name} ${version}`);
  }
  if (packages.length === 0) throw new Error("No installed packages found in dpkg status");
  return packages.sort().join("\n") + "\n";
}

async function upload(path: string, key: string, contentType: string): Promise<void> {
  const child = Bun.spawn(
    [
      "rclone",
      "copyto",
      path,
      `r2:pc-packages/linux-debian/${key}`,
      "--metadata",
      "--metadata-set",
      `content-type=${contentType}`,
      "--no-check-dest",
      "--s3-no-check-bucket",
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  const exitCode = await child.exited;
  if (exitCode !== 0)
    throw new Error(`rclone upload of ${key} exited with status ${String(exitCode)}`);
}

async function mirror(repo: ReleaseRepo, tag: string, publish: boolean): Promise<void> {
  const source = await Bun.file(new URL("../../vendor/unkernel/SOURCE.md", import.meta.url)).text();
  const abi = Number(/^KERNEL_ABI=(\d+)$/m.exec(source)?.[1]);
  if (!Number.isSafeInteger(abi))
    throw new Error("Missing or invalid KERNEL_ABI in vendor/unkernel/SOURCE.md");

  const release = releaseUrl(repo, tag);
  const index = parseIndex(await (await download(`${release}/distros.json`)).json());
  const entry = pickDistro(index, "debian", abi);
  if (
    entry.file !== "debian.erofs" ||
    !Number.isSafeInteger(entry.size) ||
    entry.size <= 0 ||
    !/^[a-f0-9]{64}$/.test(entry.sha256)
  ) {
    throw new Error("Invalid Debian image metadata in distros.json");
  }

  const scratch = await mkdtemp(join(tmpdir(), "linux-debian-mirror-"));
  try {
    const image = join(scratch, entry.file);
    const response = await download(`${release}/${entry.file}`);
    if (!response.body) throw new Error("Debian image download has no body");
    await pipeline(response.body, createWriteStream(image));

    const { size } = await stat(image);
    if (size !== entry.size) {
      throw new Error(`Debian image is ${String(size)} bytes, expected ${String(entry.size)}`);
    }
    const hash = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(image).stream()) hash.update(chunk);
    const sha256 = hash.digest("hex");
    if (sha256 !== entry.sha256) {
      throw new Error(`Debian image SHA-256 is ${sha256}, expected ${entry.sha256}`);
    }

    const packages = join(scratch, "packages.txt");
    const packageBytes = await Bun.write(
      packages,
      await installedPackages(image, join(scratch, "status")),
    );
    const pointer = pointerFor({ ...entry, abi }, "/packages/linux-debian");
    const latest = join(scratch, "latest.json");
    const pointerBytes = await Bun.write(latest, JSON.stringify(pointer, null, 2) + "\n");
    console.log(`debian.erofs: ${String(size)} bytes (SHA-256 ${sha256}, ABI ${String(abi)})`);
    console.log(`packages.txt: ${String(packageBytes)} bytes`);
    console.log(`latest.json: ${String(pointerBytes)} bytes\n${JSON.stringify(pointer, null, 2)}`);

    if (publish) {
      await upload(image, `${pointer.version}/debian.erofs`, "application/octet-stream");
      await upload(packages, `${pointer.version}/packages.txt`, "text/plain; charset=utf-8");
      await upload(latest, "latest.json", "application/json");
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      tag: { type: "string" },
      repo: { type: "string", default: "pithings/unkernel" },
      publish: { type: "boolean", default: false },
    },
  });
  if (!values.tag?.trim() || values.tag === "." || values.tag === "..") {
    throw new Error(
      "Usage: bun scripts/linux/mirror-unkernel-distro.ts --tag <release-tag> [--repo <owner/name>] [--publish]",
    );
  }
  if (!isReleaseRepo(values.repo)) {
    throw new Error(`--repo must be one of ${RELEASE_REPOS.join(", ")}`);
  }
  await mirror(values.repo, values.tag, values.publish);
}
