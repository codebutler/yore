// Unit tests for DCE/RPC srvsvc ([MS-SRVS]) and RAP \PIPE\LANMAN ([MS-RAP]).

import { describe, expect, test } from "bun:test";
import {
  buildNetrShareEnumRequest,
  buildRapNetShareEnumRequest,
  buildSrvsvcBind,
  DCERPC_PTYPE,
  handleRapRequest,
  handleSrvsvcPdu,
  parseNetrShareEnumResponse,
  parseRapNetShareEnumResponse,
  STYPE,
} from "./rpc.ts";
import { SV_TYPE } from "./netbios.ts";

describe("DCE/RPC srvsvc ([MS-SRVS])", () => {
  test("Bind -> BindAck and NetrShareEnum level 1 round-trip with serverUnc routing", () => {
    const sharesByServer: Record<string, Array<{ name: string; type: number; remark: string }>> = {
      "\\\\YORE": [
        { name: "Shared", type: STYPE.DISKTREE, remark: "Yore shared folder" },
        { name: "IPC$", type: STYPE.IPC_SPECIAL, remark: "IPC Service" },
      ],
      "\\\\ALICE": [{ name: "Docs", type: STYPE.DISKTREE, remark: "Alice peer share" }],
    };

    const ctx = {
      defaultServerName: "YORE",
      sharesForServer: (unc: string | null) =>
        sharesByServer[(unc ?? "\\\\YORE").toUpperCase()] ?? [],
      serverInfoFor: () => ({
        name: "YORE",
        majorVersion: 5,
        minorVersion: 1,
        serverType: SV_TYPE.SERVER | SV_TYPE.NT,
        comment: "Yore Desktop",
      }),
    };

    const bindAck = handleSrvsvcPdu(buildSrvsvcBind(7), ctx);
    if (!bindAck) throw new Error("expected bindAck");
    expect(bindAck[2]).toBe(DCERPC_PTYPE.BIND_ACK);

    const respYore = handleSrvsvcPdu(buildNetrShareEnumRequest("\\\\YORE", 8), ctx);
    if (!respYore) throw new Error("expected respYore");
    const parsedYore = parseNetrShareEnumResponse(respYore);
    expect(parsedYore).toEqual(sharesByServer["\\\\YORE"] ?? []);

    const respAlice = handleSrvsvcPdu(buildNetrShareEnumRequest("\\\\ALICE", 9), ctx);
    if (!respAlice) throw new Error("expected respAlice");
    expect(parseNetrShareEnumResponse(respAlice)).toEqual(sharesByServer["\\\\ALICE"] ?? []);
  });
});

describe("RAP \\PIPE\\LANMAN ([MS-RAP])", () => {
  test("NetShareEnum level 1 round-trip skips >12-char names per [MS-RAP] §2.5.6.3.2", () => {
    const req = buildRapNetShareEnumRequest(4096);
    const resp = handleRapRequest(req, {
      shares: [
        { name: "Shared", type: STYPE.DISKTREE, remark: "Drop box" },
        { name: "TooLongShareName123", type: STYPE.DISKTREE, remark: "Skipped" },
        { name: "IPC$", type: STYPE.IPC, remark: "IPC" },
      ],
      servers: [],
    });
    if (!resp) throw new Error("expected RAP response");
    const parsed = parseRapNetShareEnumResponse(resp.params, resp.data);
    expect(parsed).toEqual([
      { name: "Shared", type: STYPE.DISKTREE, remark: "Drop box" },
      { name: "IPC$", type: STYPE.IPC, remark: "IPC" },
    ]);
  });
});
