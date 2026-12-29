import { expect, test } from "bun:test";
import { parseServerAddress, serverLabel, writeServerAddress } from "./file-servers.ts";

const written = (typed: string) => {
  const address = parseServerAddress(typed);
  return address && [writeServerAddress(address), address.user, serverLabel(address)];
};

test("a server's address is known in the ways it is written", () => {
  expect(written("nas")).toEqual(["smb://nas", "", "nas"]);
  expect(written("\\\\NAS\\Photos 2024\\")).toEqual([
    "smb://nas/Photos%202024",
    "",
    "Photos 2024 on nas",
  ]);
  expect(written("smb://ada:secret@nas.local:1445/a/b")).toEqual([
    "smb://nas.local:1445/a/b",
    "ada",
    "b on nas.local",
  ]);
  expect(written("smb://[fe80::1]/x")?.[0]).toBe("smb://[fe80::1]/x");
  expect(written("https://cloud.example/dav/files/ada/")?.[0]).toBe(
    "davs://cloud.example/dav/files/ada",
  );
  expect(written("ssh://ada@nas/home/ada")?.slice(0, 2)).toEqual(["sftp://nas/home/ada", "ada"]);
  for (const wrong of ["", "ftp://nas", "smb://", "smb://nas/a/../b", "smb://nas:99999", "a b"])
    expect(parseServerAddress(wrong)).toBeNull();
});
