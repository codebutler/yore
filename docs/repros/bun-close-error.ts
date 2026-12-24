// Whether a program hears that closing a file failed. Some file systems (NFS,
// FUSE) say only then that the bytes did not arrive. No such file system is
// needed: strace makes every close of one file fail. On Linux:
//
//   touch /tmp/refused
//   strace -f -qq -o /dev/null -P /tmp/refused -e trace=close \
//     -e inject=close:error=EIO bun docs/repros/bun-close-error.ts
//
// Node 26.15.1 says EIO four times. Bun 1.4.5 says "no error" four times, though
// strace's own output (`-o`) shows that all four closes got the error.
import { close, closeSync, openSync, writeSync } from "node:fs";
import { open, writeFile } from "node:fs/promises";

const FILE = "/tmp/refused";
const said = async (what: string, work: () => unknown) => {
  try {
    await work();
    console.log(`${what}: no error`);
  } catch (error) {
    console.log(`${what}: ${String((error as { code?: unknown }).code)}`);
  }
};
const opened = () => {
  const file = openSync(FILE, "w");
  writeSync(file, "hello");
  return file;
};

await said("closeSync", () => {
  closeSync(opened());
});
await said(
  "close",
  () =>
    new Promise<void>((resolve, reject) => {
      close(opened(), (error) => {
        if (error) reject(error);
        else resolve();
      });
    }),
);
await said("FileHandle.close", async () => {
  const file = await open(FILE, "w");
  await file.write("hello");
  await file.close();
});
await said("writeFile", () => writeFile(FILE, "hello"));
