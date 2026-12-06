import { describe, expect, test } from "bun:test";
import { applyInstallerState, mountRequest, type InstallerStore } from "./launch-setup.ts";

function recordingStore(): InstallerStore & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    setRegValue: (k, n, t, d) => calls.push(`reg ${k}\\${n} ${String(t)} ${JSON.stringify(d)}`),
    setIniValue: (f, s, k, v) => calls.push(`ini ${f} [${s}] ${k}=${String(v)}`),
    importStore: (store) => calls.push(`store ${Object.keys(store).join(",")}`),
  };
}

describe("applyInstallerState", () => {
  test("imports the store, then registry values, then INI values", () => {
    const store = recordingStore();
    applyInstallerState(store, {
      registryStore: { "reg:hkcu\\software\\x": "{}" },
      registry: [{ keyPath: "HKCU\\Software\\X", valueName: "Flag", type: 4, data: 0 }],
      ini: [{ fileName: "win.ini", section: "intl", key: "iCDateCount", value: -1 }],
    });
    expect(store.calls).toEqual([
      "store reg:hkcu\\software\\x",
      "reg HKCU\\Software\\X\\Flag 4 0",
      "ini win.ini [intl] iCDateCount=-1",
    ]);
  });

  test("a launch with no installer state writes nothing", () => {
    const store = recordingStore();
    applyInstallerState(store, {});
    expect(store.calls).toEqual([]);
  });
});

describe("mountRequest", () => {
  const bytes = new Uint8Array([1, 2, 3]);

  test("hands each mount's sibling bytes to loadFiles under its rel path", () => {
    const req = mountRequest(
      {
        mounts: [
          {
            rel: "CP_SCN01.JPG",
            guestPaths: [
              "c:\\CP_SCN01.JPG",
              "c:\\program files\\plus!\\themes\\corbis\\CP_SCN01.JPG",
            ],
            decodeImage: true,
          },
        ],
      },
      [{ relPath: "cp_scn01.jpg", bytes }],
    );
    expect(req?.items).toEqual([
      {
        url: "CP_SCN01.JPG",
        vfsPaths: ["c:\\CP_SCN01.JPG", "c:\\program files\\plus!\\themes\\corbis\\CP_SCN01.JPG"],
        decodeImage: true,
      },
    ]);
    expect(req?.retained.get("CP_SCN01.JPG")).toBe(bytes);
  });

  test("a mount whose file was not imported is left out", () => {
    expect(
      mountRequest(
        { mounts: [{ rel: "big.dat", guestPaths: ["c:\\big.dat", "c:\\d\\big.dat"] }] },
        [],
      ),
    ).toBeNull();
  });
});
