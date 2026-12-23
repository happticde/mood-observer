import { deviceKeys, digest, hex, matchKey, privateJwk, sign, unhex, verifyEnrollment } from "./identity.js";
import type { ActiveIdentity, Identity } from "./identity.js";
import type { Hpke } from "./revision.js";

export type Enrollment = Identity["enrollment"];
export type Applicant = Omit<ActiveIdentity, "commitment"> & { request: string[] };
export type Exchange = {
  request: string[]; offer: string[]; expected: string; answer?: string[]; approval?: string[];
  configuration?: string[]; fullRequest?: string[]; fullGrant?: string[];
};

const utf8 = new TextEncoder();
const { subtle } = crypto;
const receiving = { name: "ECDH", namedCurve: "P-256" };
const roles = ["service", "record", "approval"];
const profile = ["mood-observer", "1"];
const isHex = (value: string, length: number) => typeof value === "string" && value.length === length &&
  !/[^0-9a-f]/.test(value);
const strings = (row: string[]) => Array.isArray(row) && row.every(field => typeof field === "string");
export const encode = (fields: string[]) => utf8.encode(JSON.stringify(fields));
export const hash = (fields: string[]) => digest(encode(fields));
export const nonce = (length = 32) => hex(crypto.getRandomValues(new Uint8Array(length)));
export const same = (left: string[], right: string[]) => strings(left) && strings(right) &&
  left.length === right.length && left.every((value, i) => value === right[i]);
export const prefix = (request: string[], purpose: string) => [...profile, purpose, ...request.slice(3, 9)];

export function check(valid: boolean): asserts valid {
  if (!valid) throw Error("Invalid pairing");
}

// Expiry applies to a new approval. Committed evidence remains verifiable on a later restart.
export function unexpired(request: string[]) {
  const remaining = Number(request[9]) - Date.now();
  check(/^\d{13}$/.test(request[9]) && remaining > 0 && remaining <= 900000);
}

export async function signed(key: CryptoKey, body: string[]) {
  return [...body, await sign(key, encode(body))];
}

export async function verifies(point: string, body: string[], signature: string) {
  check(isHex(signature, 128));
  const key = await subtle.importKey("raw", unhex(point), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, unhex(signature), encode(body));
}

async function checkSignature(point: string, fields: string[], body: string[], saved?: string[]) {
  check(same(fields.slice(0, -1), body) && (!saved || same(saved, fields)) &&
    await verifies(point, body, fields[body.length]));
}

async function checkPoint(point: string, root: string[], request: string[]) {
  check(/^04[a-f0-9]{128}$/.test(point) && !root.includes(point) && !request.includes(point));
  await subtle.importKey("raw", unhex(point), receiving, false, []);
}

export async function newApplicant(enrollment: Enrollment) {
  const { root } = enrollment;
  await verifyEnrollment(enrollment);
  const keys = await deviceKeys();
  const body = [...profile, "pair-request", ...root.slice(3, 7), await hash(root), nonce(16),
    String(Date.now() + 600000), ...keys.map(key => key.point), nonce()];
  const proofs = await Promise.all(roles.map((role, i) => sign(keys[i].privateKey, encode([...body, role]))));
  const [serviceKey, recordKey, approvalKey, recipientKey] = keys.map(key => hex(key.scalar));
  for (const key of keys) key.scalar.fill(0);
  const identity: Applicant = { enrollment, request: [...body, ...proofs], serviceKey, recordKey, recipientKey };
  return { identity, approvalKey };
}

export async function verifyRequest(root: string[], request: string[]) {
  check(strings(request) && request.length === 18 &&
    same(request.slice(0, 8), [...profile, "pair-request", ...root.slice(3, 7), await hash(root)]) &&
    isHex(request[8], 32) && request[8] !== root[7] && /^\d{13}$/.test(request[9]) && isHex(request[14], 64));
  const points = request.slice(10, 14);
  check(new Set(points).size === 4 && points.every(point => /^04[a-f0-9]{128}$/.test(point) && !root.includes(point)));
  await subtle.importKey("raw", unhex(points[3]), receiving, false, []);
  for (const [i, role] of roles.entries())
    check(await verifies(points[i], [...request.slice(0, 15), role], request[15 + i]));
}

export async function verifyApplicant(identity: Applicant) {
  const { enrollment, request, serviceKey, recordKey, recipientKey } = identity;
  check(Object.keys(identity).length === 5);
  await verifyEnrollment(enrollment);
  await verifyRequest(enrollment.root, request);
  await matchKey(serviceKey, request[10]);
  await matchKey(recordKey, request[11]);
  await matchKey(recipientKey, request[13], receiving);
}

// The display value is independently reproducible. Answering also requires the recipient key.
const info = encode([...profile, "pair-challenge"]);
const response = (bytes: Uint8Array, offer: string[]) => hash([...profile, "answer", hex(bytes), ...offer]);
export const comparison = (offer: string[]) => hash([...profile, "comparison", ...offer]);

export async function createOffer(hpke: Hpke, request: string[], configHash: string, writer: CryptoKey) {
  check(isHex(configHash, 64));
  const body = [...prefix(request, "pair-offer"), await hash(request), configHash];
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  try {
    const { enc, wrapped } = await hpke.seal(unhex(request[13]), challenge, encode(body), info);
    check(enc.length === 65 && wrapped.length === 48);
    const offer = await signed(writer, [...body, hex(enc), hex(wrapped)]);
    return { offer, expected: await response(challenge, offer) };
  } finally {
    challenge.fill(0);
  }
}

async function verifyOffer(root: string[], request: string[], offer: string[]) {
  check(strings(offer) && offer.length === 14 && isHex(offer[10], 64) && isHex(offer[12], 96));
  await checkPoint(offer[11], root, request);
  await checkSignature(root[9], offer, [...prefix(request, "pair-offer"), await hash(request), ...offer.slice(10, 13)]);
}

export async function inspectOffer(hpke: Hpke, identity: Applicant, offer: string[]) {
  const { enrollment, request, recipientKey } = identity;
  await verifyApplicant(identity);
  await verifyOffer(enrollment.root, request, offer);
  const scalar = unhex(recipientKey);
  const receiver = await hpke.receiver(privateJwk(scalar, request[13])).finally(() => scalar.fill(0));
  check(hex(receiver.point) === request[13]);
  const raw = new Uint8Array(await receiver.open(unhex(offer[11]), unhex(offer[12]), encode(offer.slice(0, 11)), info));
  try {
    check(raw.length === 32);
    return await response(raw, offer);
  } finally {
    raw.fill(0);
  }
}

export async function answerBody(request: string[], offer: string[], expected: string) {
  check(isHex(expected, 64) && offer[9] === await hash(request));
  return [...prefix(request, "pair-answer"), offer[9], await hash(offer), expected, offer[10]];
}

export async function approvalBody(request: string[], offer: string[], expected: string, answer: string[]) {
  const body = await answerBody(request, offer, expected);
  await checkSignature(request[10], answer, body);
  return [...prefix(request, "pair-approve"), ...body.slice(9, 12), answer[13], offer[10]];
}

// Other browsers can verify the signed comparison transcript without the
// one-time offer or its secret. The two pairing screens also check their saved exchange.
export async function verifyGrant(root: string[], rows: string[][], saved?: Exchange) {
  check(Array.isArray(rows) && rows.every(strings));
  const request = rows[0];
  await verifyRequest(root, request);
  if (saved) {
    check(same(request, saved.request));
    await verifyOffer(root, request, saved.offer);
  }
  const head = (purpose: string) => prefix(request, purpose);
  let index = 1;
  const take = (...purposes: string[]) => purposes.includes(rows[index]?.[2]) ? rows[index++] : undefined;
  const approval = take("pair-approve");
  const configuration = take("pair-config");
  const fullRequest = take("pair-full-request");
  const fullGrant = take("pair-peer-full", "pair-recover-full");
  const copies = rows.slice(index);
  if (approval) {
    if (saved) {
      check(!!saved.answer);
      await checkSignature(root[10], approval,
        await approvalBody(request, saved.offer, saved.expected, saved.answer), saved.approval);
    } else {
      check(approval.length === 15 && approval[9] === await hash(request) &&
        isHex(approval[10], 64) && isHex(approval[11], 64) && isHex(approval[13], 64));
      const answer = [...head("pair-answer"), ...approval.slice(9, 12), approval[13]];
      check(await verifies(request[10], answer, approval[12]) && await verifies(root[10], approval.slice(0, -1), approval[14]) &&
        same(approval.slice(0, 9), head("pair-approve")));
    }
  }
  const limited = approval && await hash(approval);
  if (configuration) {
    const sealed = configuration.slice(10, 14);
    check(!!limited && isHex(sealed[1], 96) && isHex(sealed[2], 24) && sealed[3]?.length >= 34 &&
      sealed[3].length <= 32768 && sealed[3].length % 2 === 0 && !/[^a-f0-9]/.test(sealed[3]) &&
      await hash(sealed) === approval?.[13]);
    await checkPoint(sealed[0], root, request);
    await checkSignature(root[9], configuration, [...head("pair-config"), limited, ...sealed], saved?.configuration);
  }
  if (fullRequest) {
    check(!!limited && (!saved || !!configuration) && isHex(fullRequest[10], 64));
    await checkSignature(request[12], fullRequest, [...head("pair-full-request"), limited, fullRequest[10]],
      saved?.fullRequest);
  }
  if (fullGrant) {
    check(!!limited && !!fullRequest);
    const authority = fullGrant[2] === "pair-peer-full" ? root[10] : root[12];
    await checkSignature(authority, fullGrant, [...head(fullGrant[2]), limited, await hash(fullRequest)], saved?.fullGrant);
  }
  if (!saved) check(!!approval && !configuration && !copies.length && !!fullRequest === !!fullGrant);
  return { approval, configuration, fullRequest, fullGrant, copies };
}

export async function verifyChain(root: string[], saved: Exchange, rows: string[][]) {
  const { request } = saved;
  const { approval, configuration, fullRequest, fullGrant, copies } = await verifyGrant(root, rows, saved);
  const limited = approval && await hash(approval);
  // An upgrade leaves existing limited copies intact. Only recovery grants allow recovery signatures.
  const full = fullGrant && await hash(fullGrant);
  const seen = new Set<string>();
  for (const copy of copies) {
    const [grant, receipt, recipient, enc, wrapped, signature] = copy.slice(9);
    check(!!configuration && copy.length === 15 && same(copy.slice(0, 9), prefix(request, "pair-copy")) &&
      (grant === limited || grant === full) && isHex(receipt, 64) && recipient === request[13] &&
      isHex(wrapped, 96) && !seen.has(grant + receipt));
    await checkPoint(enc, root, request);
    const body = copy.slice(0, -1);
    check(await verifies(root[9], body, signature) || (grant === full && fullGrant?.[2] === "pair-recover-full" &&
      await verifies(root[12], body, signature)));
    seen.add(grant + receipt);
  }
  return { approval, configuration, fullRequest, fullGrant, copies };
}
