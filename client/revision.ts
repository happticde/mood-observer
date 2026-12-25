import { digest, enrollWriter, hex, matchKey, privateJwk, sign, unhex, verifyActiveIdentity,
  verifyEnrollment } from "./identity.js";
import type { ActiveIdentity, Identity } from "./identity.js";
import { hash, prefix as pairPrefix, same, verifyApplicant, verifyGrant, verifies } from "./exchange.js";
import type { Applicant } from "./exchange.js";

type Bytes = Uint8Array<ArrayBuffer>;
type Author = ActiveIdentity | Applicant;
type Purpose = "device-copy" | "recovery-copy" | "root-copy";
export type RecoveryDocument = { root: string[]; fingerprint: string; contentKey: string };
export type Revision = { record: string[]; device: string[]; recovery: string[]; recipient?: string[] };
export type DeviceRevision = Pick<Revision, "record" | "device">;
export type PeerRevision = { record: string[]; recipient: string[] };

// Experimental single-shot HPKE base mode. The trusted publisher supplies
// one implementation of P-256 / HKDF-SHA256 / AES-128-GCM for every recipient.
export type Hpke = {
  seal(point: Bytes, raw: Bytes, aad: Bytes, info: Bytes): Promise<{ enc: Bytes; wrapped: Bytes }>;
  receiver(jwk: JsonWebKey): Promise<{
    point: Bytes;
    open(enc: Bytes, wrapped: Bytes, aad: Bytes, info: Bytes): Promise<ArrayBuffer>;
  }>;
};

const { subtle } = crypto;
const utf8 = new TextEncoder();
const encode = (fields: string[] | string[][]) => utf8.encode(JSON.stringify(fields));
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const validId = (id: string) => typeof id === "string" && /^[0-9a-f]{32}$/.test(id);
const cipher = (record: string[]) => ({
  name: "AES-GCM", iv: unhex(record[12]), additionalData: encode(record.slice(0, 12)),
});
const info = (copy: string[]) => encode(copy.slice(0, 3));

function check(valid: boolean): asserts valid {
  if (!valid) throw Error("Invalid encrypted revision");
}

async function checkEphemeral(root: string[], point: string, request?: string[]) {
  check(typeof point === "string" && /^04[0-9a-f]{128}$/.test(point) &&
    !root.includes(point) && !request?.includes(point));
  await subtle.importKey("raw", unhex(point), { name: "ECDH", namedCurve: "P-256" }, false, []);
}

// Historical receipts keep their signed tip. Dispatch separately requires the latest verified one.
async function headers(root: string[], tip?: string, request?: string[]) {
  check(tip === undefined || (typeof tip === "string" && /^[0-9a-f]{64}$/.test(tip)));
  const scope = [...root.slice(3, 7), request?.[8] ?? root[7], tip ?? await hash(root)];
  const prefix = (purpose: string) => ["mood-observer", "1", purpose, ...scope];
  const recipients = { "device-copy": request?.[13] ?? root[11], "root-copy": root[11], "recovery-copy": root[13] };
  return {
    record: (operation: string, attempt: string, grant: string) => [...prefix("revision"), operation, attempt, grant],
    copy: (purpose: Purpose, receipt: string) => [...prefix(purpose), receipt, recipients[purpose]],
    commit: (challenge: string, attempt: string) => [...prefix("commit"), challenge, attempt],
  };
}

const peerWriter = (request: string[]) => subtle.importKey("raw", unhex(request[11]),
  { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);

async function localAuthor(identity: Author) {
  if (!("request" in identity)) return { ...await verifyActiveIdentity(identity), request: undefined };
  await verifyApplicant(identity);
  const { request } = identity;
  return { request, writer: await peerWriter(request), recordKey: await matchKey(identity.recordKey, request[11]),
    serviceKey: await matchKey(identity.serviceKey, request[10]) };
}

// The vault has verified the whole exchange. Bind each attempt to its signed
// grant so a later upgrade cannot widen the rights on a committed write.
export async function grantDigest(root: string[], request?: string[], grant?: string[]) {
  if (!request) {
    check(grant === undefined);
    return "";
  }
  check(!!grant);
  if (grant[2] === "pair-approve") await verifyGrant(root, [request, grant]);
  else {
    check(grant.length === 12 && ["pair-peer-full", "pair-recover-full"].includes(grant[2]) &&
      same(grant.slice(0, 9), pairPrefix(request, grant[2])) &&
      await verifies(root[grant[2] === "pair-peer-full" ? 10 : 12], grant.slice(0, -1), grant[11]));
  }
  return hash(grant);
}

export async function prepareRevision(hpke: Hpke, identity: Author, operation: string,
    intent: string, tip?: string, grant?: string[], parent?: string, rootRemoved = false): Promise<Revision> {
  check(validId(operation) && typeof intent === "string" && intent.length > 0 && intent.length <= 65536 &&
    !/[\ud800-\udfff]/u.test(intent));
  const { recordKey, request } = await localAuthor(identity);
  const { root } = identity.enrollment;
  const header = await headers(root, tip, request);
  const reference = await grantDigest(root, request, grant);
  // The optional second half is the opaque operation this edit replaces.
  // Both halves are authenticated by the record signature and the payload.
  check(parent === undefined || validId(parent) && parent !== operation);
  const record = [...header.record(operation, hex(random(16)) + (parent ?? ""), reference), hex(random(12))];
  const raw = random(32), clear = utf8.encode(intent);
  try {
    check(clear.length <= 65536);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    record.push(hex(new Uint8Array(await subtle.encrypt(cipher(record), key, clear))));
    const body = encode(record);
    const receipt = await digest(body);
    record.push(await sign(recordKey, body));

    async function copy(purpose: Purpose) {
      const fields = header.copy(purpose, receipt);
      const { enc, wrapped } = await hpke.seal(unhex(fields[10]), raw, encode(fields), info(fields));
      check(enc.length === 65 && wrapped.length === 48);
      fields.push(hex(enc), hex(wrapped));
      await checkEphemeral(root, fields[11], request);
      return [...fields, await sign(recordKey, encode(fields))];
    }
    const device = await copy("device-copy"), recovery = await copy("recovery-copy");
    check(device[11] !== recovery[11]);
    if (request && !rootRemoved) {
      const recipient = await copy("root-copy");
      check(recipient[11] !== device[11] && recipient[11] !== recovery[11]);
      return { record, device, recovery, recipient };
    }
    return { record, device, recovery };
  } finally {
    clear.fill(0);
    raw.fill(0);
  }
}

// A retry signs a fresh challenge over all prepared arrays in their original order.
export async function proveRevision(identity: Author, revision: Revision, challenge: string, rootRemoved = false) {
  check(typeof challenge === "string" && /^[0-9a-f]{64}$/.test(challenge));
  const { serviceKey, request } = await localAuthor(identity);
  const header = await headers(identity.enrollment.root, revision.record[8], request);
  const arrays = [revision.record, revision.device, revision.recovery];
  check((!!request && !rootRemoved) === !!revision.recipient);
  if (revision.recipient) arrays.push(revision.recipient);
  return sign(serviceKey, encode(header.commit(challenge, await digest(encode(arrays)))));
}

async function verifySigned(writer: CryptoKey, fields: string[], expected: string[]) {
  check(Array.isArray(fields) && fields.length === expected.length + 3 &&
    fields.every(field => typeof field === "string") && expected.every((field, i) => fields[i] === field));
  const signature = fields[fields.length - 1];
  check(/^[0-9a-f]{128}$/.test(signature));
  const body = encode(fields.slice(0, -1));
  check(await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, writer, unhex(signature), body));
  return body;
}

export async function verifyRecord(root: string[], writer: CryptoKey, operation: string, record: string[],
    request?: string[]) {
  check(validId(operation) && Array.isArray(record) && record.length === 15 &&
    typeof record[10] === "string" && /^[0-9a-f]{32}([0-9a-f]{32})?$/.test(record[10]) &&
    record[10].slice(32) !== operation &&
    typeof record[12] === "string" && /^[0-9a-f]{24}$/.test(record[12]) && typeof record[13] === "string" &&
    record[13].length >= 34 && record[13].length <= 2 * (65536 + 16) &&
    record[13].length % 2 === 0 && !/[^0-9a-f]/.test(record[13]));
  const header = await headers(root, record[8], request);
  check(!request || /^[0-9a-f]{64}$/.test(record[11]));
  const expected = header.record(operation, record[10], request ? record[11] : "");
  const receipt = await digest(await verifySigned(writer, record, expected));

  async function verifyCopy(fields: string[], purpose: Purpose) {
    check(Array.isArray(fields) && fields.length === 14 &&
      typeof fields[12] === "string" && /^[0-9a-f]{96}$/.test(fields[12]));
    check(purpose !== "root-copy" || !!request);
    await checkEphemeral(root, fields[11], request);
    await verifySigned(writer, fields, header.copy(purpose, receipt));
  }
  return { receipt, verifyCopy };
}

// Use the verified membership history for this generation. A later revocation
// preserves earlier writes, including those received after the peer was removed.
export function beforeRemoval(root: string[], state: { tips: string[]; changes: string[][] }, record: string[]) {
  const index = state.tips.indexOf(record[8]);
  check(index >= 0 && same(record.slice(3, 7), root.slice(3, 7)));
  const writer = record[7];
  for (const change of state.changes.slice(0, index)) {
    const removed = change[2] === "resolve" ? [...change[12].split(","), ...change[13].split(",")] : [change[8]];
    if (removed.includes(writer)) return false;
  }
  return true;
}

export function historicalGrant(root: string[], state: { tips: string[]; changes: string[][]; grants: string[][][] },
    record: string[]) {
  check(beforeRemoval(root, state, record));
  const writer = record[7];
  if (writer === root[7]) return;
  const grant = state.grants.find(([request]) => request[8] === writer);
  check(!!grant);
  return grant;
}

export async function verifyPeerRecord(root: string[], grant: string[][], record: string[]) {
  const { approval, fullGrant } = await verifyGrant(root, grant);
  check(!!approval && (record[11] === await hash(approval) || !!fullGrant && record[11] === await hash(fullGrant)));
  return verifyRecord(root, await peerWriter(grant[0]), record[9], record, grant[0]);
}

async function verifyCopies(revision: Revision, { receipt, verifyCopy }: Awaited<ReturnType<typeof verifyRecord>>,
    withRecipient = false) {
  const fields = ["record", "device", "recovery"];
  if (withRecipient) fields.push("recipient");
  check(Object.keys(revision).length === fields.length && fields.every(field => Object.hasOwn(revision, field)));
  await verifyCopy(revision.device, "device-copy");
  await verifyCopy(revision.recovery, "recovery-copy");
  check(revision.device[11] !== revision.recovery[11]);
  if (withRecipient) {
    const { recipient } = revision;
    check(!!recipient && recipient[11] !== revision.device[11] && recipient[11] !== revision.recovery[11]);
    await verifyCopy(recipient, "root-copy");
  }
  return receipt;
}

// Recovery receives only the original device and recovery copies, even for peer writes.
async function verifyBoth(root: string[], writer: CryptoKey, operation: string, revision: Revision,
    grant?: string[][]) {
  check(revision.record[9] === operation);
  const verified = grant ? await verifyPeerRecord(root, grant, revision.record)
    : await verifyRecord(root, writer, operation, revision.record);
  return verifyCopies(revision, verified);
}

export async function verifyAttempt(identity: Author, operation: string, revision: Revision, rootRemoved = false) {
  const { writer, request } = await localAuthor(identity);
  const verified = await verifyRecord(identity.enrollment.root, writer, operation, revision.record, request);
  return verifyCopies(revision, verified, !!request && !rootRemoved);
}

// Both original and subsequent copies end with the recipient, encapsulation,
// wrapped key and signature. Verify the signed fields before calling this.
export async function decryptVerified<T>(hpke: Hpke, scalar: Bytes, record: string[], copy: string[],
    consume: (intent: string, raw: Bytes) => T | Promise<T>): Promise<T> {
  const [point, enc, wrapped] = copy.slice(-4);
  const recipient = await hpke.receiver(privateJwk(scalar, point));
  check(hex(recipient.point) === point);
  const raw = new Uint8Array(await recipient.open(unhex(enc), unhex(wrapped), encode(copy.slice(0, -3)), info(copy)));
  try {
    check(raw.length === 32);
    const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const clear = new Uint8Array(await subtle.decrypt(cipher(record), key, unhex(record[13])));
    try {
      // Preserve a leading byte order mark when comparing exact intents.
      return await consume(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(clear), raw);
    } finally {
      clear.fill(0);
    }
  } finally {
    raw.fill(0);
  }
}

export async function openDevice(hpke: Hpke, identity: Author, operation: string, receipt: unknown) {
  check(Array.isArray(receipt) && receipt.length === 3);
  const [reference, record, device] = receipt as [string, string[], string[]];
  const { writer, request } = await localAuthor(identity);
  const verified = await verifyRecord(identity.enrollment.root, writer, operation, record, request);
  check(reference === verified.receipt);
  await verified.verifyCopy(device, "device-copy");
  const scalar = unhex(identity.recipientKey);
  return decryptVerified(hpke, scalar, record, device, intent => intent).finally(() => scalar.fill(0));
}

export async function withPeerRevisionKey<T>(hpke: Hpke, identity: ActiveIdentity, { record, recipient }: PeerRevision,
    grant: string[][], consume: (intent: string, raw: Bytes, receipt: string, signer: CryptoKey) => Promise<T>) {
  const { recordKey } = await verifyActiveIdentity(identity);
  const { receipt, verifyCopy } = await verifyPeerRecord(identity.enrollment.root, grant, record);
  await verifyCopy(recipient, "root-copy");
  const scalar = unhex(identity.recipientKey);
  return decryptVerified(hpke, scalar, record, recipient,
    (intent, raw) => consume(intent, raw, receipt, recordKey)).finally(() => scalar.fill(0));
}

// Local recovery uses the document and encrypted package, never device private keys.
async function recoveryKeys(document: RecoveryDocument, enrollment: Identity["enrollment"], body: Bytes) {
  const { root } = enrollment;
  check(Array.isArray(document.root) && document.root.length === root.length &&
    document.fingerprint === await digest(encode(document.root)) &&
    (document.fingerprint === await digest(body) || (document.root[6] !== root[6] &&
      [0, 1, 2, 3, 4, 5, 12, 13].every(i => root[i] === document.root[i]))) &&
    typeof document.contentKey === "string" && /^[0-9a-f]{64}$/.test(document.contentKey));
  const sealed = unhex(enrollment.package), secret = unhex(document.contentKey);
  const key = await subtle.importKey("raw", secret, "AES-GCM", false, ["decrypt"]).finally(() => secret.fill(0));
  const additionalData = encode(["mood-observer", "1", "recovery", ...root.slice(3, 14)]);
  return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12), additionalData },
    key, sealed.subarray(12)));
}

function authorizationKey(pair: Bytes, root: string[]) {
  return subtle.importKey("jwk", privateJwk(pair.subarray(0, 32), root[12]),
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
}

export async function recoveryAuthorization(document: RecoveryDocument, enrollment: Identity["enrollment"]) {
  const { body } = await verifyEnrollment(enrollment);
  const pair = await recoveryKeys(document, enrollment, body);
  try {
    return await authorizationKey(pair, enrollment.root);
  } finally {
    pair.fill(0);
  }
}

export async function recoverWriter(document: RecoveryDocument, enrollment: Identity["enrollment"]) {
  const { body } = await verifyEnrollment(enrollment);
  const { root } = enrollment;
  const pair = await recoveryKeys(document, enrollment, body);
  const secret = unhex(document.contentKey);
  try {
    const authority = await authorizationKey(pair, root);
    // Keep the document's recovery keys. No password-reset code is issued.
    return await enrollWriter(root.slice(3, 6), authority, root.slice(12, 14), pair, secret, "0".repeat(64));
  } finally {
    pair.fill(0);
    secret.fill(0);
  }
}

export async function openRecovery(hpke: Hpke, document: RecoveryDocument, enrollment: Identity["enrollment"],
    operation: string, revision: Revision, grant?: string[][]) {
  const { writer, body } = await verifyEnrollment(enrollment);
  await verifyBoth(enrollment.root, writer, operation, revision, grant);
  const pair = await recoveryKeys(document, enrollment, body);
  pair.fill(0, 0, 32);
  return decryptVerified(hpke, pair.subarray(32), revision.record, revision.recovery, intent => intent)
    .finally(() => pair.fill(0));
}

// Inspect the authenticated plaintext before deciding whether to wrap this key for a new grant.
export async function withRevisionKey<T>(hpke: Hpke, enrollment: Identity["enrollment"],
    revision: DeviceRevision | Revision, source: ActiveIdentity | RecoveryDocument,
    consume: (intent: string, raw: Bytes, receipt: string, signer: CryptoKey) => Promise<T>, grant?: string[][]) {
  const { root } = enrollment, { record, device } = revision;
  const { writer, body } = await verifyEnrollment(enrollment);
  const operation = record[9];
  let receipt: string;
  if ("recovery" in revision) receipt = await verifyBoth(root, writer, operation, revision, grant);
  else {
    check(Object.keys(revision).length === 2);
    const verified = await verifyRecord(root, writer, operation, record);
    await verified.verifyCopy(device, "device-copy");
    receipt = verified.receipt;
  }
  if ("enrollment" in source) {
    const { recordKey } = await verifyActiveIdentity(source);
    check(root.every((field, i) => source.enrollment.root[i] === field));
    const scalar = unhex(source.recipientKey);
    return decryptVerified(hpke, scalar, record, device,
      (intent, raw) => consume(intent, raw, receipt, recordKey)).finally(() => scalar.fill(0));
  }
  if (!("recovery" in revision)) throw Error("Missing recovery copy");
  const pair = await recoveryKeys(source, enrollment, body);
  try {
    const signer = await authorizationKey(pair, root);
    pair.fill(0, 0, 32);
    return await decryptVerified(hpke, pair.subarray(32), record, revision.recovery,
      (intent, raw) => consume(intent, raw, receipt, signer));
  } finally {
    pair.fill(0);
  }
}
