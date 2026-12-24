// Unit tests for SPNEGO ([RFC4178] / [MS-SPNG]) and NTLMSSP ([MS-NLMP]).

import { describe, expect, test } from "bun:test";
import {
  AV_ID,
  buildNtlmAuthenticate,
  buildNtlmChallenge,
  buildNtlmNegotiate,
  encodeSpnegoNegTokenInit,
  encodeSpnegoNegTokenResp,
  encodeSpnegoServerInit,
  NTLM_FLAG,
  OID_NTLMSSP,
  parseNtlmMessage,
  SPNEGO_STATE,
  unwrapSpnegoOrRawNtlm,
} from "./ntlm.ts";
import { decodeUtf16Le } from "./types.ts";

describe("SPNEGO + NTLMSSP handshake codec", () => {
  test("a length of four gigabytes is not read as a step back", () => {
    const token = Uint8Array.from([0x60, 6, 1, 0x84, 0xff, 0xff, 0xff, 0xfa]);
    expect(unwrapSpnegoOrRawNtlm(token).ntlm).toBeNull();
  });

  test("full Type 1 -> Type 2 -> Type 3 round-trip inside SPNEGO wrapper", () => {
    // Server init hint (SMB2 NEGOTIATE SecurityBuffer)
    const serverInit = encodeSpnegoServerInit();
    expect(serverInit[0]).toBe(0x60);

    // Client Type 1 wrapped in SPNEGO NegTokenInit
    const type1 = buildNtlmNegotiate();
    const spnegoInit = encodeSpnegoNegTokenInit(type1);
    const unwrapped1 = unwrapSpnegoOrRawNtlm(spnegoInit);
    expect(unwrapped1.wrappedInSpnego).toBe(true);
    if (!unwrapped1.ntlm) throw new Error("expected ntlm type 1");
    const parsed1 = parseNtlmMessage(unwrapped1.ntlm);
    expect(parsed1?.type).toBe(1);

    // Server Type 2 wrapped in SPNEGO NegTokenResp (accept-incomplete)
    const challenge = buildNtlmChallenge({
      serverName: "YORE-PC",
      domainName: "WORKGROUP",
      serverChallenge: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
      clientFlags: parsed1?.type === 1 ? parsed1.flags : 0,
      timestamp: 133000000000000000n,
    });
    const spnegoResp = encodeSpnegoNegTokenResp({
      negState: SPNEGO_STATE.ACCEPT_INCOMPLETE,
      supportedMech: OID_NTLMSSP,
      responseToken: challenge,
    });
    const unwrapped2 = unwrapSpnegoOrRawNtlm(spnegoResp);
    expect(unwrapped2.wrappedInSpnego).toBe(true);
    expect(unwrapped2.negState).toBe(SPNEGO_STATE.ACCEPT_INCOMPLETE);
    if (!unwrapped2.ntlm) throw new Error("expected ntlm type 2");
    const parsed2 = parseNtlmMessage(unwrapped2.ntlm);
    expect(parsed2?.type).toBe(2);
    if (parsed2?.type !== 2) throw new Error("expected type 2");
    expect(parsed2.targetName).toBe("YORE-PC");
    expect([...parsed2.serverChallenge]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const nbName = parsed2.targetInfo.find((p) => p.id === AV_ID.NB_COMPUTER_NAME);
    expect(nbName ? decodeUtf16Le(nbName.value) : null).toBe("YORE-PC");

    // Client Type 3 (authenticated user) wrapped in SPNEGO NegTokenResp
    const { message: type3, exportedSessionKey } = buildNtlmAuthenticate({
      challenge: parsed2,
      user: "alice",
      password: "secret",
      domain: "WORKGROUP",
      workstation: "CLIENT",
      clientChallenge: Uint8Array.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x11, 0x22]),
      randomSessionKey: new Uint8Array(16).fill(0x42),
      time: 133000000000000000n,
    });
    expect(exportedSessionKey.length).toBe(16);
    const spnegoAuth = encodeSpnegoNegTokenResp({ responseToken: type3 });
    const unwrapped3 = unwrapSpnegoOrRawNtlm(spnegoAuth);
    if (!unwrapped3.ntlm) throw new Error("expected ntlm type 3");
    const parsed3 = parseNtlmMessage(unwrapped3.ntlm);
    expect(parsed3?.type).toBe(3);
    if (parsed3?.type !== 3) throw new Error("expected type 3");
    expect(parsed3.user).toBe("alice");
    expect(parsed3.domain).toBe("WORKGROUP");
    expect(parsed3.workstation).toBe("CLIENT");
    expect(parsed3.isAnonymous).toBe(false);
    expect(parsed3.ntResponse.length).toBeGreaterThan(16);
    expect(parsed3.lmResponse.length).toBe(24);
  });

  test("anonymous / guest Type 3 sets ANONYMOUS flag and empty NT response", () => {
    const challenge = buildNtlmChallenge({
      serverName: "YORE",
      domainName: "WORKGROUP",
      serverChallenge: new Uint8Array(8).fill(7),
      clientFlags: NTLM_FLAG.NEGOTIATE_UNICODE | NTLM_FLAG.NEGOTIATE_NTLM,
      timestamp: 0n,
    });
    const parsed2 = parseNtlmMessage(challenge);
    if (parsed2?.type !== 2) throw new Error("expected type 2");
    const { message: type3 } = buildNtlmAuthenticate({
      challenge: parsed2,
      user: "",
      password: "",
      domain: "",
      workstation: "YORE",
      clientChallenge: new Uint8Array(8),
      randomSessionKey: new Uint8Array(16),
      time: 0n,
    });
    const parsed3 = parseNtlmMessage(type3);
    expect(parsed3?.type).toBe(3);
    if (parsed3?.type !== 3) throw new Error("expected type 3");
    expect(parsed3.isAnonymous).toBe(true);
    expect(parsed3.user).toBe("");
    expect(parsed3.ntResponse.length).toBe(0);
  });

  test("signing and sealing are granted to a client that asks for them, and to no other", () => {
    const wanted = NTLM_FLAG.NEGOTIATE_SIGN | NTLM_FLAG.NEGOTIATE_SEAL;
    const granted = (clientFlags: number): number => {
      const answer = parseNtlmMessage(
        buildNtlmChallenge({
          serverName: "YORE",
          domainName: "WORKGROUP",
          serverChallenge: new Uint8Array(8).fill(7),
          clientFlags,
          timestamp: 0n,
        }),
      );
      return answer?.type === 2 ? answer.flags & wanted : -1;
    };
    expect(granted(NTLM_FLAG.NEGOTIATE_UNICODE | wanted)).toBe(wanted);
    expect(granted(NTLM_FLAG.NEGOTIATE_UNICODE)).toBe(0);
  });

  test("raw (non-SPNEGO) NTLMSSP token unwraps directly", () => {
    const type1 = buildNtlmNegotiate();
    const unwrapped = unwrapSpnegoOrRawNtlm(type1);
    expect(unwrapped.wrappedInSpnego).toBe(false);
    expect(unwrapped.ntlm).toEqual(type1);
  });
});
