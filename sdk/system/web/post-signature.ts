// Identity envelope for every Yore web POST. Fields remain ordinary form
// fields; identity proof travels separately and is never supplied by the page.
import { hexToBytes } from "../../std/hex.ts";
import { verifyBytes } from "../identity/internal/keys.ts";
import { readLocalStorage } from "../../platform/storage.ts";
import { createProof, verifyProof, type SignedProof } from "../proof.ts";

export interface PostSignature {
  pubkey: string;
  screenName: string;
  time: string;
  signature: string;
  proofVersion?: number;
  proof?: SignedProof;
}

export function webPostProofPayload(
  site: string,
  path: string,
  query: Record<string, string>,
  body: Record<string, string>,
  auth: Pick<PostSignature, "pubkey" | "screenName" | "time" | "proofVersion">,
): Record<string, unknown> & { signer: string } {
  return {
    v: 1,
    type: "yore.web.post",
    signer: auth.pubkey.toLowerCase(),
    screenName: auth.screenName,
    time: auth.time,
    ...(auth.proofVersion === 1 ? { proofVersion: 1 } : {}),
    site: site.toLowerCase(),
    path,
    query,
    body,
  };
}

const encoder = new TextEncoder();
export function postDebug(stage: string, detail: unknown): void {
  try {
    if (readLocalStorage("yore.web.postDebug") === "1") console.debug("[web-post]", stage, detail);
  } catch {
    // Browser storage is absent in headless tests.
  }
}

export function postMessage(
  site: string,
  path: string,
  query: Record<string, string>,
  body: Record<string, string>,
  auth: Pick<PostSignature, "pubkey" | "screenName" | "time" | "proofVersion">,
): Uint8Array {
  const sorted = (record: Record<string, string>) =>
    Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: unknown[] = [
    "yore-web-post-v1",
    site.toLowerCase(),
    path,
    sorted(query),
    sorted(body),
    auth.pubkey.toLowerCase(),
    auth.screenName,
    auth.time,
  ];
  if (auth.proofVersion === 1) parts.push(1);
  return encoder.encode(JSON.stringify(parts));
}

export async function signPost(
  site: string,
  path: string,
  query: Record<string, string>,
  body: Record<string, string>,
): Promise<PostSignature> {
  postDebug("sign-start", { site, path, query, fields: Object.keys(body) });
  const { publicIdentity, sign } = await import("../identity.ts");
  const me = await publicIdentity();
  const auth = {
    pubkey: me.pubkey,
    screenName: me.screenName || "Guest",
    time: new Date().toISOString(),
    proofVersion: 1,
  };
  const signed = {
    ...auth,
    signature: await sign(postMessage(site, path, query, body, auth)),
    proof: await createProof(webPostProofPayload(site, path, query, body, auth)),
  };
  postDebug("signed", { site, path, name: signed.screenName, pubkey: signed.pubkey });
  return signed;
}

export async function verifyPost(
  site: string,
  path: string,
  query: Record<string, string>,
  body: Record<string, string>,
  auth: PostSignature | undefined,
): Promise<PostSignature | null> {
  const screenName: unknown = auth?.screenName;
  postDebug("verify-start", { site, path, query, fields: Object.keys(body), auth: !!auth });
  if (
    !auth ||
    !/^[a-f0-9]{64}$/i.test(auth.pubkey) ||
    !/^[a-f0-9]{128}$/i.test(auth.signature) ||
    typeof screenName !== "string" ||
    !screenName.trim() ||
    screenName.length > 80 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(auth.time) ||
    !Number.isFinite(Date.parse(auth.time)) ||
    Math.abs(Date.now() - Date.parse(auth.time)) > 7 * 24 * 60 * 60 * 1000
  ) {
    postDebug("invalid-envelope", { auth: !!auth });
    return null;
  }
  try {
    const okay = await verifyBytes(
      auth.pubkey,
      postMessage(site, path, query, body, auth),
      hexToBytes(auth.signature),
    );
    postDebug("verify-result", { okay, site, path, pubkey: auth.pubkey });
    if (!okay) return null;
    if ((auth.proofVersion === 1) !== !!auth.proof) return null;
    if (auth.proof) {
      const result = await verifyProof(auth.proof);
      if (
        !result.valid ||
        JSON.stringify(result.payload) !==
          JSON.stringify(webPostProofPayload(site, path, query, body, auth))
      )
        return null;
    }
    return auth;
  } catch {
    postDebug("verify-error", { site, path });
    return null;
  }
}
