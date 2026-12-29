// A program's file, picked in the host's Open panel.
import { afterEach, expect, spyOn, test } from "bun:test";
import { bindFilePanelHost, type FilePanelRequest } from "../../../platform/file-panels.ts";
import * as files from "../../files.ts";
import { panelFileHost } from "./panel-file-host.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function panel(answer: string[] | null) {
  const asked: FilePanelRequest[] = [];
  cleanups.push(
    bindFilePanelHost({
      embeddable: false,
      pick(request) {
        asked.push(request);
        return Promise.resolve(answer);
      },
      trash: () => Promise.reject(new Error("not asked")),
    }),
  );
  return asked;
}

test("a picked file arrives with its name, kind and bytes", async () => {
  const asked = panel(["/home/me/Pictures/cat.png"]);
  const folder = spyOn(files, "folder").mockReturnValue("/home/me/Documents");
  const read = spyOn(files, "readBlob").mockResolvedValue(
    new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
  );
  cleanups.push(() => {
    folder.mockRestore();
    read.mockRestore();
  });
  const picked = Promise.withResolvers<File>();
  panelFileHost.pickLocalFile("image/*,.webp", picked.resolve);
  const file = await picked.promise;
  expect([file.name, file.type]).toEqual(["cat.png", "image/png"]);
  expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3]);
  expect(read).toHaveBeenCalledWith("/home/me/Pictures/cat.png");
  expect(asked).toMatchObject([{ mode: "file", types: ["image/*", ".webp"] }]);
});

test("a cancelled panel gives nothing", async () => {
  const asked = panel(null);
  const folder = spyOn(files, "folder").mockReturnValue("/");
  cleanups.push(() => {
    folder.mockRestore();
  });
  let given = false;
  panelFileHost.pickLocalFile("image/*", () => {
    given = true;
  });
  await Bun.sleep(10);
  expect([asked.length, given]).toEqual([1, false]);
});
